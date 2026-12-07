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

/** Visit keyset rows in order. A full page advances the cursor, and only `true` counts as started. */
export const walkKeysetPages = async <T>(
  list: (limit: number, after?: T) => Promise<readonly T[]>,
  visit: (row: T) => Promise<boolean | void>,
) => {
  const limit = 100;
  const count = { listed: 0, started: 0 };
  let after: T | undefined;
  do {
    const page = await list(limit, after);
    count.listed += page.length;
    for (const row of page) {
      if (await visit(row)) {
        count.started += 1;
      }
    }
    after = page.length >= limit ? page.at(-1) : undefined;
  } while (after !== undefined);
  return count;
};
