// Decorative variations only; never change shopping state, queue or server calls.
export const STICKER_VARIANTS = Object.freeze(['olya', 'vova', 'couple', 'family', 'roadtrip']);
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
  return (variant === 'family' || variant === 'roadtrip') ? '' : variant === 'vova' ? '😊' : variant === 'couple' ? '★' : '♥';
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
// A cached image is displayed immediately, including offline. Revalidate it at
// most once a day so every iPhone reconnection does not download all six images.
// A new Storage object path always creates a new cache key and loads immediately.
export const PRIVATE_STICKER_RECHECK_MS = 24 * 60 * 60 * 1000;
export function shouldRecheckPrivateSticker(checkedAt, now = Date.now()) {
  return !Number.isFinite(checkedAt) || checkedAt <= 0 || !Number.isFinite(now)
    || now < checkedAt || now - checkedAt >= PRIVATE_STICKER_RECHECK_MS;
}
// Upgrade the *value* stored in the existing IndexedDB store, not its schema.
// Old installs contain raw Blobs; they remain readable and get revalidated once.
export function asPrivateStickerEntry(value) {
  if (typeof Blob === 'undefined') return null;
  if (value instanceof Blob) return value.size > 0 ? { blob: value, checkedAt: 0 } : null;
  if (!value || !(value.blob instanceof Blob) || !value.blob.size) return null;
  return {
    blob: value.blob,
    checkedAt: Number.isFinite(value.checkedAt) && value.checkedAt > 0 ? value.checkedAt : 0,
  };
}
export async function readCachedPrivateStickerEntry(cacheKey) {
  try { return asPrivateStickerEntry(await withStore('readonly', store => store.get(cacheKey))); }
  catch { return null; }
}
// Backward-compatible Blob-only API, including for existing callers/tests.
export async function readCachedPrivateSticker(cacheKey) {
  return (await readCachedPrivateStickerEntry(cacheKey))?.blob || null;
}
export async function deleteCachedPrivateSticker(cacheKey) {
  try { await withStore('readwrite', store => store.delete(cacheKey)); } catch {}
}
export async function writeCachedPrivateSticker(cacheKey, blob, checkedAt = Date.now()) {
  if (typeof Blob === 'undefined' || !(blob instanceof Blob) || !blob.size) return false;
  try {
    await withStore('readwrite', store => store.put({ blob, checkedAt }, cacheKey));
    return true;
  } catch { return false; } // A full iPhone storage quota must not break shopping.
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
