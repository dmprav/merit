import { assert, afterEach, expect, it, vi } from "vite-plus/test";

import { createProviderAdapter } from "../ai-providers/adapter.server";
import { observeProviderAttempt } from "../ai-providers/ai-provider-attempt.server";

const configured = createProviderAdapter({
  provider: "openai",
  apiKey: "test-only",
  model: "merit-test",
}).assistant;

const model = (input: Parameters<typeof configured>[0]) =>
  configured({
    ...input,
    attempt: observeProviderAttempt(
      {
        organizationId: "workspace",
        attemptId: "attempt",
        conversationId: "chat",
        turnNumber: 1,
        requestedModel: "merit-test",
        provider: "openai",
        feature: "assistant",
      },
      async () => {},
    ),
  });

afterEach(() => vi.unstubAllGlobals());

it("rejects truncated provider generations and oversized response bodies", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: "length", message: { content: "partial" } }] }),
    )
    .mockResolvedValueOnce(new Response(" ".repeat(1_048_577)));
  vi.stubGlobal("fetch", fetch);
  await expect(model({ messages: [], tools: [] })).rejects.toThrow();
  await expect(model({ messages: [], tools: [] })).rejects.toThrow("exceeded its limit");
});

it.each([
  {
    finish_reason: "stop",
    message: {
      content: "Answer",
      tool_calls: [{ type: "function", function: { name: "inspect", arguments: '{"input":{}}' } }],
    },
  },
  { finish_reason: "tool_calls", message: { content: "Unexpected answer" } },
])("rejects an OpenAI choice whose $finish_reason disagrees with its payload", async (choice) => {
  vi.stubGlobal("fetch", async () => Response.json({ choices: [choice] }));
  await expect(model({ messages: [], tools: [] })).rejects.toThrow();
});

it("forwards the configured model and evidence history with provider storage disabled", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              {
                type: "function",
                function: { name: "inspect", arguments: '{"input":{"id":"A"}}' },
              },
            ],
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(
    model({
      messages: [
        { role: "tool", name: "find", input: {}, result: { status: "ok" }, citations: [] },
      ],
      tools: [
        { name: "inspect", description: "Inspect", inputSchema: { type: "object" }, write: false },
      ],
    }),
  ).resolves.toEqual({ kind: "calls", calls: [{ name: "inspect", input: { id: "A" } }] });
  const body = fetch.mock.calls[0]?.[1]?.body;
  assert(typeof body === "string");
  expect(JSON.parse(body)).toMatchObject({
    model: "merit-test",
    store: false,
    service_tier: "default",
    messages: [
      { role: "system" },
      { role: "assistant", tool_calls: [{ id: "merit_0" }] },
      { role: "tool", tool_call_id: "merit_0" },
    ],
  });
});

it("pauses for clarification when a parallel reply also requests a workspace tool", async () => {
  const question = "Which round do you mean?";
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              { type: "function", function: { name: "inspect", arguments: '{"input":{}}' } },
              {
                type: "function",
                function: {
                  name: "ask_for_clarification",
                  arguments: JSON.stringify({ question }),
                },
              },
            ],
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(model({ messages: [], tools: [] })).resolves.toEqual({
    kind: "clarification",
    text: question,
  });
});

it("keeps the current request, citations and recent action outcomes within a bounded history", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: "A response" } }],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const history: Parameters<typeof model>[0]["messages"] = Array.from({ length: 200 }, (_, i) => ({
    role: "user",
    text: `Earlier message ${i}: ${"x".repeat(4000)}`,
  }));
  history.push(
    {
      role: "tool",
      name: "invite",
      input: { recipient: "a" },
      result: { status: "succeeded", phase: "execution", delivery: "sent" },
      citations: [],
    },
    { role: "user", text: "Compare the latest applications." },
    {
      role: "tool",
      name: "inspect",
      input: {},
      result: { status: "ok", full: "z".repeat(200000) },
      citations: [
        { kind: "material", recordId: "A", label: "Submission", version: "2", key: "E7" },
      ],
    },
  );
  await model({ messages: history, tools: [] });
  const body = fetch.mock.calls[0]?.[1]?.body;
  assert(typeof body === "string");
  expect(Buffer.byteLength(body)).toBeLessThan(170_000);
  for (const value of [
    "Compare the latest applications.",
    "were omitted",
    "E7",
    "succeeded",
    "sent",
  ]) {
    expect(body).toContain(value);
  }
  expect(body).not.toContain("Earlier message 0:");
});

const haikuModels = ["claude-haiku-5-5", "claude-haiku-5-5-2026-11-01"];

it.each(haikuModels)("sends native Messages with paired evidence for %s", async (model) => {
  const attempt = observeProviderAttempt(
    {
      provider: "anthropic",
      organizationId: "alder",
      attemptId: "attempt",
      conversationId: "chat",
      turnNumber: 1,
      feature: "assistant",
      requestedModel: model,
    },
    async () => {},
  );
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json(
      {
        model,
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "private" },
          { type: "tool_use", name: "read_application", input: { input: { id: "A" } } },
        ],
      },
      { headers: { "request-id": "req_claude" } },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const claude = createProviderAdapter({
    provider: "anthropic",
    apiKey: "claude-key",
    anthropicWorkspaceId: "wrkspc_test",
    model,
  }).assistant;
  const decision = await claude({
    messages: [
      { role: "user", text: "What changed?" },
      {
        role: "tool",
        name: "list_applications",
        input: {},
        result: { status: "ok" },
        citations: [],
      },
    ],
    tools: [
      {
        name: "read_application",
        description: "Read",
        inputSchema: { type: "object" },
        write: false,
      },
    ],
    guidance: "Check the evidence",
    attempt,
  });
  expect(decision).toEqual({
    kind: "calls",
    calls: [{ name: "read_application", input: { id: "A" } }],
  });
  const [url, options] = fetch.mock.calls[0]!;
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  expect(options?.headers).toMatchObject({
    "x-api-key": "claude-key",
    "anthropic-workspace-id": "wrkspc_test",
    "anthropic-version": "2023-06-01",
  });
  assert(typeof options?.body === "string");
  const body: unknown = JSON.parse(options.body);
  expect(body).toMatchObject({
    model,
    max_tokens: 8192,
    service_tier: "standard_only",
    thinking: { type: "disabled" },
    system: expect.stringContaining("Check the evidence") as unknown,
    messages: [
      { role: "user", content: "What changed?" },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "merit_1", name: "list_applications", input: { input: {} } },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "merit_1" }] },
    ],
    tools: [
      { name: "ask_for_clarification" },
      { name: "read_application", input_schema: { required: ["input"] } },
    ],
  });
  expect(body).not.toHaveProperty("store");
});

it("budgets Claude history in native bytes and pairs retained receipts by conversation position", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "The invitation was sent." }],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const claude = createProviderAdapter({
    provider: "anthropic",
    apiKey: "test",
    model: "claude-haiku-5-5",
  }).assistant;
  const quoted = '"'.repeat(12_000);
  await claude({
    messages: [
      {
        role: "tool",
        name: "invite",
        input: { note: quoted },
        result: { status: "succeeded", phase: "execution", delivery: "sent" },
        citations: [],
      },
      { role: "user", text: "What was sent?" },
      {
        role: "tool",
        name: "inspect",
        input: {},
        result: { status: "ok", details: "x".repeat(40_000) },
        citations: [
          { kind: "material", recordId: "A", version: "2", label: "Submission", key: "E7" },
        ],
      },
    ],
    tools: [],
    attempt: observeProviderAttempt(
      {
        provider: "anthropic",
        feature: "assistant",
        organizationId: "alder",
        attemptId: "test",
        conversationId: "chat",
        turnNumber: 1,
        requestedModel: "claude-haiku-5-5",
      },
      async () => {},
    ),
    historyWindow: { total: 130, positions: [4, 128, 129], turns: 2 },
  });

  const request = fetch.mock.calls[0]?.[1]?.body;
  assert(typeof request === "string");
  expect(JSON.parse(request)).toMatchObject({
    system: expect.stringContaining("Use read_observation") as unknown,
    messages: [
      { role: "user", content: "Earlier conversation context follows." },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "merit_4",
            input: { input: { note: expect.stringMatching(/^"{12000}$/u) as unknown } },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "merit_4",
            content: JSON.stringify({
              result: { status: "succeeded", phase: "execution", delivery: "sent" },
              evidence: [],
            }),
          },
        ],
      },
      { role: "user", content: "What was sent?" },
      { role: "assistant", content: [{ type: "tool_use", id: "merit_129" }] },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "merit_129",
            content: JSON.stringify({
              result: {
                status: "ok",
                detailsOmitted: true,
                observation: 129,
                evidenceKeys: ["E7"],
              },
              evidence: [],
            }),
          },
        ],
      },
    ],
  });
});

it("accepts complete Claude answers or clarifications and rejects partial or inconsistent replies", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: "The invitation is pending [E1]." }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            name: "ask_for_clarification",
            input: { question: "Which application?" },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        stop_reason: "max_tokens",
        content: [{ type: "text", text: "Incomplete answer" }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        stop_reason: "end_turn",
        content: [
          { type: "text", text: "Answer" },
          { type: "tool_use", name: "read_application", input: { input: { id: "A" } } },
        ],
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const model = createProviderAdapter({
    provider: "anthropic",
    apiKey: "test",
    model: "claude-haiku-5-5",
  }).assistant;

  const run = () =>
    model({
      messages: [{ role: "user", text: "Check" }],
      tools: [],
      attempt: observeProviderAttempt(
        {
          provider: "anthropic",
          feature: "assistant",
          organizationId: "alder",
          attemptId: "test",
          conversationId: "chat",
          turnNumber: 1,
          requestedModel: "claude-haiku-5-5",
        },
        async () => {},
      ),
    });

  await expect(run()).resolves.toEqual({ kind: "answer", text: "The invitation is pending [E1]." });
  await expect(run()).resolves.toEqual({ kind: "clarification", text: "Which application?" });
  await expect(run()).rejects.toThrow();
  await expect(run()).rejects.toThrow("Claude returned an incomplete decision.");
});
