// A local, per-account milestone. Remote updates and queue retries are not counted.
// This helper stays pure so checking a product has no network dependency.
export const CELEBRATION_INTERVAL = 5;

export function readCompletedPurchaseCount(value) {
  const number = Number(value);
  return value == null || value === '' || !Number.isSafeInteger(number) || number < 0 ? 0 : number;
}

export function advanceCompletedPurchaseCount(previous, newlyCompleted) {
  const before = readCompletedPurchaseCount(previous);
  if (!Number.isSafeInteger(newlyCompleted) || newlyCompleted < 0) {
    return { total:before, celebrate:false };
  }
  const total = Math.min(Number.MAX_SAFE_INTEGER, before + newlyCompleted);
  return {
    total,
    celebrate:newlyCompleted > 0 && Math.floor(total / CELEBRATION_INTERVAL) > Math.floor(before / CELEBRATION_INTERVAL),
  };
}
