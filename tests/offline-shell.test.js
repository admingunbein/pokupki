import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url);
const sourceSw=new URL('../public/sw.js',import.meta.url);
const injector=new URL('../scripts/inject-sw-assets.js',import.meta.url);

test('offline SW precaches the versioned JS/CSS bundle and keeps Supabase API uncached',async()=>{
  const tmp=await mkdtemp(join(tmpdir(),'pokupki-offline-'));
  try {
    await mkdir(join(tmp,'dist','assets'),{recursive:true});
    await writeFile(join(tmp,'dist','sw.js'),await readFile(sourceSw));
    await writeFile(join(tmp,'dist','assets','index-abc.js'),'compiled');
    await writeFile(join(tmp,'dist','assets','index-def.css'),'compiled');
    execFileSync(process.execPath,[injector.pathname],{cwd:tmp});
    const sw=await readFile(join(tmp,'dist','sw.js'),'utf8');
    assert.match(sw, /\.\/assets\/index-abc\.js/);
    assert.match(sw, /\.\/assets\/index-def\.css/);
    assert.match(sw,/offline-v3-[a-f0-9]{12}/);
    assert.match(sw,/request\.method !== 'GET'/);
    assert.match(sw,/url\.origin !== scope\.origin/);
    assert.match(sw,/importScripts\('\.\/push-sw-events\.js'\)/);
  } finally {await rm(tmp,{recursive:true,force:true});}
});
