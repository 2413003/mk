// Publishes the browser-only preview as a website.
//
// GitHub Pages serves this repository's main branch at https://2413003.github.io/mk/. main is a different
// project (the MK Beta site), so this script changes exactly one thing there: the counterfoil/ folder, which it
// replaces with a fresh static build of this branch. It refuses to commit if anything else is staged, never
// force-pushes, and leaves this checkout on its own branch (the work happens in a throwaway worktree).
//
// Run it only when Galen has asked for the site to be published: it changes a live website.
//
//   node tools/publish.js ["what changed"]

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FOLDER = 'counterfoil';
const ADDRESS = 'https://2413003.github.io/mk/counterfoil/';
const note = (process.argv[2] || 'refresh').replace(/\s+/g, ' ').trim().slice(0, 120);

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const stop = (message) => { console.error(`PUBLISH STOPPED: ${message}`); process.exit(1); };

if (git(['status', '--porcelain', '--', 'web', 'preview'])) stop('commit the changes under web/ and preview/ first, so the published copy matches a commit.');
const source = git(['rev-parse', '--short', 'HEAD']);
let identity = [];
try { git(['config', 'user.email']); } catch { identity = ['-c', 'user.name=Claude', '-c', 'user.email=noreply@anthropic.com']; }

const build = mkdtempSync(join(tmpdir(), 'counterfoil-site-'));
execFileSync('node', ['tools/make-static.js', build], { stdio: 'inherit' });

let done = false;
for (let attempt = 1; attempt <= 2 && !done; attempt++) {
  git(['fetch', '--depth=1', 'origin', 'main']);
  const tree = join(mkdtempSync(join(tmpdir(), 'mk-main-')), 'main');
  git(['worktree', 'add', '--detach', tree, 'FETCH_HEAD']);
  try {
    rmSync(join(tree, FOLDER), { recursive: true, force: true });
    cpSync(build, join(tree, FOLDER), { recursive: true });
    git(['add', '-A', '--', FOLDER], tree);
    const staged = git(['diff', '--cached', '--name-only'], tree).split('\n').filter(Boolean);
    const stray = staged.filter((path) => !path.startsWith(`${FOLDER}/`));
    if (stray.length) stop(`files outside ${FOLDER}/ would change on main: ${stray.join(', ')}`);
    if (!staged.length) { console.log('The published copy already matches this build.'); done = true; break; }
    git([...identity, 'commit', '-m', `Counterfoil demo: ${note} (counterfoil@${source})`], tree);
    try {
      git(['-c', 'push.negotiate=true', 'push', 'origin', 'HEAD:refs/heads/main'], tree);
      console.log(`Published ${staged.length} changed ${staged.length === 1 ? 'file' : 'files'} from counterfoil@${source}.`);
      done = true;
    } catch (err) {
      if (attempt === 2) stop(`main would not take the push.\n${err.stderr || err.message}`);
      console.log('main moved while publishing. Trying once more from its new head.');
    }
  } finally {
    try { git(['worktree', 'remove', '--force', tree]); } catch { /* the temp folder goes with the session */ }
  }
}
rmSync(build, { recursive: true, force: true });
console.log(`${ADDRESS}\nGitHub Pages takes a minute or two to show a new version.`);
