// Run independent reads together and publish each result as soon as it settles.
// A slow or unavailable optional table must never hold up shopping items.
// Keep auth/list-membership verification OUTSIDE this helper.
export async function loadIndependentSections(sections) {
  return Promise.all(sections.map(async ({ load, onSuccess, onFailure }) => {
    try {
      const rows = await load();
      onSuccess(rows);
    } catch (error) {
      onFailure(error);
    }
  }));
}

// Server acknowledgements often only change `version`. Rebuilding every row
// for those is expensive on Safari and can cancel an active check animation.
export function sameVisibleRows(before, after, keys) {
  return before.length === after.length && after.every((row, i) =>
    keys.every(key => Object.is(row[key], before[i]?.[key])));
}

export function sameIdSet(before, after) {
  return before.size === after.size && [...before].every(value => after.has(value));
}
