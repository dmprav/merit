import { screen, within } from "@testing-library/react";
import { expect } from "vite-plus/test";

/** The list entry that a changed field's heading titles, failing clearly when it is not in one. */
export const entryOf = (name: string) => {
  const heading = screen.getByRole("heading", { name });
  const item = heading.closest("li");
  if (!item) {
    throw new Error(`${name} is inside a list entry`);
  }
  return within(item);
};

/** The Changes tab lists one entry per changed field, titled by these headings in order. */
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
