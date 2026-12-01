import { expect, it } from "vite-plus/test";

import { readGate, type ReadScope } from "./scope";

it("asks before sending the closure summary of a round the person did not name", () => {
  const state: ReadScope = { scope: [], bodyReads: 0 };
  expect(readGate(state, "get_funding_round", { roundId: "m2p9x4n6rthj" })).toBe("approve");
  expect(readGate(state, "get_funding_round_closure", { roundId: "m2p9x4n6rthj" })).toBe("approve");
});
