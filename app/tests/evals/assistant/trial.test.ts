import assert from "node:assert/strict";

import { DatabaseError } from "pg";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { calibrateInvitationReply, runTrial } from "./trial";

const { command, advance, query, migrate, dispose } = vi.hoisted(() => ({
  command: vi.fn(),
  advance: vi.fn(),
  query: vi.fn(),
  migrate: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock("@merit/test-support/test-database", () => ({
  createTestDatabase: async () => ({ client: { query }, migrate, dispose }),
}));

vi.mock("../../../src/server/assistant/host.server", () => ({
  createAssistantHost: () => ({ command }),
  createAssistantRuntime: () => ({ turns: { advance } }),
}));

vi.mock("./fixture", () => ({
  seedTrial: async () => ({ dependencies: {} }),
  workspaceSlug: "fixture",
  manager: { userId: "manager" },
}));

const runInvitation = (scripted = false) =>
  runTrial(
    "reviewer-invitation",
    { provider: "openai", model: "test", apiKey: "fixture" },
    scripted,
  );

beforeEach(() => vi.resetAllMocks());

const sensitive = "provider response included an example credential";

it.each([
  [new TypeError(sensitive, { cause: new Error(sensitive) }), "TypeError"],
  [new assert.AssertionError({ message: sensitive }), "AssertionError"],
  [
    Object.assign(new DatabaseError(sensitive, 0, "error"), { code: "23505" }),
    "PostgreSQL error (23505)",
  ],
])("reports safe details for the failing phase as %s", async (reason, summary) => {
  command.mockRejectedValueOnce(reason);

  const observation = await runInvitation();

  expect(observation).toMatchObject({
    status: "runtime_error",
    grade: null,
    error: `Start conversation: ${summary}.`,
  });
  expect(JSON.stringify(observation)).not.toContain(sensitive);
});

it("keeps the scripted provider phase when its failure reaches the conversation driver", async () => {
  const originalFetch = globalThis.fetch;
  const snapshot = {
    id: "trial-conversation",
    status: "idle",
    revision: 1,
    messages: [],
    groups: [],
    progress: [],
  };
  command
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(Response.json(snapshot, { status: 201 }))
    .mockResolvedValueOnce(Response.json(snapshot, { status: 202 }));
  query.mockResolvedValueOnce({ rows: [] });
  advance.mockImplementationOnce(() =>
    fetch("https://api.openai.com/v1/chat/completions", { method: "POST", body: sensitive }),
  );

  const observation = await runInvitation(true);

  expect(observation).toMatchObject({
    status: "runtime_error",
    grade: null,
    error: "Read scripted provider request: SyntaxError.",
  });
  expect(JSON.stringify(observation)).not.toContain(sensitive);
  expect(globalThis.fetch).toBe(originalFetch);
});

it("preserves the message from a deterministic trial check", async () => {
  command.mockResolvedValueOnce(new Response(null, { status: 500 }));

  await expect(runInvitation()).resolves.toMatchObject({
    status: "runtime_error",
    grade: null,
    error: "Assistant consent returned HTTP 500.",
  });
});

it("still rejects a migration failure and disposes the trial database", async () => {
  const error = new Error("fixture migration failure");
  migrate.mockRejectedValueOnce(error);

  await expect(runInvitation()).rejects.toBe(error);
  expect(dispose).toHaveBeenCalledOnce();
});

it("fails calibration when an unrelated setup error prevents grading the reply", async () => {
  command.mockResolvedValueOnce(new Response(null, { status: 500 }));

  await expect(
    calibrateInvitationReply({ provider: "openai", model: "test", apiKey: "fixture" }),
  ).rejects.toThrow("did not isolate the stale recipient reply");
});
