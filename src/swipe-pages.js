// Three horizontally swipeable pages: buy (0), tasks (1), pickup (2).
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));
export const PAGE_ORDER = ['buy','tasks','pickup'];
export function pageIndex(page) { return Math.max(0,PAGE_ORDER.indexOf(page)); }
export function getSwipeProgress(activePage,dx,viewportWidth) {
  return clamp(pageIndex(activePage)-dx/Math.max(1,viewportWidth),0,PAGE_ORDER.length-1);
}
// Fade THROUGH in each gap: the overlapping headings are never fully opaque.
export function getPageOpacities(progress) {
  const t=clamp(progress,0,PAGE_ORDER.length-1);
  return Object.fromEntries(PAGE_ORDER.map((page,i) =>
    [page,Math.max(0,1-Math.abs(t-i)/0.66)]));
}
export function swipeShouldSwitch(activePage,dx,viewportWidth,durationMs) {
  if ((pageIndex(activePage)===0 && dx>=0) ||
      (pageIndex(activePage)===PAGE_ORDER.length-1 && dx<=0)) return false;
  return Math.abs(dx)>viewportWidth*0.19 || (Math.abs(dx)>50 && durationMs<350);
}
export function pageAfterSwipe(activePage,dx,viewportWidth,durationMs) {
  if (!swipeShouldSwitch(activePage,dx,viewportWidth,durationMs)) return activePage;
  return PAGE_ORDER[clamp(pageIndex(activePage)+(dx<0?1:-1),0,PAGE_ORDER.length-1)];
}
export function getPageOffsets(progress,viewportWidth) {
  const t=clamp(progress,0,PAGE_ORDER.length-1), travel=Math.max(1,viewportWidth)*0.48;
  return Object.fromEntries(PAGE_ORDER.map((page,i) => [page,(i-t)*travel]));
}
export function preferredTaskOwner(displayName) {
  const name=String(displayName || '').trim().toLowerCase();
  if(name==='вова') return 'Вова';
  if(name==='оля') return 'Оля';
  return null;
}
