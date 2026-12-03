import { expect, it } from "vite-plus/test";

import { sameDraftValue } from "./same-draft-value";

it("treats objects whose keys differ only in insertion order as equal, including nested ones", () => {
  const stored = { amount: "1000", detail: { reasoning: "Research", note: "a" } };
  const decoded = { detail: { note: "a", reasoning: "Research" }, amount: "1000" };
  expect(sameDraftValue(stored, decoded)).toBe(true);
});
