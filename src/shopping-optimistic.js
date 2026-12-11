// Pure, side-effect-free status projection for instantaneous checklist feedback.
// Applies only to items in the request, leaving all other items untouched.
export function applyShoppingStatus(rows, changes, done, actorId, confirmed = false) {
  const expected = new Map(changes.map(change => [change.id, change.version]));
  return rows.map(row => {
    if (!expected.has(row.id)) return row;
    // A snapshot with a strictly newer version represents a later action from
    // the other iPhone; never overwrite it with an older acknowledgement.
    if (confirmed && row.version > expected.get(row.id) + 1) return row;
    const change = { ...row, done, done_by: done ? actorId : null };
    if (confirmed) {
      // The RPC has one-version-per-update semantics and is idempotent. Do not
      // overwrite a more recent version already received from Realtime.
      change.version = Math.max(row.version, expected.get(row.id) + 1);
    }
    return change;
  });
}
