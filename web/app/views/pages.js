// My bets, house rules, and the operator desk.

import { html, useState, useEffect } from '../../vendor/htm-preact.js';
import { GAME_ORDER, gameMeta, GAMES } from '../../shared/games.js';
import { fmt, fmtOdds, fmtPct } from '../../shared/money.js';
import { SLIP_RULES } from '../../shared/sportsmodel.js';
import { call, toast, refresh, useStore } from '../state.js';
import { Stub, checkBet, Field, dateOf } from '../ui.js';
import { SignIn } from './account.js';
import { returnText } from './home.js';

function Tabs({ value, onChange, options }) {
  return html`<div class="subtabs" role="tablist">${options.map(([v, text]) => html`<button type="button" role="tab" key=${v} aria-selected=${String(v === value)} onClick=${() => onChange(v)}>${text}</button>`)}</div>`;
}

// ---- My bets ----
const STATUS = { open: 'Open', won: 'Won', lost: 'Lost', void: 'Void' };

function SportsBet({ bet }) {
  return html`<li class="match">
    <div class="meta">
      <span class=${`pill ${bet.status === 'won' ? 'good' : ''}`}>${STATUS[bet.status]}</span>
      <span>${bet.kind === 'acca' ? `Accumulator of ${bet.legs.length}` : 'Single'}</span>
      <span>${dateOf(bet.createdAt)}</span>
      <span class="mono">No. ${bet.id.slice(-6).toUpperCase()}</span>
    </div>
    ${bet.legs.map((l, i) => html`<div class="sides" key=${i}>
      <span>${l.selectionName} <span class="muted small" style="font-weight:400">${l.marketName}, ${l.eventName}${l.final ? `. Finished ${l.final}` : ''}</span></span>
      <span class="sc">${fmtOdds(l.priceE3)}</span>
    </div>`)}
    <dl class="kv" style="max-width:360px">
      <dt>Stake</dt><dd>${fmt(bet.stake)}</dd>
      <dt>${bet.status === 'open' ? 'Returns if it wins' : 'Returned'}</dt><dd class=${bet.status === 'won' ? 'gain' : ''}>${fmt(bet.status === 'open' ? bet.potential : bet.payout)}</dd>
    </dl>
  </li>`;
}

export function Bets() {
  const s = useStore();
  const [tab, setTab] = useState('casino');
  const [data, setData] = useState({});
  useEffect(() => {
    if (!s.user) return;
    const name = { casino: 'casino.history', crash: 'crash.history', sports: 'sports.bets' }[tab];
    call(name, tab === 'casino' ? { limit: 30 } : {}).then((rows) => setData((d) => ({ ...d, [tab]: rows }))).catch(() => setData((d) => ({ ...d, [tab]: [] })));
  }, [tab, s.user?.id, s.betsStamp]);
  if (!s.user) return html`<${SignIn} />`;
  const rows = data[tab];
  return html`<div class="head"><h1>My bets</h1><p>Every bet keeps its counterfoil. Casino results can be checked from here.</p></div>
    <${Tabs} value=${tab} onChange=${setTab} options=${[['casino', 'Casino'], ['crash', 'Crash'], ['sports', 'Sports']]} />
    ${!rows ? html`<p class="empty">Loading your bets.</p>`
      : !rows.length ? html`<p class="empty">No ${tab === 'sports' ? 'sports bets' : `${tab} bets`} yet.</p>`
      : tab === 'sports' ? html`<ul class="ruled">${rows.map((b) => html`<${SportsBet} key=${b.id} bet=${b} />`)}</ul>`
      : html`<div class="stubs two">${rows.map((b) => html`<${Stub} key=${b.id} bet=${tab === 'crash' ? { ...b, game: 'crash' } : b} onCheck=${tab === 'casino' ? checkBet : null} />`)}</div>`}`;
}

// ---- House rules ----
export function Rules() {
  const s = useStore();
  const { config } = s;
  const profile = config.profile;
  const pace = Math.round(profile.casino.minCycleMs / 1000);
  return html`<div class="head"><h1>House rules</h1><p>How play works here, what each game returns, and the limits on stakes and payouts.</p></div>
    ${config.demo ? html`<p class="note"><b>This is a demo build.</b> It deals only in demo credits, which have no cash value. It is not licensed and offers no real-money gambling. Identity checks, payments and sports fixtures are stand-ins.</p>` : null}
    <section class="section">
      <h2>How play is paced</h2>
      <ul class="ruled">
        <li class="limitrow">Each casino game takes at least ${pace} seconds from its start before another can begin.</li>
        <li class="limitrow">There is no autoplay. Every game starts with your own press, and holding a key or button down never starts the next one.</li>
        <li class="limitrow">Nothing speeds up a result, and you can play one game at a time.</li>
        <li class="limitrow">A return of your stake or less is shown plainly, never as a win.</li>
        <li class="limitrow">Your time played and net position stay on screen while you are signed in.</li>
        <li class="limitrow">You must be ${profile.minAge} or over, and your identity is confirmed before any deposit or bet.</li>
      </ul>
    </section>
    <section class="section">
      <h2>What each game returns</h2>
      <p class="muted small">The theoretical return to player: the share of all stakes paid back over a very large number of games. Any single session can differ widely.</p>
      <div class="tablewrap"><table>
        <thead><tr><th>Game</th><th class="r">Returns</th><th class="r">Stake</th><th class="r">Largest return</th></tr></thead>
        <tbody>${GAME_ORDER.map((id) => {
          const cfg = config.games[id];
          return html`<tr key=${id}><td><a href=${`#${id}`}>${gameMeta(id).name}</a></td><td class="r">${returnText(id, cfg)}</td><td class="r">${fmt(cfg.minStake)} to ${fmt(cfg.maxStake)}</td><td class="r">${fmt(cfg.maxPayout)}</td></tr>`;
        })}</tbody>
      </table></div>
      <p class="muted small">Blackjack's figure assumes best play. Plinko, Keno and Wheel vary with the settings you choose; the exact figure is shown on the game as you change them.</p>
    </section>
    ${GAME_ORDER.map((id) => html`<details class="more" key=${id}><summary>${gameMeta(id).name}</summary><div class="inner"><ul>${gameMeta(id).rules.map((r) => html`<li>${r}</li>`)}</ul></div></details>`)}
    <section class="section">
      <h2>Sports betting</h2>
      <ul class="ruled">
        <li class="limitrow">Stakes run from ${fmt(SLIP_RULES.minStake)} to ${fmt(SLIP_RULES.maxStake)} a bet. The most one bet can return is ${fmt(SLIP_RULES.maxReturn)}.</li>
        <li class="limitrow">An accumulator takes up to ${SLIP_RULES.maxLegs} selections, one from each event. Every selection must win.</li>
        <li class="limitrow">If a price moves before your bet is struck, you are shown the new price and asked to accept it.</li>
        <li class="limitrow">Prices on an event are paused for a moment when something changes the game, such as a goal. No bet can be placed on that event until its prices are back. A selection already on your slip stays there and shows "Paused" until then.</li>
        <li class="limitrow">Handicap and total-points bets are settled on the line showing when the bet was struck.</li>
        <li class="limitrow">If an event is abandoned, that selection is void: a single is refunded and an accumulator continues without it.</li>
      </ul>
    </section>
    <section class="section">
      <h2>If a game is interrupted</h2>
      <p class="muted small" style="max-width:68ch">Results are fixed on the server the moment a game starts. If your connection drops, an instant game has already settled and shows in My bets. A round game such as Mines waits for you: open the game again to carry on from where you were. If a Crash round is cut short by a fault on our side, stakes on it are refunded.</p>
    </section>`;
}

// ---- Operator desk ----
function useLoad(name, body, deps = []) {
  const [data, setData] = useState(null);
  const [stamp, setStamp] = useState(0);
  useEffect(() => { call(name, body).then(setData).catch((err) => toast(err.message, 'bad')); }, [stamp, ...deps]);
  return [data, () => setStamp((n) => n + 1)];
}

function Overview() {
  const [d] = useLoad('operator.overview');
  if (!d) return html`<p class="empty">Loading the books.</p>`;
  const sum = (rows, key) => rows.reduce((t, r) => t + r[key], 0);
  const week = d.products.week;
  const staked = sum(week, 'staked'), gross = sum(week, 'gross');
  return html`
    <div class=${`note ${d.books.balanced ? '' : 'alert'}`}><b>${d.books.balanced ? 'The books balance.' : 'The books do not balance.'}</b>
      <span>Ledger total ${fmt(d.books.ledgerTotal)}, player balances ${fmt(d.books.balancesTotal)}.</span></div>
    <div class="figgrid">
      <div><span>Staked, last 7 days</span><b>${fmt(staked)}</b></div>
      <div><span>Gross gaming yield</span><b>${fmt(gross)}</b></div>
      <div><span>Margin</span><b>${staked ? fmtPct(gross / staked) : '–'}</b></div>
      <div><span>Player balances held</span><b>${fmt(d.players.balances)}</b></div>
      <div><span>Players</span><b>${d.players.total}</b></div>
      <div><span>Identity confirmed</span><b>${d.players.verified}</b></div>
      <div><span>Accounts flagged</span><b>${d.players.flagged}</b></div>
      <div><span>Open sports liability</span><b>${fmt(d.open.sportsLiability)}</b></div>
    </div>
    ${['today', 'week'].map((key) => html`<section class="section" key=${key}>
      <h3>${key === 'today' ? 'Last 24 hours' : 'Last 7 days'}</h3>
      <div class="tablewrap"><table>
        <thead><tr><th>Product</th><th class="r">Staked</th><th class="r">Returned</th><th class="r">Gross yield</th><th class="r">Margin</th></tr></thead>
        <tbody>${d.products[key].map((r) => html`<tr key=${r.product}><td style="text-transform:capitalize">${r.product}</td><td class="r">${fmt(r.staked)}</td><td class="r">${fmt(r.returned)}</td><td class="r">${fmt(r.gross, { sign: true })}</td><td class="r">${r.staked ? fmtPct(r.gross / r.staked) : '–'}</td></tr>`)}</tbody>
      </table></div>
    </section>`)}
    <dl class="kv" style="max-width:420px"><dt>Deposits, 7 days</dt><dd>${fmt(d.cash.deposits)}</dd><dt>Withdrawals, 7 days</dt><dd>${fmt(d.cash.withdrawals)}</dd><dt>Open casino rounds</dt><dd>${d.open.casinoRounds}</dd><dt>Open sports bets</dt><dd>${d.open.sportsBets}</dd></dl>`;
}

function PlayerDetail({ id, onBack }) {
  const [p, reload] = useLoad('operator.player', { id }, [id]);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const act = async (name, body) => { try { await call(name, { id, ...body }); toast('Saved and written to the audit trail.'); reload(); } catch (err) { toast(err.message, 'bad'); } };
  if (!p) return html`<p class="empty">Loading the player.</p>`;
  return html`<section class="section">
    <button type="button" class="linkish small" style="justify-self:start" onClick=${onBack}>Back to all players</button>
    <h3>${p.displayName} <span class="muted small" style="font-weight:400">${p.email}</span></h3>
    <dl class="kv" style="max-width:480px">
      <dt>Status</dt><dd>${p.status}</dd><dt>Identity</dt><dd>${p.kycStatus}</dd><dt>Balance</dt><dd>${fmt(p.balance)}</dd>
      <dt>Flags</dt><dd>${p.flags.length ? p.flags.join(', ') : 'None'}</dd>
      <dt>On a break until</dt><dd>${p.timeoutUntil ? dateOf(p.timeoutUntil) : '–'}</dd>
      <dt>Self-excluded until</dt><dd>${p.excludedUntil ? dateOf(p.excludedUntil) : '–'}</dd>
      <dt>Limits set</dt><dd>${p.limits.filter((l) => l.amount != null).map((l) => `${l.kind} ${fmt(l.amount)} a ${l.period}`).join('; ') || 'None'}</dd>
    </dl>
    <div class="choices">
      <button type="button" class="btn quiet slim" onClick=${() => act('operator.status', { status: p.status === 'closed' ? 'active' : 'closed' })}>${p.status === 'closed' ? 'Reopen account' : 'Close account'}</button>
      ${p.flags.map((f) => html`<button type="button" class="btn quiet slim" key=${f} onClick=${() => act('operator.clearFlag', { flag: f, note: reason })}>Clear flag: ${f}</button>`)}
    </div>
    <div class="two">
      <${Field} id="op-amount" label="Balance adjustment" hint="Minor units, signed. 500 adds 5.00; -500 removes it."><input id="op-amount" class="input fig" inputmode="numeric" value=${amount} onInput=${(e) => setAmount(e.target.value)} /><//>
      <${Field} id="op-reason" label="Reason or note" hint="Required for adjustments and for clearing a flag."><input id="op-reason" class="input" value=${reason} onInput=${(e) => setReason(e.target.value)} /><//>
    </div>
    <button type="button" class="btn slim" style="justify-self:start" disabled=${!amount} onClick=${() => act('operator.adjust', { amount: Number(amount), reason })}>Post adjustment</button>
    <h3>Recent ledger</h3>
    <div class="tablewrap"><table>
      <thead><tr><th>When</th><th>Type</th><th>Against</th><th class="r">Amount</th><th class="r">Balance</th><th>Memo</th></tr></thead>
      <tbody>${p.ledger.map((l) => html`<tr key=${l.id}><td>${dateOf(l.at)}</td><td>${l.type}</td><td>${l.contra}</td><td class="r">${fmt(l.amount, { sign: true })}</td><td class="r">${fmt(l.balanceAfter)}</td><td>${l.memo || ''}</td></tr>`)}</tbody>
    </table></div>
  </section>`;
}

function Players() {
  const [q, setQ] = useState('');
  const [rows, reload] = useLoad('operator.players', { q }, [q]);
  const [open, setOpen] = useState(null);
  if (open) return html`<${PlayerDetail} id=${open} onBack=${() => { setOpen(null); reload(); }} />`;
  return html`<${Field} id="op-search" label="Find a player"><input id="op-search" class="input" placeholder="Name or email" value=${q} onInput=${(e) => setQ(e.target.value)} /><//>
    ${!rows ? html`<p class="empty">Loading players.</p>` : html`<div class="tablewrap"><table>
      <thead><tr><th>Player</th><th>Identity</th><th>Status</th><th class="r">Balance</th><th>Flags</th><th>Joined</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr key=${r.id}><td><button type="button" class="linkish" onClick=${() => setOpen(r.id)}>${r.displayName}</button> <span class="muted">${r.email}</span></td><td>${r.kycStatus}</td><td>${r.excludedUntil ? 'self-excluded' : r.status}</td><td class="r">${fmt(r.balance)}</td><td class=${r.flags.length ? 'warn' : ''}>${r.flags.join(', ') || '–'}</td><td>${dateOf(r.createdAt)}</td></tr>`)}</tbody>
    </table></div>`}`;
}

function BetsDesk() {
  const [d] = useLoad('operator.bets');
  if (!d) return html`<p class="empty">Loading bets.</p>`;
  return html`<h3>Casino</h3>
    <div class="tablewrap"><table><thead><tr><th>When</th><th>Player</th><th>Game</th><th class="r">Stake</th><th class="r">Returned</th><th>State</th></tr></thead>
      <tbody>${d.casino.map((b) => html`<tr key=${b.id}><td>${dateOf(b.createdAt)}</td><td>${b.player}</td><td>${GAMES[b.game]?.name || b.game}</td><td class="r">${fmt(b.stake)}</td><td class="r">${fmt(b.payout)}</td><td>${b.status}</td></tr>`)}</tbody></table></div>
    <h3>Crash</h3>
    <div class="tablewrap"><table><thead><tr><th>When</th><th>Player</th><th>Round</th><th class="r">Stake</th><th class="r">Left at</th><th class="r">Returned</th><th>State</th></tr></thead>
      <tbody>${d.crash.map((b) => html`<tr key=${b.id}><td>${dateOf(b.createdAt)}</td><td>${b.player}</td><td>${b.roundId}</td><td class="r">${fmt(b.stake)}</td><td class="r">${b.cashedE2 ? `${(b.cashedE2 / 100).toFixed(2)}×` : '–'}</td><td class="r">${fmt(b.payout)}</td><td>${b.status}</td></tr>`)}</tbody></table></div>
    <h3>Sports</h3>
    <div class="tablewrap"><table><thead><tr><th>When</th><th>Player</th><th>Bet</th><th class="r">Stake</th><th class="r">Could return</th><th class="r">Returned</th><th>State</th></tr></thead>
      <tbody>${d.sports.map((b) => html`<tr key=${b.id}><td>${dateOf(b.createdAt)}</td><td>${b.player}</td><td>${b.legs.map((l) => l.selectionName).join(' + ')}</td><td class="r">${fmt(b.stake)}</td><td class="r">${fmt(b.potential)}</td><td class="r">${fmt(b.payout)}</td><td>${b.status}</td></tr>`)}</tbody></table></div>`;
}

function LedgerDesk() {
  const [rows] = useLoad('operator.ledger');
  if (!rows) return html`<p class="empty">Loading the ledger.</p>`;
  return html`<div class="tablewrap"><table><thead><tr><th>When</th><th>Player</th><th>Type</th><th>Against</th><th class="r">Amount</th><th class="r">Balance after</th><th>Memo</th></tr></thead>
    <tbody>${rows.map((l) => html`<tr key=${l.id}><td>${dateOf(l.at)}</td><td>${l.player}</td><td>${l.type}</td><td>${l.contra}</td><td class="r">${fmt(l.amount, { sign: true })}</td><td class="r">${fmt(l.balanceAfter)}</td><td>${l.memo || ''}</td></tr>`)}</tbody></table></div>`;
}

function GamesDesk() {
  const [rows, reload] = useLoad('operator.games');
  const save = async (id, patch) => { try { await call('operator.setGame', { id, ...patch }); await refresh(); toast('Game settings saved.'); reload(); } catch (err) { toast(err.message, 'bad'); reload(); } };
  if (!rows) return html`<p class="empty">Loading games.</p>`;
  return html`<p class="muted small">Changes apply to the next game started and are written to the audit trail. Stakes and returns are in minor units.</p>
    <div class="tablewrap"><table>
      <thead><tr><th>Game</th><th>On</th><th class="r">Edge (basis points)</th><th class="r">Min stake</th><th class="r">Max stake</th><th class="r">Largest return</th></tr></thead>
      <tbody>${rows.map((g) => {
        const num = (key) => html`<input class="input fig" style="min-height:34px;width:104px;text-align:right" inputmode="numeric" aria-label=${`${g.name} ${key}`} id=${`og-${g.id}-${key}`} value=${g[key]} onChange=${(e) => save(g.id, { [key]: Number(e.target.value) })} />`;
        return html`<tr key=${g.id}><td>${g.name}</td>
          <td><input type="checkbox" id=${`og-${g.id}-on`} aria-label=${`${g.name} switched on`} checked=${g.enabled} onChange=${(e) => save(g.id, { enabled: e.target.checked })} style="width:20px;height:20px;accent-color:var(--ink)" /></td>
          <td class="r">${g.naturalOdds ? 'natural odds' : num('edgeBp')}</td><td class="r">${num('minStake')}</td><td class="r">${num('maxStake')}</td><td class="r">${num('maxPayout')}</td></tr>`;
      })}</tbody>
    </table></div>`;
}

function AuditDesk() {
  const [rows] = useLoad('operator.audit');
  if (!rows) return html`<p class="empty">Loading the audit trail.</p>`;
  return html`<div class="tablewrap"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>On</th><th>Detail</th></tr></thead>
    <tbody>${rows.map((a) => html`<tr key=${a.id}><td>${dateOf(a.at)}</td><td class="mono">${a.actor.slice(-8)}</td><td>${a.action}</td><td class="mono">${(a.target || '').slice(-8)}</td><td class="mono">${JSON.stringify(a.detail)}</td></tr>`)}</tbody></table></div>`;
}

export function Operator() {
  const s = useStore();
  const [tab, setTab] = useState('overview');
  if (!s.user) return html`<${SignIn} />`;
  if (s.user.role !== 'admin') return html`<div class="head"><h1>Operator desk</h1><p>This area is for the operator's staff. Your account does not have access.</p></div>`;
  const View = { overview: Overview, players: Players, bets: BetsDesk, ledger: LedgerDesk, games: GamesDesk, audit: AuditDesk }[tab];
  return html`<div class="head"><h1>Operator desk</h1><p>The books, the players and the settings. Every change made here is recorded.</p></div>
    <${Tabs} value=${tab} onChange=${setTab} options=${[['overview', 'Overview'], ['players', 'Players'], ['bets', 'Bets'], ['ledger', 'Ledger'], ['games', 'Games'], ['audit', 'Audit trail']]} />
    <section class="section"><${View} /></section>`;
}
