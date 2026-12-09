import { screen, within } from "@testing-library/react";
import { expect } from "vite-plus/test";

/** A comparison heading that does not lead a list entry in the Changes tab. */
class MissingComparisonEntryError extends Error {
  constructor(heading: string) {
    super(`${heading} is not inside a list entry`);
    this.name = "MissingComparisonEntryError";
  }
}

/** Queries within the Changes list entry headed by `name`. */
export const entryOf = (name: string) => {
  const item = screen.getByRole("heading", { name }).closest("li");
  if (!item) {
    throw new MissingComparisonEntryError(name);
  }
  return within(item);
};

/** Expects the Changes tab to list one entry for each heading, in order. */
export const expectEntries = (headings: string[]) =>
  expect(
    within(screen.getByRole("tabpanel", { name: "Changes" }))
      .getAllByRole("listitem")
      .map((item) =>
        within(item)
          .getAllByRole("heading", { level: 3 })
          .map((heading) => heading.textContent),
      ),
  ).toEqual(headings.map((heading) => [heading]));
