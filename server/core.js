// Wires the services together. The HTTP layer and the tests both build on this, so a test exercises
// exactly what a request would.

import { EventEmitter } from 'node:events';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { providers as defaultProviders } from './providers/index.js';
import { createClock, newId } from './lib/util.js';
import { createAccounts } from './services/accounts.js';
import { createLedger, createLimits, createCashier } from './services/money.js';
import { createSettings, createFair, createCasino } from './services/casino.js';
import { createCrash } from './services/crash.js';
import { createSports } from './services/sports.js';
import { createOperator } from './services/operator.js';

export async function createCore(overrides = {}) {
  const config = loadConfig(overrides);
  const db = await openDb(config);
  const clock = createClock();
  const providers = { ...defaultProviders, ...(overrides.providers || {}) };
  const bus = new EventEmitter();
  bus.setMaxListeners(0);

  const audit = (actor, action, target, detail, ip) => db.query(
    'INSERT INTO audit (id, at, actor, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [newId('a'), clock.now(), actor, action, target ?? null, JSON.stringify(detail || {}), ip ?? null],
  );

  const settings = createSettings({ db });
  await settings.load();
  const ledger = createLedger();
  const fair = createFair({ db, clock });
  const limits = createLimits({ db, clock, config, audit });
  const accounts = createAccounts({ db, clock, config, providers, audit, fair });
  const cashier = createCashier({ db, clock, config, ledger, limits, providers, audit });
  const casino = createCasino({ db, clock, config, ledger, limits, fair, settings });
  const crash = createCrash({ db, clock, config, ledger, limits, settings, bus });
  const sports = createSports({ db, clock, config, ledger, limits, bus });
  const operator = createOperator({ db, clock, config, ledger, settings, audit });

  await crash.init();
  await sports.init();
  await accounts.ensureAdmin();
  if (config.startLoops) { crash.start(); sports.start(); }

  return {
    config, db, clock, bus, providers, audit, settings, ledger, fair, limits, accounts, cashier, casino, crash, sports, operator,
    async close() {
      crash.stop();
      sports.stop();
      await db.close();
    },
  };
}
