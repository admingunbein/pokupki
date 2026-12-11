// A pickup is a reference to an existing shopping item, never a second item.
// This keeps done/version/author/category identical on every screen.
export function projectPickupIds(serverIds, queued = []) {
  const ids = new Set(serverIds);
  for (const entry of queued) {
    if (entry.args.p_pickup) ids.add(entry.args.p_item_id);
    else ids.delete(entry.args.p_item_id);
  }
  return ids;
}
export function pickupItems(allItems, pickupIds) {
  return allItems.filter(row => pickupIds.has(row.id));
}
// A short, quick UP flick is enough. The finger does NOT need to reach
// the PVZ box; it is a visual destination, not a physical drop target.
// A minimum distance plus speed and direction filters out scroll/drift.
export function pickupThrowEligible(dy, velocityY, dx = 0) {
  return dy <= -16 && velocityY <= -0.34 && Math.abs(dx) <= Math.abs(dy) * 0.8;
}
