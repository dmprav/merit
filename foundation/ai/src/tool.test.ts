import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { defineActorTool } from "./tool";

const setup = () => {
  const operation = vi.fn();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});

  const tool = defineActorTool(
    "sample_tool",
    {
      description: "Sample tool",
      inputSchema: z.strictObject({ count: z.number().int().positive() }),
      outputSchema: z.object({ status: z.literal("ok"), count: z.number() }),
      errorSchema: z.object({ status: z.literal("not_found") }),
    },
    operation,
  );

  return { tool, operation, log };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("defineActorTool", () => {
  it("returns the validated domain result directly to an in-app caller", async () => {
    const { tool, operation } = setup();
    operation.mockResolvedValueOnce({ status: "ok", count: 3, internal: "private" });
    const input = tool.inputSchema.parse({ count: 3 });
    expect(await tool.executeParsed(input)).toEqual({ status: "ok", count: 3 });
    expect(operation).toHaveBeenCalledWith({ count: 3 });
  });

  it("executes a parsed input without applying its schema transform a second time", async () => {
    const tool = defineActorTool(
      "count_characters",
      {
        description: "Return the input length",
        inputSchema: z.string().transform((text) => text.length),
        outputSchema: z.object({ status: z.literal("ok"), count: z.number() }),
        errorSchema: z.never(),
      },
      async (count) => ({ status: "ok", count, privateValue: "redact" }),
    );

    const input = tool.inputSchema.parse("abc");
    expect(await tool.executeParsed(input)).toEqual({ status: "ok", count: 3 });
  });

  it("correlates an operation failure without disclosing the exception message", async () => {
    const { tool, operation, log } = setup();
    operation.mockRejectedValueOnce(new Error("database connection refused"));
    const response = await tool.executeParsed(tool.inputSchema.parse({ count: 1 }));
    const result = z
      .object({ status: z.literal("unavailable"), diagnosticId: z.uuid() })
      .parse(response);
    expect(JSON.stringify(response)).not.toContain("database connection refused");
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "[merit:error]",
      JSON.stringify({
        surface: "server",
        operation: "tool.sample_tool.operation",
        errorType: "Error",
        tags: { diagnosticId: result.diagnosticId },
      }),
    );
  });
});
