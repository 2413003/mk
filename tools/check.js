// The gate every change passes before it is pushed: the test suites, then a run-through of the site in a
// real browser (phone and desktop sizes) that fails on any console error, failed request or missing control.
//   node tools/check.js            SKIP_BROWSER=1 skips the browser part where no Chrome is installed

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (args) => spawnSync('node', args, { stdio: 'inherit' }).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tests = readdirSync('test').filter((f) => f.endsWith('.test.js')).map((f) => join('test', f));
if (!run(['--test', ...tests])) { console.error('\nCHECK FAILED: tests'); process.exit(1); }

if (process.env.SKIP_BROWSER) { console.log('\nCHECK PASSED (tests only; browser run-through skipped)'); process.exit(0); }

const port = 3300 + Math.floor(Math.random() * 400);
const server = spawn('node', ['tools/preview-server.js', String(port)], { stdio: 'ignore' });
let up = false;
for (let i = 0; i < 40 && !up; i++) {
  try { up = (await fetch(`http://localhost:${port}/`)).ok; } catch { await sleep(250); }
}
const out = mkdtempSync(join(tmpdir(), 'counterfoil-shots-'));
let ok = up;
if (up) for (const scenario of ['tour', 'flows']) ok = run(['tools/shots.js', `http://localhost:${port}`, out, scenario]) && ok;
server.kill();
console.log(`\nScreenshots are in ${out}`);
console.log(ok ? 'CHECK PASSED' : 'CHECK FAILED: browser run-through');
process.exit(ok ? 0 : 1);
