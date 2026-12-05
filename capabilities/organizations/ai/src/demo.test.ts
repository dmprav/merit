import { assert, expect, it, vi } from "vite-plus/test";

import { createDemoTools } from "./demo";

it("preserves recovery details and plain unavailable results from the demo operation", async () => {
  const failure = {
    status: "unavailable",
    message: "Read the current state before retrying.",
    diagnosticId: crypto.randomUUID(),
  };
  const start = vi
    .fn()
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce({ status: "unavailable" });
  const [demo] = createDemoTools({ userId: "manager" }, { start }, vi.fn());
  assert(demo);
  expect(await demo.executeParsed(demo.inputSchema.parse({}))).toEqual(failure);
  expect(await demo.executeParsed(demo.inputSchema.parse({}))).toEqual({ status: "unavailable" });
});

it("returns the workspace home link even when no sample round is available", async () => {
  const ready = {
    status: "ready" as const,
    workspaceId: "example-id",
    workspaceSlug: "demo-example",
    expiresAt: "2026-11-29T12:00:00.000Z",
  };
  const url = "https://merit.example/app/demo-example/rounds";
  const workspaceHomeUrl = vi.fn(() => url);
  const [start] = createDemoTools(
    { userId: "manager" },
    { start: vi.fn().mockResolvedValue(ready) },
    workspaceHomeUrl,
  );
  assert(start);
  const input = start.inputSchema.parse({});
  expect(await start.executeParsed(input)).toEqual({ status: "ok", demo: { ...ready, url } });
  expect(workspaceHomeUrl).toHaveBeenCalledWith({
    slug: ready.workspaceSlug,
    canWorkOnGrants: true,
    canViewTeam: true,
  });
});
