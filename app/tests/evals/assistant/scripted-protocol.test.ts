import { expect, it } from "vite-plus/test";

import { readScriptedRequest, scriptedModels } from "./scripted-protocol";

const endpoint = "https://api.anthropic.com/v1/messages";
const receipt = JSON.stringify({ result: { status: "ok" }, evidence: [] });

const request = (toolResultId = "merit_1", url = endpoint, thinking = "disabled") =>
  new Request(url, {
    method: "POST",
    body: JSON.stringify({
      model: scriptedModels.anthropic.model,
      thinking: { type: thinking },
      messages: [
        { role: "user", content: "Check the saved draft." },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "merit_1",
              name: "get_reviewer_assignment",
              input: { input: { assignmentId: "draft" } },
            },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: toolResultId, content: receipt }],
        },
      ],
    }),
  });

it("reads native Anthropic receipts and returns native tool and text replies", async () => {
  const turn = await readScriptedRequest(request());
  expect(turn.receipts).toEqual([receipt]);
  await expect(turn.call("read_observation", { observation: "E1" }).json()).resolves.toEqual({
    model: scriptedModels.anthropic.model,
    stop_reason: "tool_use",
    content: [
      {
        type: "tool_use",
        id: "toolu_scripted",
        name: "read_observation",
        input: { input: { observation: "E1" } },
      },
    ],
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  await expect(turn.answer("Recovered draft [E1].").json()).resolves.toMatchObject({
    stop_reason: "end_turn",
    content: [{ type: "text", text: "Recovered draft [E1]." }],
  });
});

it("rejects a receipt that does not match the preceding Anthropic tool call", async () => {
  await expect(readScriptedRequest(request("merit_2"))).rejects.toThrow("wrong tool-use ID");
});

it("requires the scripted Haiku request to disable thinking", async () => {
  await expect(readScriptedRequest(request("merit_1", endpoint, "enabled"))).rejects.toThrow(
    "disabled",
  );
});

it("rejects a lookalike or alternate endpoint", async () => {
  await expect(readScriptedRequest(request("merit_1", `${endpoint}?proxy=1`))).rejects.toThrow(
    "Unexpected scripted request.",
  );
});
