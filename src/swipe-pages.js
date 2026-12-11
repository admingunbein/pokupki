// Pure helpers, independent of Supabase, for iPhone swipe navigation.
const clamp01 = value => Math.max(0, Math.min(1, value));
export function getSwipeProgress(activePage, dx, viewportWidth) {
  const width = Math.max(1, viewportWidth);
  return clamp01((activePage === 'tasks' ? 1 : 0) - dx / width);
}
// A short fade-through window prevents unreadable double-exposed headings.
export function getPageOpacities(progress) {
  const t = clamp01(progress);
  if (t === 0) return { buy: 1, tasks: 0 };
  if (t === 1) return { buy: 0, tasks: 1 };
  return { buy: clamp01((0.66 - t) / 0.66), tasks: clamp01((t - 0.34) / 0.66) };
}
export function swipeShouldSwitch(activePage, dx, viewportWidth, durationMs) {
  if ((activePage === 'buy' && dx >= 0) || (activePage === 'tasks' && dx <= 0)) return false;
  return Math.abs(dx) > viewportWidth * 0.19 || (Math.abs(dx) > 50 && durationMs < 350);
}
export function preferredTaskOwner(displayName) {
  const name = String(displayName || '').trim().toLowerCase();
  if (name === 'вова') return 'Вова';
  if (name === 'оля') return 'Оля';
  return null;
}

// A visible horizontal travel blended with opacity avoids the hard edge of
// adjacent full-width pages. Both pages move while stacked in one viewport.
export function getPageOffsets(progress, viewportWidth) {
  const t = clamp01(progress);
  const travel = Math.max(1, viewportWidth) * 0.48;
  return { buy: t === 0 ? 0 : -t * travel, tasks: (1 - t) * travel };
}
