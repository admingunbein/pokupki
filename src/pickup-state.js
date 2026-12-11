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
export function pickupThrowEligible(dy, velocity, dropHit) {
  // Deliberate upward gesture, not a slight scroll or a sideways page swipe.
  return dy <= -95 && (velocity <= -0.3 || dropHit);
}
