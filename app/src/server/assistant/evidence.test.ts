import { expect, it } from "vite-plus/test";

import { initialState, recordAnswer, recordReceipt } from "@merit/assistant/domain";
import { readObservation } from "@merit/assistant/observation";

import { openAiHistory } from "./context.server";

const submission = (recordId: string, version: string) => ({
  kind: "submission",
  label: recordId,
  recordId,
  version,
});

it("reopens a citation whose tool result has fallen outside the provider history", () => {
  const state = initialState();
  recordReceipt(
    state,
    "get_submission",
    {},
    {
      result: { status: "ok", score: 8 },
      dependencies: [],
      citations: [submission("A", "1"), submission("B", "2")],
    },
  );
  for (let index = 0; index < 128; index++) {
    state.messages.push({ role: "user", text: "Continue" });
  }
  expect(recordAnswer(state, "Submission B scored eight [E2].")).toBe(true);
  const history = openAiHistory(state.messages, "Instructions");
  expect(history).not.toContainEqual(expect.objectContaining({ role: "tool" }));
  expect(history).toContainEqual({ role: "assistant", content: "Submission B scored eight [E2]." });

  const input = { observation: "E2", section: "result", cursor: 0 };
  expect(readObservation(state.messages, input)).toMatchObject({
    result: { observation: 0, text: '{"status":"ok","score":8}' },
    citations: [submission("B", "2")],
  });
  expect(readObservation(state.messages, { ...input, observation: "E3" }).result.status).toBe(
    "invalid_input",
  );
});
