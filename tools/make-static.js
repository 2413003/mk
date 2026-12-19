// Writes the browser-only preview as a static site: a copy of web/ with the preview config swapped in.
//   node tools/make-static.js [outDir]

import { cp, rm, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(process.argv[2] || `${root}/dist-preview`);

await rm(out, { recursive: true, force: true });
await cp(`${root}/web`, out, { recursive: true });
await copyFile(`${root}/preview/config.js`, `${out}/config.js`);
console.log(`Static preview written to ${out}`);
