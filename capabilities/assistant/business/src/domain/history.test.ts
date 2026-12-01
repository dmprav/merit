import { expect, it } from "vite-plus/test";

import { selectModelHistory } from "./history";
import { initialState, recordReceipt } from "./state";

it("compacts oversized observations, preserving small input, evidence keys and committed outcomes", () => {
  const state = initialState();
  state.messages.push({ role: "user", text: "Read the evidence" });
  for (const input of ["a", "x".repeat(2049)]) {
    recordReceipt(
      state,
      "inspect",
      { input },
      {
        result: { status: "ok", phase: "execution", details: "a".repeat(33 * 1024) },
        dependencies: [],
        citations: [{ kind: "submission", label: "Application", recordId: "A", version: "1" }],
      },
    );
  }
  expect(selectModelHistory(state.messages, (item) => [item])).toMatchObject({
    shortened: true,
    entries: [
      { role: "user" },
      { input: { input: "a" }, result: { detailsOmitted: true, evidenceKeys: ["E1"] } },
      { input: { omitted: true }, result: { detailsOmitted: true } },
    ],
  });
});

it("retains a recent delivery beyond the history window, skips an oversized message, and returns short histories whole", () => {
  const state = initialState();
  recordReceipt(
    state,
    "invite",
    {},
    { result: { status: "ok", delivery: "sent" }, dependencies: [], citations: [] },
  );
  expect(selectModelHistory(state.messages, (item) => [item])).toEqual({
    entries: state.messages,
    shortened: false,
  });
  for (let i = 0; i < 130; i++) {
    state.messages.push({ role: "user", text: String(i) });
  }
  state.messages.push({ role: "assistant", text: "a".repeat(160 * 1024), citations: [] });
  const history = selectModelHistory(state.messages, (item) => [item]);
  expect(history.shortened).toBe(true);
  expect(history.entries[0]).toEqual(state.messages[0]);
  expect(history.entries.at(-1)).toEqual({ role: "user", text: "129" });
});
