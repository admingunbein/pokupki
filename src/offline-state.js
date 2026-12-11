// A user-scoped snapshot of the last successful authorized read. It contains
// no passwords, tokens or access credentials. Never use as authorization online.
export function readOfflineSnapshot(raw, userId) {
  try {
    const value = JSON.parse(raw || 'null');
    if (value?.schema !== 1 || value?.userId !== userId ||
      value?.member?.user_id !== userId || !value.member.list_id ||
      !Array.isArray(value.members) || !Array.isArray(value.items) ||
      !Array.isArray(value.tasks) || !Array.isArray(value.categories)) return null;
    if (value.items.some(x => x.list_id !== value.member.list_id) ||
        value.tasks.some(x => x.list_id !== value.member.list_id) ||
        value.categories.some(x => x.list_id !== value.member.list_id)) return null;
    return value;
  } catch { return null; }
}
export function mergeLocalRows(confirmed, pending) {
  const mapped = new Map(confirmed.map(row => [row.id, row]));
  for (const row of pending) if (!mapped.has(row.id)) mapped.set(row.id, row);
  return [...mapped.values()].sort((a,b) =>
    (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id));
}
export function offlineSessionId(raw) {
  try {
    const session = JSON.parse(raw || 'null');
    const id = session?.user?.id;
    return typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? id : null;
  } catch { return null; }
}
