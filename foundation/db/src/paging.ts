/**
 * Completes a keyset page after fetching `limit + 1` rows: keeps the first `limit` rows and, when
 * more existed, returns the cursor of the last kept row.
 */
export const pageOf = <T, C>(rows: readonly T[], limit: number, cursorOf: (last: T) => C) => {
  const entries = rows.slice(0, limit);
  const last = entries.at(-1);
  return {
    entries,
    next: rows.length > limit && last !== undefined ? cursorOf(last) : null,
  };
};
