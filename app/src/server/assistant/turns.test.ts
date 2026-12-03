import { assert, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { address, fixture, ok } from "@merit/assistant/testing";

import { createProviderAdapter } from "../ai-providers/adapter.server";
import { observeProviderAttempt } from "../ai-providers/ai-provider-attempt.server";

const observedFixture = async () => {
  const persistAttempt = vi.fn(async () => {});
  const ctx = await fixture(async (_db, organizationId, attemptId, conversationId, turnNumber) =>
    observeProviderAttempt(
      {
        organizationId,
        attemptId,
        conversationId,
        turnNumber,
        requestedModel: "merit-test",
        feature: "assistant",
        provider: "openai",
      },
      persistAttempt,
    ),
  );
  return { ctx, persistAttempt };
};

it("retries immediately without spending a model step when listing tools fails before dispatch", async () => {
  const { ctx, persistAttempt } = await observedFixture();
  vi.spyOn(ctx.catalog, "list").mockRejectedValueOnce(new Error("Catalog unavailable"));

  await expect(ctx.turns.advance(...address)).rejects.toThrow("Catalog unavailable");
  expect(ctx.model).not.toHaveBeenCalled();
  expect(persistAttempt).toHaveBeenCalledExactlyOnceWith({ outcome: "not_sent", elapsedMs: 0 });
  const row = await ctx.store.read(...address);
  expect(row).toMatchObject({ status: "running", state: { steps: 0 } });
  expect(row?.state).not.toHaveProperty("modelAttempt");

  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect(await ctx.open()).toMatchObject({ status: "completed" });
  expect(ctx.model).toHaveBeenCalledOnce();
});

it("saves an available answer when its worker is cancelled during accounting", async () => {
  const { ctx, persistAttempt } = await observedFixture();
  const cancellation = new AbortController();
  persistAttempt.mockImplementationOnce(async () => cancellation.abort());

  expect(await ctx.turns.advance(...address, cancellation.signal)).toBe("progressed");
  expect(await ctx.open()).toMatchObject({ status: "completed" });
  expect(ctx.model).toHaveBeenCalledOnce();
});

it("pages a large saved private draft through provider calls and cites the original observation", async () => {
  const { ctx } = await observedFixture();
  const conclusion = "The matching grant was withdrawn.";
  ctx.catalog.read.mockResolvedValueOnce({
    ...ok,
    result: {
      status: "ok",
      draft: { reasoning: "a".repeat(4250) + conclusion + "b".repeat(35000) },
    },
    citations: [{ kind: "observation", recordId: "assignment", label: "Review", version: "v3" }],
  });

  const toolCall = (name: string, input: Record<string, unknown>) =>
    Response.json({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              { type: "function", function: { name, arguments: JSON.stringify({ input }) } },
            ],
          },
        },
      ],
    });

  const lastResult = (request?: RequestInit) => {
    assert(typeof request?.body === "string");
    expect(Buffer.byteLength(request.body)).toBeLessThan(32 * 1024);
    const body = z
      .object({
        messages: z.array(z.object({ content: z.string().nullable() })),
        tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
      })
      .parse(JSON.parse(request.body));
    expect(body.tools.map((tool) => tool.function.name)).toContain("read_observation");
    const content = body.messages.at(-1)?.content;
    assert(typeof content === "string");
    return z
      .object({
        result: z.object({
          observation: z.number(),
          text: z.string().optional(),
          nextCursor: z.number().nullable().optional(),
        }),
        evidence: z.array(z.string()),
      })
      .parse(JSON.parse(content));
  };

  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected provider request"))
    .mockResolvedValueOnce(toolCall("get_reviewer_assignment", { assignmentId: "assignment" }))
    .mockImplementationOnce(async (_url, request) => {
      const { result } = lastResult(request);
      return toolCall("read_observation", {
        observation: result.observation,
        section: "result",
        cursor: 0,
      });
    })
    .mockImplementationOnce(async (_url, request) => {
      const { result } = lastResult(request);
      expect(result.text).toContain("reasoning");
      expect(result.text).not.toContain(conclusion);
      return toolCall("read_observation", {
        observation: result.observation,
        section: "result",
        cursor: result.nextCursor,
      });
    })
    .mockImplementationOnce(async (_url, request) => {
      const { result, evidence } = lastResult(request);
      expect(result.text).toContain(conclusion);
      return Response.json({
        choices: [
          { finish_reason: "stop", message: { content: conclusion + " [" + evidence[0] + "]" } },
        ],
      });
    });
  try {
    ctx.model.mockImplementation(
      createProviderAdapter({ provider: "openai", apiKey: "test-only", model: "merit-test" })
        .assistant,
    );
    await ctx.run();
    expect(await ctx.open()).toMatchObject({
      status: "completed",
      messages: [{ role: "user" }, { text: conclusion + " [E1]", citations: [{ version: "v3" }] }],
    });
    expect(ctx.catalog.read).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});
