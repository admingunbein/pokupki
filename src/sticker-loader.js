import {
  stickerCacheKey, shouldRecheckPrivateSticker, readCachedPrivateStickerEntry,
  writeCachedPrivateSticker, fetchPrivateSticker,
} from './sticker-pack.js';

// Cache-first private sticker loader: account isolation, stale-while-revalidate,
// and one in-flight request per object, even across repeated online events.
// All callbacks are injectable so race conditions can be tested without Safari.
export function createPrivateStickerLoader({
  client, bucket, projectId, paths, accept,
  online = () => navigator.onLine,
  now = () => Date.now(),
  read = readCachedPrivateStickerEntry,
  write = writeCachedPrivateSticker,
  download = fetchPrivateSticker,
}) {
  let userId = '';
  let generation = 0;
  const cachedReads = new Map();
  const remoteLoads = new Map();
  const recentlyChecked = new Map();
  const accepted = new Set();

  function reset() {
    generation++;
    userId = '';
    cachedReads.clear();
    remoteLoads.clear();
    recentlyChecked.clear();
    accepted.clear();
  }
  async function warm(nextUserId, { remote = true } = {}) {
    if (!client || !bucket || !nextUserId) return;
    if (userId !== nextUserId) {
      reset();
      userId = nextUserId;
    }
    const currentGeneration = generation;
    const current = () => generation === currentGeneration && userId === nextUserId;
    await Promise.all(Object.entries(paths).map(async ([variant, objectPath]) => {
      if (!objectPath) return;
      const cacheKey = stickerCacheKey(projectId, nextUserId, bucket, objectPath);
      if (!cachedReads.has(variant)) {
        cachedReads.set(variant, Promise.resolve().then(() => read(cacheKey)).catch(() => null));
      }
      const entry = await cachedReads.get(variant);
      if (!current()) return;
      if (entry?.blob && !accepted.has(variant)) {
        try { accept(variant, entry.blob); accepted.add(variant); }
        catch { /* Missing image element must not interrupt shopping. */ }
      }
      const checkedAt = Math.max(entry?.checkedAt || 0, recentlyChecked.get(variant) || 0);
      if (!remote || !online() || !shouldRecheckPrivateSticker(checkedAt, now())) return;
      if (!remoteLoads.has(variant)) {
        const task = (async () => {
          let blob = null;
          try { blob = await download(client, bucket, objectPath); }
          catch { /* Offline or Storage error: keep the previously cached image. */ }
          if (!current() || !blob) return;
          const stamp = now();
          recentlyChecked.set(variant, stamp);
          cachedReads.set(variant, Promise.resolve({ blob, checkedAt: stamp }));
          try { accept(variant, blob); accepted.add(variant); }
          catch { /* The other four animations are still usable. */ }
          try { await write(cacheKey, blob, stamp); }
          catch { /* Private IndexedDB quota is not a shopping error. */ }
        })();
        remoteLoads.set(variant, task);
        void task.finally(() => {
          // A request from a previous login must never clear a new one.
          if (current() && remoteLoads.get(variant) === task) remoteLoads.delete(variant);
        });
      }
      await remoteLoads.get(variant);
    }));
  }
  return { warm, reset };
}
