// One small database interface with two engines behind it:
//   DATABASE_URL set  → a real Postgres (Supabase, Neon, RDS, your own) through `pg`
//   otherwise         → PGlite, Postgres compiled to run inside this process, for local work and tests
// Both speak the same SQL, so nothing above this file knows which one it is talking to.

import { readFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';

const schemaUrl = new URL('./schema.sql', import.meta.url);

export async function openDb(config) {
  const db = config.databaseUrl ? await openPostgres(config) : await openEmbedded(config);
  await db.exec(await readFile(schemaUrl, 'utf8'));
  return db;
}

async function openPostgres(config) {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, Number); // BIGINT → number. Our amounts and timestamps stay far below 2^53.
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
    ssl: /localhost|127\.0\.0\.1/.test(config.databaseUrl) ? false : { rejectUnauthorized: true },
  });
  const rows = (client) => (sql, params) => client.query(sql, params).then((r) => r.rows);
  return {
    engine: 'postgres',
    query: rows(pool),
    exec: (sql) => pool.query(sql),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(rows(client));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openEmbedded(config) {
  const { PGlite } = await import('@electric-sql/pglite');
  const inMemory = !config.dataDir || config.dataDir === 'memory';
  if (!inMemory) await mkdir(config.dataDir, { recursive: true });
  const pgl = new PGlite(inMemory ? undefined : config.dataDir);
  await pgl.waitReady;
  const rows = (runner) => (sql, params) => runner.query(sql, params).then((r) => r.rows);
  return {
    engine: 'embedded',
    query: rows(pgl),
    exec: (sql) => pgl.exec(sql),
    tx: (fn) => pgl.transaction((t) => fn(rows(t))),
    close: () => pgl.close(),
  };
}
