import { expect, it } from "vite-plus/test";

import { pageOf } from "./paging";

const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];

it("returns every row and no cursor when the rows fit the limit", () => {
  expect(pageOf(rows, 3, (row) => row.id)).toEqual({ entries: rows, next: null });
});

it("drops the extra row and returns the cursor of the last kept row", () => {
  expect(pageOf(rows, 2, (row) => row.id)).toEqual({ entries: rows.slice(0, 2), next: "b" });
});

it("returns an empty page without a cursor", () => {
  expect(pageOf([], 2, (row: { id: string }) => row.id)).toEqual({ entries: [], next: null });
});
