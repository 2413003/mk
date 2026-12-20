// HTTP layer. Every call is POST /api/<area>/<action> with a JSON body and a JSON reply:
//   { ok: true, data }   or   { ok: false, error: { code, message, … } }
// plus one server-sent event stream at GET /api/stream for live rounds, prices and settled bets.

import express from 'express';
import { fileURLToPath } from 'node:url';
import { publicConfig } from './config.js';
import { AppError } from './lib/util.js';
import { GameError } from '../web/shared/games.js';
import { RuleError, reminderDueAt } from '../web/shared/rules.js';

const webDir = fileURLToPath(new URL('../web', import.meta.url));
const COOKIE = 'cf_sid';

const readCookie = (req, name) => {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
};

export function createApp(core) {
  const { config, accounts, limits, cashier, casino, crash, sports, fair, operator } = core;
  const app = express();
  app.disable('x-powered-by');
  if (config.production) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
    if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  // A plain per-address request budget. Put a proper gateway limit in front of this in production.
  const budget = new Map();
  app.use('/api', (req, res, next) => {
    const now = Date.now();
    const slot = budget.get(req.ip);
    if (!slot || now > slot.resetAt) budget.set(req.ip, { count: 1, resetAt: now + 60000 });
    else if (++slot.count > config.rateLimit.perMinute) {
      return res.status(429).json({ ok: false, error: { code: 'SLOW_DOWN', message: 'Too many requests. Wait a moment and try again.' } });
    }
    if (budget.size > 5000) for (const [ip, s] of budget) if (now > s.resetAt) budget.delete(ip);
    return next();
  });

  app.use(express.json({ limit: '32kb' }));

  async function contextOf(req, res) {
    const token = readCookie(req, COOKIE);
    const found = await accounts.resolve(token);
    return {
      ip: req.ip,
      agent: req.headers['user-agent'],
      token,
      user: found?.user || null,
      session: found?.session || null,
      setSession(session) {
        const parts = [`${COOKIE}=${session.token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor((session.expires - core.clock.now()) / 1000)}`];
        if (config.production) parts.push('Secure');
        res.setHeader('Set-Cookie', parts.join('; '));
      },
      clearSession() {
        res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      },
    };
  }

  const sessionView = (ctx) => {
    if (!ctx.session) return null;
    const s = ctx.session;
    return {
      startedAt: s.startedAt, staked: s.staked, returned: s.returned, net: s.returned - s.staked,
      realityDueAt: reminderDueAt(s.realityAt, ctx.user.reminderChoice, config.profile), // from then on no new stake is taken until it is answered
    };
  };

  const me = async (ctx) => {
    // Re-read so the reply reflects whatever the call just changed.
    const fresh = ctx.token ? await accounts.resolve(ctx.token) : null;
    return {
      user: fresh ? accounts.publicUser(fresh.user) : null,
      session: fresh ? sessionView({ session: fresh.session, user: fresh.user }) : null,
      now: core.clock.now(),
    };
  };

  const open = (run) => ({ access: 'open', run });
  const player = (run) => ({ access: 'player', run });
  const staff = (run) => ({ access: 'staff', run });

  const ops = {
    // ---- account ----
    'auth.me': open(async (ctx) => ({ ...(await me(ctx)), config: publicConfig(config, core.settings) })),
    'auth.register': open(async (ctx, body) => {
      const out = await accounts.register(body, ctx);
      ctx.setSession(out.session);
      ctx.token = out.session.token;
      return me(ctx);
    }),
    'auth.signin': open(async (ctx, body) => {
      const out = await accounts.signIn(body, ctx);
      ctx.setSession(out.session);
      ctx.token = out.session.token;
      return me(ctx);
    }),
    'auth.signout': open(async (ctx) => {
      await accounts.signOut(ctx.token);
      ctx.clearSession();
      return {};
    }),
    'identity.verify': player(async (ctx, body) => ({ ...(await accounts.verifyIdentity(ctx.user.id, body, ctx)), ...(await me(ctx)) })),

    // ---- money ----
    'cashier.deposit': player(async (ctx, body) => cashier.deposit(ctx.user.id, body, ctx)),
    'cashier.withdraw': player(async (ctx, body) => cashier.withdraw(ctx.user.id, body, ctx)),
    'cashier.history': player(async (ctx) => cashier.history(ctx.user.id)),
    'cashier.statement': player(async (ctx, body) => cashier.statement(ctx.user.id, body)),

    // ---- safer gambling ----
    'limits.view': player(async (ctx) => ({ limits: await limits.view(ctx.user.id), ...(await me(ctx)) })),
    'limits.set': player(async (ctx, body) => ({ change: await limits.set(ctx.user.id, body, ctx), limits: await limits.view(ctx.user.id) })),
    'limits.confirm': player(async (ctx, body) => ({ change: await limits.confirm(ctx.user.id, body, ctx), limits: await limits.view(ctx.user.id) })),
    'limits.cancel': player(async (ctx, body) => { await limits.cancelPending(ctx.user.id, body); return { limits: await limits.view(ctx.user.id) }; }),
    'limits.decline': player(async (ctx) => { await limits.declineLimit(ctx.user.id, ctx); return me(ctx); }),
    'limits.break': player(async (ctx, body) => ({ ...(await limits.takeBreak(ctx.user.id, body, ctx)), ...(await me(ctx)) })),
    'limits.exclude': player(async (ctx, body) => { const out = await limits.selfExclude(ctx.user.id, body, ctx); ctx.clearSession(); return out; }),
    'limits.return': player(async (ctx) => ({ ...(await limits.requestReturn(ctx.user.id, ctx)), ...(await me(ctx)) })),
    'limits.reminder': player(async (ctx, body) => ({ ...(await limits.setRealityCheck(ctx.user.id, body, ctx)), ...(await me(ctx)) })),
    'limits.acknowledge': player(async (ctx) => { await limits.ackRealityCheck(ctx.session.id); return me(ctx); }),
    'limits.marketing': player(async (ctx, body) => ({ marketing: await limits.setMarketing(ctx.user.id, body?.prefs, ctx) })),

    // ---- fairness ----
    'fair.view': player(async (ctx) => fair.view(ctx.user.id)),
    'fair.rotate': player(async (ctx, body) => fair.rotate(ctx.user.id, body)),

    // ---- casino ----
    'casino.play': player(async (ctx, body) => casino.play(ctx.user.id, ctx.session.id, body)),
    'casino.start': player(async (ctx, body) => casino.start(ctx.user.id, ctx.session.id, body)),
    'casino.act': player(async (ctx, body) => casino.act(ctx.user.id, ctx.session.id, body)),
    'casino.open': player(async (ctx) => ({ round: await casino.openRound(ctx.user.id) })),
    'casino.history': player(async (ctx, body) => casino.history(ctx.user.id, body)),
    'casino.bet': player(async (ctx, body) => casino.bet(ctx.user.id, body)),

    // ---- crash ----
    'crash.state': open(async (ctx) => crash.state(ctx.user?.id)),
    'crash.bet': player(async (ctx, body) => crash.placeBet(ctx.user.id, ctx.session.id, body)),
    'crash.cashout': player(async (ctx) => crash.cashOut(ctx.user.id)),
    'crash.history': player(async (ctx) => crash.myHistory(ctx.user.id)),

    // ---- sportsbook ----
    'sports.board': open(async () => sports.view()),
    'sports.place': player(async (ctx, body) => sports.place(ctx.user.id, ctx.session.id, body)),
    'sports.bets': player(async (ctx, body) => sports.myBets(ctx.user.id, body)),

    // ---- operator desk ----
    'operator.overview': staff(async () => ({ ...(await operator.overview()), books: await operator.reconcile() })),
    'operator.players': staff(async (ctx, body) => operator.players(body)),
    'operator.player': staff(async (ctx, body) => operator.player(body)),
    'operator.status': staff(async (ctx, body) => operator.setStatus(ctx.user, body, ctx)),
    'operator.clearFlag': staff(async (ctx, body) => operator.clearFlag(ctx.user, body, ctx)),
    'operator.adjust': staff(async (ctx, body) => operator.adjust(ctx.user, body, ctx)),
    'operator.bets': staff(async () => operator.bets()),
    'operator.ledger': staff(async () => operator.ledger()),
    'operator.audit': staff(async () => operator.audit()),
    'operator.games': staff(async () => operator.games()),
    'operator.setGame': staff(async (ctx, body) => operator.setGame(ctx.user, body, ctx)),
  };

  app.post('/api/:area/:action', async (req, res) => {
    const op = ops[`${req.params.area}.${req.params.action}`];
    try {
      if (!op) throw new AppError('NO_SUCH_CALL', 'There is no such call.', { status: 404 });
      // Browsers cannot add this header to a cross-site form post, so its presence rules out forged requests.
      if (req.headers['x-requested-with'] !== 'counterfoil') throw new AppError('BAD_REQUEST', 'Missing request header.', { status: 400 });
      const ctx = await contextOf(req, res);
      if (op.access !== 'open' && !ctx.user) throw new AppError('NOT_SIGNED_IN', 'Sign in to continue.', { status: 401 });
      if (op.access === 'staff' && ctx.user.role !== 'admin') throw new AppError('NOT_ALLOWED', 'That is for operators only.', { status: 403 });
      const data = await op.run(ctx, req.body && typeof req.body === 'object' ? req.body : {});
      res.json({ ok: true, data: data ?? {} });
    } catch (err) {
      if (err instanceof AppError) {
        res.status(err.status).json({ ok: false, error: { code: err.code, message: err.message, ...err.extra } });
      } else if (err instanceof GameError || err instanceof RuleError) {
        const { code, message, min, max, readyAt } = err;
        res.status(400).json({ ok: false, error: { code, message, min, max, readyAt } });
      } else {
        console.error(`[api] ${req.params.area}.${req.params.action} failed`, err);
        res.status(500).json({ ok: false, error: { code: 'SERVER_ERROR', message: 'Something went wrong on our side. Nothing was charged. Try again.' } });
      }
    }
  });

  app.get('/api/stream', async (req, res) => {
    const ctx = await contextOf(req, res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
    send({ type: 'hello', now: Date.now() });
    core.bus.on('public', send);
    const channel = ctx.user ? `user:${ctx.user.id}` : null;
    if (channel) core.bus.on(channel, send);
    const ping = setInterval(() => res.write(': keep-alive\n\n'), 20000);
    req.on('close', () => {
      clearInterval(ping);
      core.bus.off('public', send);
      if (channel) core.bus.off(channel, send);
    });
  });

  app.get('/healthz', (req, res) => res.json({ ok: true, engine: core.db.engine, demo: config.demo }));

  app.use(express.static(webDir, { etag: true, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  return app;
}
