import { expect, it } from "vite-plus/test";

import { readObservation } from "./observation";
import { initialState, messagePosition, recordAnswer, recordReceipt } from "./state";

const submission = (recordId: string, version: string) => ({
  kind: "submission",
  label: recordId,
  recordId,
  version,
});

it("retrieves every original result that contributed to the same citation", () => {
  const state = initialState();
  const input = { observation: "E1", section: "result", cursor: 0 };
  for (const page of [1, 2]) {
    recordReceipt(
      state,
      "get_application_content",
      { page },
      {
        result: { status: "ok", page },
        dependencies: [],
        citations: [submission("A", "1")],
      },
    );
    recordReceipt(state, "read_observation", input, readObservation(state.messages, input));
  }
  const first = readObservation(state.messages, input);
  expect(first.result).toMatchObject({ nextOccurrence: 1, text: '{"status":"ok","page":1}' });
  const second = readObservation(state.messages, {
    ...input,
    occurrence: first.result.nextOccurrence,
  });
  expect(second.result).toMatchObject({ nextOccurrence: null, text: '{"status":"ok","page":2}' });
  expect(readObservation(state.messages, { ...input, occurrence: 2 }).result.status).toBe(
    "invalid_input",
  );
});

it("requires a citation from a newly inspected version when an older key cites the same record", () => {
  const state = initialState();
  recordReceipt(
    state,
    "inspect",
    {},
    {
      dependencies: [],
      result: { status: "ok" },
      citations: [submission("A", "1"), submission("B", "1")],
    },
  );
  state.messages.push({ role: "user", text: "Compare the scores." });
  recordReceipt(
    state,
    "inspect",
    {},
    {
      dependencies: [],
      result: { status: "ok" },
      citations: [submission("A", "2"), submission("C", "1")],
    },
  );
  expect(recordAnswer(state, "A scored eight [E1]. C scored five [E4].")).toBe(false);
  expect(recordAnswer(state, "A improved from six [E1] to eight [E3].")).toBe(true);
  expect(recordAnswer(state, "B previously scored seven [E2].")).toBe(true);
  const input = { observation: "E1", section: "result", cursor: 0 };
  recordReceipt(state, "read_observation", input, readObservation(state.messages, input));
  expect(recordAnswer(state, "A originally scored six [E1].")).toBe(true);
});

it.each([undefined, { positions: [210], total: 211, turns: 5 }])(
  "asks for a citation only of the evidence the request carried, and keeps a receipt written meanwhile (%j)",
  (window) => {
    const state = initialState();
    state.messages.push({ role: "user", text: "Summarize the committee." });
    state.historyWindow = window;
    const sent = messagePosition(state.messages.length, state.historyWindow);
    // A stopped review's outcome is recorded while the model works on a request that never saw it.
    recordReceipt(
      state,
      "run_ai_review",
      {},
      {
        dependencies: [],
        result: { status: "ok", phase: "execution" },
        citations: [{ kind: "ai_review", label: "AI review", recordId: "R", version: "1" }],
      },
    );

    expect(recordAnswer(state, "Nothing was asked of the committee yet.", { sent })).toBe(true);
    expect(state.messages.map((entry) => entry.role)).toEqual(["user", "tool", "assistant"]);

    // Without the dispatch point, the later receipt is demanded of an answer that could not cite it.
    const strict = initialState();
    strict.messages.push({ role: "user", text: "Summarize the committee." });
    recordReceipt(
      strict,
      "run_ai_review",
      {},
      {
        dependencies: [],
        result: { status: "ok" },
        citations: [{ kind: "ai_review", label: "AI review", recordId: "R", version: "1" }],
      },
    );
    expect(recordAnswer(strict, "Nothing was asked of the committee yet.")).toBe(false);

    // Evidence the request did carry still has to be cited.
    const seen = initialState();
    seen.messages.push({ role: "user", text: "Summarize the committee." });
    recordReceipt(
      seen,
      "list_applications",
      {},
      { dependencies: [], result: { status: "ok" }, citations: [submission("A", "1")] },
    );
    expect(recordAnswer(seen, "There is one application.", { sent: seen.messages.length })).toBe(
      false,
    );
    expect(
      recordAnswer(seen, "There is one application [E1].", { sent: seen.messages.length }),
    ).toBe(true);
  },
);

it("pages stored observations by number and bounds requests for missing or expired cursors", () => {
  const state = initialState();
  recordReceipt(
    state,
    "inspect",
    {},
    {
      result: { status: "ok", text: "a".repeat(4096) },
      citations: [submission("A", "1")],
      dependencies: [],
    },
  );
  const result = { observation: 0, cursor: 0, section: "result" };
  const page = readObservation(state.messages, result);
  expect(page.result.nextCursor).toBe(4096);
  expect(page.citations).toHaveLength(1);
  expect(readObservation(state.messages, { ...result, section: "evidence" }).result.text).toContain(
    '"key":"E1"',
  );
  for (const invalid of [{}, { ...result, cursor: 5000 }, { ...result, observation: 1 }]) {
    expect(readObservation(state.messages, invalid).result.status).toBe("invalid_input");
  }
});
