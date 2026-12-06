import { expect, it } from "vite-plus/test";

import { canEndRound } from "./closure";

it("allows closure only while no application is unresolved", () => {
  expect(canEndRound({ unresolved: [] })).toBe(true);
  expect(
    canEndRound({
      unresolved: [
        {
          publicId: "k7m2p9x4n6rt",
          title: "Deferred grant",
          reason: "deferred",
          decisionRevision: 1,
        },
      ],
    }),
  ).toBe(false);
});
