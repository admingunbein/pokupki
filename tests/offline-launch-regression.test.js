import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const scope = 'https://example.test/pokupki/';
const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

function setup({ breakOptional = false } = {}) {
  const handlers = {};
  const storage = new Map();
  let calls = 0;
  let active = false;
  function cacheStore(name) {
    if (!storage.has(name)) storage.set(name, new Map());
    const data = storage.get(name);
    function url(path) { return new URL(path.url || path, scope).href; }
    return {
      async addAll(paths) { for (const path of paths) data.set(url(path), new Response('OFFLINE-SHELL:' + path)); },
      async add(path) { if (breakOptional) throw Error('Icon missing'); data.set(url(path), new Response('ICON')); },
      async match(path) { return data.get(url(path)); },
      async put(path, response) { data.set(url(path), response); },
    };
  }
  const caches = {
    async open(name) { return cacheStore(name); },
    async match(path) { for (const name of storage.keys()) { const r = await cacheStore(name).match(path); if (r) return r; } },
    async keys() { return [...storage.keys()]; },
    async delete(name) { return storage.delete(name); },
  };
  const self = {
    registration: {scope},
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {active = true;},
    clients: {claim: async()=>{}},
  };
  const fakeFetch = async () => { calls++; throw Error('NETWORK_OFFLINE'); };
  runInNewContext(source, {self, importScripts:()=>{}, URL, Response, Promise, caches, fetch:fakeFetch});
  async function fire(name, input) {
    let work;
    handlers[name]({ ...input, waitUntil:p => {work=p;}, respondWith:p => {work=p;} });
    return await work;
  }
  return {fire, get calls(){return calls;}, get active(){return active;}};
}

test('offline PWA shell installs even if optional icons fail, and activates new worker', async () => {
  const env = setup({ breakOptional:true });
  await env.fire('install');
  assert.equal(env.active,true);
  const response = await env.fire('fetch', {request:{method:'GET',url:scope,mode:'navigate'}});
  assert.equal(await response.text(),'OFFLINE-SHELL:./');
  assert.equal(env.calls,0,'A cached launch must not start a slow network navigation.');
});

test('missing cache gives a clear offline response rather than a silent blank page', async () => {
  const env=setup();
  const response=await env.fire('fetch', {request:{method:'GET',url:scope,mode:'navigate'}});
  assert.equal(response.status,503);
  assert.match(await response.text(),/интернетом/);
});

test('Supabase, cross-origin and non-GET traffic is never intercepted or cached', async () => {
  const env=setup();
  assert.equal(await env.fire('fetch',{request:{method:'GET',url:'https://example.test/supabase/rest/v1',mode:'cors'}}),undefined);
  assert.equal(await env.fire('fetch',{request:{method:'POST',url:scope,mode:'cors'}}),undefined);
  assert.equal(env.calls,0);
});

test('offline auth fast-path exists before Supabase session restoration', async () => {
  const code=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  const offline=code.indexOf('if (storedOfflineUser && !navigator.onLine)');
  const restore=code.indexOf('void authRecovery.restore();', offline);
  assert.ok(offline>0 && restore>offline,'offline snapshot must be accepted before network-based restore');
  assert.match(code, /authRecovery\.acceptUser\(storedOfflineUser\)/);
});
