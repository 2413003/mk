// The operator desk: read-only views over the books plus the few changes an operator may make,
// every one of which is written to the audit trail.

import { DAY } from '../../web/shared/rules.js';
import { GAME_ORDER, gameMeta, GAMES } from '../../web/shared/games.js';
import { AppError, lockUser, mapUser, parseJson } from '../lib/util.js';

export function createOperator({ db, clock, config, ledger, settings, audit }) {
  async function overview() {
    const now = clock.now();
    const windows = { today: now - DAY, week: now - 7 * DAY };
    const products = {};
    for (const [label, since] of Object.entries(windows)) {
      const rows = await db.query(
        "SELECT contra, COALESCE(SUM(CASE WHEN type = 'stake' THEN -amount ELSE 0 END), 0)::bigint AS staked, COALESCE(SUM(CASE WHEN type IN ('return','refund') THEN amount ELSE 0 END), 0)::bigint AS returned FROM ledger WHERE at >= $1 AND contra IN ('house:casino','house:crash','house:sports') GROUP BY contra",
        [since],
      );
      products[label] = ['house:casino', 'house:crash', 'house:sports'].map((contra) => {
        const r = rows.find((x) => x.contra === contra) || { staked: 0, returned: 0 };
        return { product: contra.slice(6), staked: r.staked, returned: r.returned, gross: r.staked - r.returned };
      });
    }
    const [players] = await db.query("SELECT COUNT(*)::int AS total, COALESCE(SUM(CASE WHEN kyc_status = 'verified' THEN 1 ELSE 0 END), 0)::int AS verified, COALESCE(SUM(balance), 0)::bigint AS balances, COALESCE(SUM(CASE WHEN flags <> '[]' THEN 1 ELSE 0 END), 0)::int AS flagged FROM users WHERE role = 'player'");
    const [openCasino] = await db.query("SELECT COUNT(*)::int AS n FROM bets WHERE status = 'open'");
    const [openSports] = await db.query("SELECT COUNT(*)::int AS n, COALESCE(SUM(potential), 0)::bigint AS liability FROM sb_bets WHERE status = 'open'");
    const [cash] = await db.query("SELECT COALESCE(SUM(CASE WHEN type = 'deposit' THEN amount ELSE 0 END), 0)::bigint AS deposits, COALESCE(SUM(CASE WHEN type = 'withdrawal' THEN -amount ELSE 0 END), 0)::bigint AS withdrawals FROM ledger WHERE at >= $1", [windows.week]);
    return { products, players, open: { casinoRounds: openCasino.n, sportsBets: openSports.n, sportsLiability: openSports.liability }, cash, at: now };
  }

  async function players({ q: search } = {}) {
    const term = `%${String(search || '').toLowerCase()}%`;
    const rows = await db.query("SELECT * FROM users WHERE role = 'player' AND (LOWER(email) LIKE $1 OR LOWER(display_name) LIKE $1) ORDER BY created_at DESC LIMIT 50", [term]);
    return rows.map((r) => {
      const u = mapUser(r);
      return { id: u.id, email: u.email, displayName: u.displayName, kycStatus: u.kycStatus, status: u.status, balance: u.balance, flags: u.flags, timeoutUntil: u.timeoutUntil, excludedUntil: u.excludedUntil, createdAt: u.createdAt };
    });
  }

  async function player({ id }) {
    const [row] = await db.query('SELECT * FROM users WHERE id = $1', [String(id || '')]);
    if (!row) throw new AppError('NO_PLAYER', 'No player with that id.', { status: 404 });
    const u = mapUser(row);
    const limits = await db.query('SELECT kind, period, amount, pending_amount AS "pendingAmount", pending_at AS "pendingAt" FROM limits WHERE user_id = $1', [u.id]);
    const ledgerRows = await db.query('SELECT id, at, type, amount, balance_after AS "balanceAfter", contra, memo FROM ledger WHERE user_id = $1 ORDER BY at DESC, id DESC LIMIT 25', [u.id]);
    const checks = await db.query('SELECT provider, outcome, detail, created_at AS "createdAt" FROM identity_checks WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5', [u.id]);
    const { email, displayName, dob, country, kycStatus, status, balance, flags, timeoutUntil, excludedUntil, createdAt, marketing } = u;
    return { id: u.id, email, displayName, dob, country, kycStatus, status, balance, flags, timeoutUntil, excludedUntil, createdAt, marketing, limits, ledger: ledgerRows, checks };
  }

  async function setStatus(actor, { id, status }, ctx) {
    if (!['active', 'closed'].includes(status)) throw new AppError('BAD_INPUT', 'Status is "active" or "closed".');
    await db.tx(async (q) => {
      await q('UPDATE users SET status = $2 WHERE id = $1 AND role = $3', [id, status, 'player']);
      if (status === 'closed') await q('DELETE FROM sessions WHERE user_id = $1', [id]);
    });
    await audit(actor.id, 'operator.status', id, { status }, ctx?.ip);
    return player({ id });
  }

  async function clearFlag(actor, { id, flag, note }, ctx) {
    if (!note || String(note).trim().length < 5) throw new AppError('NEEDS_NOTE', 'Record what you checked before clearing a flag.');
    await db.tx(async (q) => {
      const u = await lockUser(q, id);
      await q('UPDATE users SET flags = $2 WHERE id = $1', [id, JSON.stringify(u.flags.filter((f) => f !== flag))]);
    });
    await audit(actor.id, 'operator.flag-cleared', id, { flag, note: String(note).slice(0, 500) }, ctx?.ip);
    return player({ id });
  }

  async function adjust(actor, { id, amount, reason }, ctx) {
    if (!Number.isInteger(amount) || amount === 0) throw new AppError('BAD_INPUT', 'Enter a whole, non-zero amount in minor units.');
    if (!reason || String(reason).trim().length < 5) throw new AppError('NEEDS_NOTE', 'Give a reason for the adjustment.');
    await db.tx(async (q) => {
      await lockUser(q, id);
      await ledger.post(q, { userId: id, type: 'adjustment', amount, contra: 'house:adjustments', ref: actor.id, memo: String(reason).slice(0, 200), at: clock.now() });
    });
    await audit(actor.id, 'operator.adjustment', id, { amount, reason: String(reason).slice(0, 200) }, ctx?.ip);
    return player({ id });
  }

  async function bets() {
    const casino = await db.query("SELECT b.id, b.game, b.stake, b.payout, b.status, b.created_at AS \"createdAt\", u.display_name AS player FROM bets b JOIN users u ON u.id = b.user_id ORDER BY b.created_at DESC LIMIT 40");
    const crash = await db.query("SELECT b.id, b.round_id AS \"roundId\", b.stake, b.payout, b.status, b.cashed_e2 AS \"cashedE2\", b.created_at AS \"createdAt\", u.display_name AS player FROM crash_bets b JOIN users u ON u.id = b.user_id ORDER BY b.created_at DESC LIMIT 20");
    const sports = await db.query("SELECT b.id, b.kind, b.stake, b.potential, b.payout, b.status, b.legs, b.created_at AS \"createdAt\", u.display_name AS player FROM sb_bets b JOIN users u ON u.id = b.user_id ORDER BY b.created_at DESC LIMIT 40");
    return { casino, crash, sports: sports.map((s) => ({ ...s, legs: parseJson(s.legs, []) })) };
  }

  async function ledgerView() {
    return db.query('SELECT l.id, l.at, l.type, l.amount, l.balance_after AS "balanceAfter", l.contra, l.memo, u.display_name AS player FROM ledger l JOIN users u ON u.id = l.user_id ORDER BY l.at DESC, l.id DESC LIMIT 80');
  }

  async function auditView() {
    const rows = await db.query('SELECT id, at, actor, action, target, detail FROM audit ORDER BY at DESC, id DESC LIMIT 80');
    return rows.map((r) => ({ ...r, detail: parseJson(r.detail, {}) }));
  }

  // Money in must equal money out plus what players hold: a quick integrity check on the whole book.
  async function reconcile() {
    const [sum] = await db.query('SELECT COALESCE(SUM(amount), 0)::bigint AS v FROM ledger');
    const [bal] = await db.query('SELECT COALESCE(SUM(balance), 0)::bigint AS v FROM users');
    const drift = await db.query('SELECT u.id FROM users u WHERE u.balance <> (SELECT COALESCE(SUM(l.amount), 0) FROM ledger l WHERE l.user_id = u.id) LIMIT 5');
    return { ledgerTotal: sum.v, balancesTotal: bal.v, balanced: sum.v === bal.v && drift.length === 0, drifted: drift.map((d) => d.id) };
  }

  function games() {
    return GAME_ORDER.map((id) => {
      const meta = gameMeta(id);
      const cfg = settings.game(id);
      return { id, name: meta.name, naturalOdds: !!GAMES[id]?.naturalOdds, ...cfg };
    });
  }

  async function setGame(actor, { id, ...patch }, ctx) {
    const next = await settings.update(id, patch);
    await audit(actor.id, 'operator.game-settings', id, patch, ctx?.ip);
    return { id, ...next };
  }

  return { overview, players, player, setStatus, clearFlag, adjust, bets, ledger: ledgerView, audit: auditView, reconcile, games, setGame, providers: () => config };
}
