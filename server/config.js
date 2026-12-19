// All configuration in one place, read from the environment with safe defaults for local work.

import { profileFor } from '../web/shared/rules.js';
import { DEMO_CURRENCY } from '../web/shared/money.js';

const num = (v, fallback) => (v === undefined || v === '' ? fallback : Number(v));

export function loadConfig(overrides = {}) {
  const env = process.env;
  const config = {
    production: env.NODE_ENV === 'production',
    port: num(env.PORT, 3000),

    // Storage. Leave DATABASE_URL empty to use the embedded Postgres under DATA_DIR.
    databaseUrl: env.DATABASE_URL || '',
    dataDir: env.DATA_DIR ?? './data/pg',

    // Brand. A working title: change it here and nowhere else.
    brand: { name: env.BRAND_NAME || 'Counterfoil' },

    // Which regulator's rules apply. See web/shared/rules.js.
    jurisdiction: env.JURISDICTION || 'GB',

    // This build deals only in demo credits. `demo` stays true until licensed payment, identity and
    // RNG providers are wired in under server/providers and a licence is entered below.
    demo: true,
    currency: DEMO_CURRENCY,
    licence: null, // e.g. { regulator: 'Gambling Commission', account: '…' } once issued. Never invent one.

    sessionHours: num(env.SESSION_HOURS, 12),
    admin: { email: env.ADMIN_EMAIL || '', password: env.ADMIN_PASSWORD || '' },

    crash: { bettingMs: num(env.CRASH_BETTING_MS, 8000), cooldownMs: num(env.CRASH_COOLDOWN_MS, 4000), tickMs: 100, chainLength: 5000 },
    sports: { tickMs: num(env.SPORTS_TICK_MS, 3000) },
    cashier: { minDeposit: 500, maxDeposit: 100000, minWithdrawal: 100 },

    rateLimit: { perMinute: num(env.RATE_LIMIT_PER_MIN, 600), authPerMinute: 12 },
    startLoops: true, // tests switch the background loops off and drive them by hand
    ...overrides,
  };
  config.profile = structuredClone(profileFor(config.jurisdiction));
  if (overrides.pacingMs !== undefined) config.profile.casino.minCycleMs = overrides.pacingMs;
  return config;
}

// What the browser is allowed to know.
export function publicConfig(config, settings) {
  return {
    brand: config.brand,
    demo: config.demo,
    currency: config.currency,
    licence: config.licence,
    profile: config.profile,
    games: settings.all(),
    crash: { bettingMs: config.crash.bettingMs, cooldownMs: config.crash.cooldownMs },
    cashier: config.cashier,
    mode: 'server',
  };
}
