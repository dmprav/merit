import { expect, it } from "vite-plus/test";

import { closureBlocker } from "./closure";

it("blocks closure only while an application is unresolved", () => {
  expect(closureBlocker({ unresolved: [] })).toBeNull();
  expect(
    closureBlocker({
      unresolved: [
        {
          publicId: "k7m2p9x4n6rt",
          title: "Deferred grant",
          reason: "deferred",
          decisionRevision: 1,
        },
      ],
    }),
  ).toBe("unresolved");
});
