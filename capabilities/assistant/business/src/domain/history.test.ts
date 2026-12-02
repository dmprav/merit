import { expect, it } from "vite-plus/test";

import { selectModelHistory } from "./history";
import { initialState, recordReceipt, turnCount } from "./state";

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

it("returns a short history whole", () => {
  const state = initialState();
  state.messages.push({ role: "user", text: "Which round is open?" });
  expect(selectModelHistory(state.messages, (item) => [item])).toEqual({
    entries: state.messages,
    shortened: false,
  });
});

it("retains a recent delivery beyond the history window", () => {
  const state = initialState();
  recordReceipt(
    state,
    "invite",
    {},
    { result: { status: "ok", delivery: "sent" }, dependencies: [], citations: [] },
  );
  for (let i = 0; i < 130; i++) {
    state.messages.push({ role: "user", text: String(i) });
  }
  const history = selectModelHistory(state.messages, (item) => [item]);
  expect(history.shortened).toBe(true);
  expect(history.entries[0]).toEqual(state.messages[0]);
  expect(history.entries.at(-1)).toEqual({ role: "user", text: "129" });
});

it("excludes an oversized assistant message while retaining the user's question", () => {
  const state = initialState();
  state.messages.push({ role: "user", text: "What changed?" });
  state.messages.push({ role: "assistant", text: "a".repeat(160 * 1024), citations: [] });
  const history = selectModelHistory(state.messages, (item) => [item]);
  expect(history).toEqual({ shortened: true, entries: [state.messages[0]] });
});

it("keeps global positions and turn numbers when a worker appends to a partial history", () => {
  const state = initialState();
  state.historyWindow = { total: 130, positions: [5, 129], turns: 12 };
  state.messages = [
    {
      role: "tool",
      name: "invite",
      input: {},
      result: { status: "ok", delivery: "sent" },
      citations: [],
    },
    { role: "user", text: "What did we send?" },
    { role: "assistant", text: "One invitation.", citations: [] },
    { role: "user", text: "Who received it?" },
  ];
  expect(turnCount(state)).toBe(13);
  expect(
    selectModelHistory(state.messages, (_, position) => [position], state.historyWindow),
  ).toEqual({
    entries: [5, 129, 130, 131],
    shortened: true,
  });
});
