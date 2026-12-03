import { expect, it } from "vite-plus/test";

import {
  assistantDecisionForCalls,
  assistantModelInstructions,
  assistantModelTools,
} from "./model";

it("describes clarification and dependency indices alongside the workspace input schema", () => {
  const inputSchema = { type: "object", properties: { recipient: { type: "string" } } };
  const tools = assistantModelTools([
    { name: "invite", description: "Invite a reviewer", inputSchema, write: true },
  ]);

  expect(assistantModelInstructions).toContain("ask_for_clarification");
  expect(tools).toMatchObject([
    {
      name: "ask_for_clarification",
      inputSchema: { required: ["question"], additionalProperties: false },
    },
    {
      name: "invite",
      description: "Invite a reviewer",
      inputSchema: {
        required: ["input"],
        additionalProperties: false,
        properties: { input: inputSchema, dependsOn: { items: { type: "integer", minimum: 0 } } },
      },
    },
  ]);
});

it("asks a trimmed clarification question before processing workspace calls in the same reply", () => {
  expect(
    assistantDecisionForCalls([
      { name: "invite", args: { input: { recipient: "Alex" } } },
      { name: "ask_for_clarification", args: { question: "  Which round?  " } },
    ]),
  ).toEqual({ kind: "clarification", text: "Which round?" });
});

it.each([{ question: " " }, { question: "Which round?", input: {} }])(
  "rejects an invalid clarification payload",
  (args) => {
    expect(() => assistantDecisionForCalls([{ name: "ask_for_clarification", args }])).toThrow();
  },
);

it("preserves workspace call order and valid dependency indices", () => {
  expect(
    assistantDecisionForCalls([
      { name: "inspect", args: { input: { round: "A" } } },
      { name: "invite", args: { input: { recipient: "Alex" }, dependsOn: [0] } },
    ]),
  ).toEqual({
    kind: "calls",
    calls: [
      { name: "inspect", input: { round: "A" } },
      { name: "invite", input: { recipient: "Alex" }, dependsOn: [0] },
    ],
  });
  expect(() =>
    assistantDecisionForCalls([{ name: "invite", args: { input: {}, dependsOn: [-1] } }]),
  ).toThrow();
});
