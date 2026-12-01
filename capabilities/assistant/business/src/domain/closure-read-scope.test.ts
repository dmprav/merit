import { expect, it } from "vite-plus/test";

import { readGate } from "./scope";

it("asks before sending an unnamed round's closure summary to the provider", () => {
  // The summary carries application titles and decision conditions, like get_funding_round.
  const state = { scope: [], bodyReads: 0 };
  expect(readGate(state, "get_funding_round", { roundId: "m2p9x4n6rthj" })).toBe("approve");
  expect(readGate(state, "get_funding_round_closure", { roundId: "m2p9x4n6rthj" })).toBe("approve");
});
