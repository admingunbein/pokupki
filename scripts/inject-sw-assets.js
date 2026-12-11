// Run AFTER Vite build. Cache every fingerprinted asset at SW installation,
// including on the very first online visit (before the SW controls that page).
// Never cache Supabase responses or private per-account data in the SW.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const out = 'dist';
const files = (await readdir(join(out, 'assets')))
  .filter(file => /\.(js|css)$/.test(file)).sort();
if (!files.length) throw Error('Vite JS/CSS assets missing; refusing offline build.');
const paths = files.map(file => `./assets/${file}`);
const digest = createHash('sha256').update(paths.join('|')).digest('hex').slice(0,12);
const path = join(out,'sw.js');
let sw = await readFile(path,'utf8');
if (!sw.includes('/* BUILD_ASSETS */')) throw Error('Service worker asset marker missing.');
sw = sw.replace('/* BUILD_ASSETS */', ', ' + paths.map(x => JSON.stringify(x)).join(', '));
sw = sw.replace("const CACHE = PREFIX + 'v2';", `const CACHE = PREFIX + 'offline-v3-${digest}';`);
await writeFile(path,sw);
console.log(`Offline SW precache: ${paths.length} assets (rev ${digest}).`);
