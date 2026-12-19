import { createCore } from './core.js';
import { createApp } from './app.js';

const core = await createCore();
const app = createApp(core);
const { config } = core;

const server = app.listen(config.port, () => {
  console.log(`${config.brand.name} is running on http://localhost:${config.port}`);
  console.log(`  database    ${core.db.engine === 'postgres' ? 'Postgres (DATABASE_URL)' : `embedded Postgres in ${config.dataDir || 'memory'}`}`);
  console.log(`  rules       ${config.profile.name}`);
  console.log(`  money       ${config.demo ? 'demo credits only. No real-money rails are connected.' : 'live'}`);
  if (!config.admin.email) console.log('  operator    none yet. Set ADMIN_EMAIL and ADMIN_PASSWORD, then restart, to create the operator account.');
});

async function shutdown() {
  server.close();
  await core.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
