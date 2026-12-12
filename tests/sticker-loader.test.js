import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createPrivateStickerLoader } from '../src/sticker-loader.js';
import {
  PRIVATE_STICKER_RECHECK_MS, asPrivateStickerEntry, shouldRecheckPrivateSticker,
  stickerCacheKey,
} from '../src/sticker-pack.js';

const photo = label => new Blob([label], { type: 'image/webp' });
const key = (who, path) => stickerCacheKey('project', who, 'private', path);

function setup({ cache = new Map(), connected = true, time = 200_000_000, downloader } = {}) {
  const accepted = [];
  const downloaded = [];
  const written = [];
  let online = connected;
  let clock = time;
  const paths = { vova: 'vova.webp', couple: 'couple.webp' };
  const read = async k => cache.get(k) || null;
  const write = async (k, blob, checkedAt) => {
    written.push([k, blob, checkedAt]);
    cache.set(k, { blob, checkedAt });
    return true;
  };
  const download = async (_client, bucket, path) => {
    downloaded.push([bucket, path]);
    return downloader ? downloader(path) : photo('download:' + path);
  };
  const loader = createPrivateStickerLoader({
    client: {}, bucket: 'private', projectId: 'project', paths,
    read, write, download, accept: (variant, blob) => accepted.push([variant, blob]),
    online: () => online, now: () => clock,
  });
  return { loader, accepted, downloaded, written, cache,
    connect(value) { online = value; },
    setTime(value) { clock = value; },
  };
}

test('legacy raw Blobs and current metadata records both work with old IndexedDB schema', () => {
  const old = photo('old');
  assert.deepEqual(asPrivateStickerEntry(old), { blob: old, checkedAt: 0 });
  assert.deepEqual(asPrivateStickerEntry({ blob: old, checkedAt: 123 }), { blob: old, checkedAt: 123 });
  assert.deepEqual(asPrivateStickerEntry({ blob: old, checkedAt: -2 }), { blob: old, checkedAt: 0 });
  assert.equal(asPrivateStickerEntry({ blob: new Blob() }), null);
  assert.equal(asPrivateStickerEntry(null), null);
  assert.equal(asPrivateStickerEntry('bad'), null);
});

test('revalidation interval is exactly 24h, and bad or future dates trigger a refresh', () => {
  const now = 200_000_000;
  assert.equal(PRIVATE_STICKER_RECHECK_MS, 86_400_000);
  assert.equal(shouldRecheckPrivateSticker(now - 100, now), false);
  assert.equal(shouldRecheckPrivateSticker(now - PRIVATE_STICKER_RECHECK_MS + 1, now), false);
  assert.equal(shouldRecheckPrivateSticker(now - PRIVATE_STICKER_RECHECK_MS, now), true);
  assert.equal(shouldRecheckPrivateSticker(0, now), true);
  assert.equal(shouldRecheckPrivateSticker(NaN, now), true);
  assert.equal(shouldRecheckPrivateSticker(now + 100, now), true);
});

test('offline launch immediately uses own cached portraits without downloading anything', async () => {
  const cached = photo('cached');
  const cache = new Map([[key('vova','vova.webp'), { blob: cached, checkedAt: 1 }]]);
  const s = setup({ cache, connected: false });
  await s.loader.warm('vova');
  assert.deepEqual(s.accepted, [['vova', cached]]);
  assert.equal(s.downloaded.length, 0);
  assert.equal(s.written.length, 0);
});

test('six image URLs are not redownloaded on every online event, but revalidate after 24h', async () => {
  const t = 200_000_000;
  const initial = photo('from-cache');
  const cache = new Map([
    [key('vova','vova.webp'), { blob: initial, checkedAt: t - 1500 }],
    [key('vova','couple.webp'), { blob: initial, checkedAt: t - 1500 }],
  ]);
  const s = setup({ cache, time: t });
  await Promise.all([s.loader.warm('vova'),s.loader.warm('vova'),s.loader.warm('vova')]);
  assert.equal(s.downloaded.length, 0);
  assert.equal(s.accepted.length, 2);
  s.connect(false);
  await s.loader.warm('vova');
  s.connect(true);
  await s.loader.warm('vova');
  assert.equal(s.downloaded.length, 0);
  s.setTime(t + PRIVATE_STICKER_RECHECK_MS);
  await Promise.all([s.loader.warm('vova'),s.loader.warm('vova')]);
  assert.equal(s.downloaded.length, 2);
  assert.equal(s.written.length, 2);
  assert.equal(s.accepted.length, 4);
  await s.loader.warm('vova');
  assert.equal(s.downloaded.length, 2);
});

test('stale legacy image is visible offline, then one remote refresh repairs the cache when connected', async () => {
  const cache = new Map([[key('vova','vova.webp'),{ blob: photo('legacy'), checkedAt:0 }]]);
  const s = setup({ cache, connected:false });
  await s.loader.warm('vova');
  assert.equal(s.accepted.length, 1);
  assert.equal(s.downloaded.length, 0);
  s.connect(true);
  await s.loader.warm('vova');
  assert.equal(s.downloaded.length, 2); // The other new sticker also loads once.
  assert.equal(s.accepted.length, 3);
  assert.equal(s.cache.get(key('vova','vova.webp')).checkedAt, 200_000_000);
});

test('two overlapping warmups share a single pending network request', async () => {
  let resolveVova;
  const s = setup({ downloader: async path => path === 'vova.webp'
    ? new Promise(resolve => { resolveVova = resolve; }) : photo('couple') });
  const first = s.loader.warm('vova');
  const second = s.loader.warm('vova');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.downloaded.length, 2);
  resolveVova(photo('network-vova'));
  await Promise.all([first,second]);
  assert.equal(s.downloaded.length, 2);
  assert.equal(s.written.length, 2);
  assert.equal(s.accepted.length, 2);
});

test('logout and account switch cancel stale UI callbacks and keep per-user storage separate', async () => {
  let resolveOld;
  const s = setup({ downloader: path => path === 'vova.webp'
    ? new Promise(resolve => { resolveOld = resolve; }) : photo('quick') });
  const oldRequest = s.loader.warm('alice');
  await new Promise(resolve => setImmediate(resolve));
  s.loader.reset();
  // Existing on-screen images are cleared by app.js at the same logout boundary.
  const oldAcceptedCount = s.accepted.length;
  const oldWrites = s.written.filter(([k]) => k.includes('alice')).length;
  s.connect(false);
  await s.loader.warm('bob');
  assert.equal(s.accepted.length, oldAcceptedCount);
  resolveOld(photo('alice-private'));
  await oldRequest;
  assert.equal(s.accepted.length, oldAcceptedCount);
  assert.equal(s.written.filter(([k]) => k.includes('alice')).length, oldWrites);
  s.connect(true);
  // Don't leak cross-user data: old cached records are never read under bob's key.
  const newRequest = s.loader.warm('bob');
  await new Promise(resolve => setImmediate(resolve));
  resolveOld(photo('bob-private'));
  await newRequest;
  assert.equal(s.written.filter(([k]) => k.includes('bob')).length > 0, true);
  assert.equal(s.written.filter(([k]) => k.includes('alice')).length, oldWrites);
});

test('failed remote download preserves working cached sticker; reconnect can retry', async () => {
  let fail = true;
  const cached = photo('old');
  const s = setup({
    cache: new Map([[key('vova','vova.webp'), { blob:cached, checkedAt:0 }]]),
    downloader: async path => path === 'vova.webp' && fail ? null : photo('fresh'),
  });
  await s.loader.warm('vova');
  assert.equal(s.accepted.some(([,blob]) => blob === cached), true);
  assert.equal(s.downloaded.length, 2);
  fail = false;
  await s.loader.warm('vova');
  assert.equal(s.downloaded.length, 3);
  assert.equal(s.written.length, 2);
});

test('no animation particle budget, style keyframe, or photo quality was changed by optimization', async () => {
  const [css, app, html] = await Promise.all([
    readFile(new URL('../src/style.css', import.meta.url), 'utf8'),
    readFile(new URL('../src/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
  ]);
  assert.match(app, /variant === 'roadtrip' \? 0 : variant === 'family' \? 62 : variant === 'vova' \? 42 : variant === 'couple' \? 48 : 50/);
  assert.match(app, /billCount = 34/);
  assert.match(app, /setTimeout\(stopPurchaseCelebration, 4900\)/);
  assert.match(css, /animation:roadtrip-drive 4\.8s linear both/);
  assert.match(css, /animation:roadtrip-bob \.82s ease-in-out infinite alternate/);
  assert.match(app, /stickerDeferredRefreshes\.set\(variant, blob\)/);
  assert.match(app, /for \(const \[variant, blob\] of pending\) acceptPrivateSticker\(variant, blob\)/);
  assert.doesNotMatch(html, /\.webp|storage\/v1\/object/);
});


test('cold-start sticker cache is visible immediately while Storage downloads wait for shopping', async () => {
  const cached = photo('cached-photo');
  const s = setup({cache:new Map([[key('vova','vova.webp'), {blob:cached,checkedAt:0}]])});
  await s.loader.warm('vova',{remote:false});
  assert.deepEqual(s.accepted,[['vova',cached]]);
  assert.equal(s.downloaded.length,0);
  await s.loader.warm('vova');
  assert.equal(s.downloaded.length,2);
});

test('app prioritizes initial shopping render ahead of private Storage requests', async () => {
  const source = await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  assert.match(source,/warmPrivateStickerImages\(stickerUserId, \{ remote:false \}\)/);
  const refresh = source.slice(source.indexOf('async function refresh() {'),source.indexOf('// Unlike refresh(),'));
  assert.ok(refresh.indexOf('renderShopping();') < refresh.indexOf('warmPrivateStickerImages(accountId)'));
});
