// Decorative variations only; never change shopping state, queue or server calls.
export const STICKER_VARIANTS = Object.freeze(['olya', 'vova', 'couple', 'family']);
// Family scene has TWO separate private images. Never show it half-loaded.
export function availableCelebrationVariants(loadedSources = []) {
  const loaded = new Set(loadedSources);
  return STICKER_VARIANTS.filter(name =>
    name === 'family' ? loaded.has('olya-gabi') && loaded.has('vova-green') : loaded.has(name)
  );
}
export const STICKER_ANIMATION_MS = 4800;

// A variant must have a successfully loaded image, including a private offline copy.
// This also makes the animation robust when an image temporarily fails to download.
export function chooseCelebrationSticker(available = [], random = Math.random()) {
  const candidates = STICKER_VARIANTS.filter(name => available.includes(name));
  if (!candidates.length) return null;
  const sample = Number.isFinite(random) ? Math.min(Math.max(random, 0), 0.999999999) : 0;
  return candidates[Math.floor(sample * candidates.length)];
}

export function particleCharacter(variant) {
  return variant === 'family' ? '' : variant === 'vova' ? '😊' : variant === 'couple' ? '★' : '♥';
}

// Private on-device storage, scoped to the logged-in user and Supabase project.
// Never put the pictures in GitHub Pages or Service Worker public precache.
const DATABASE = 'pokupki-private-stickers-v1';
const STORE = 'authorized-blobs';
function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function withStore(mode, callback) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction(STORE, mode);
      const request = callback(tx.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { database.close(); }
}
export function stickerCacheKey(project, userId, bucket, path) {
  return [project, userId, bucket, path].map(x => String(x || '')).join('|');
}
export async function readCachedPrivateSticker(cacheKey) {
  try {
    const blob = await withStore('readonly', store => store.get(cacheKey));
    return typeof Blob !== 'undefined' && blob instanceof Blob && blob.size > 0 ? blob : null;
  } catch { return null; }
}
export async function deleteCachedPrivateSticker(cacheKey) {
  try { await withStore('readwrite', store => store.delete(cacheKey)); } catch {}
}
export async function writeCachedPrivateSticker(cacheKey, blob) {
  try { await withStore('readwrite', store => store.put(blob, cacheKey)); return true; }
  catch { return false; } // A full iPhone storage quota must not break shopping.
}

// Storage.download() sends the signed-in Supabase auth context and honors
// Storage policies; the returned Blob is converted to a local object URL.
export async function fetchPrivateSticker(client, bucket, path) {
  if (!client || !bucket || !path) return null;
  try {
    const { data, error } = await client.storage.from(bucket).download(path);
    if (error || !(data instanceof Blob) || !data.size || data.size > 300000 || !data.type.startsWith('image/')) return null;
    return data;
  } catch { return null; }
}
