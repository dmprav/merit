import { randomUUID } from "node:crypto";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterEach, assert, expect, vi } from "vite-plus/test";

import type { DatabaseRunner } from "@merit/db";
import { setWorkspaceAiConsent } from "@merit/organizations/server/ai-consent";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import {
  createReviewService,
  executeAiReviewRun,
  settleInterruptedAiReviewRun,
} from "@merit/reviews/server";
import { aiReviewTest as it, questionId } from "@merit/reviews/testing/ai-review";
import { setErrorReporter } from "@merit/telemetry/errors";
import { ensureServerTelemetry, shutdownServerTelemetry } from "@merit/telemetry/server";

import {
  prepareAiAttempt,
  type AiProviderObserver,
} from "../src/server/ai-providers/ai-provider-attempt.server";
import { createAiReviewer } from "../src/server/ai-providers/ai-reviewer.server";
import { observeAiGeneration } from "../src/server/ai-providers/ai-tracing.server";
import { createAssistantRuntime } from "../src/server/assistant/host.server";
import type { AiProviderConfig } from "../src/server/runtime-config.server";
import { readTracingConfig } from "../src/server/tracing-config.server";

const config = {
  provider: "openai",
  apiKey: "test-only-private-key",
  model: "gpt-4.1-mini",
} as const;
const usage = {
  prompt_tokens: 3200,
  completion_tokens: 800,
  prompt_tokens_details: { cached_tokens: 200 },
};

const completion = (content: string) =>
  Response.json(
    {
      model: "returned-model",
      usage,
      choices: [{ finish_reason: "stop", message: { content } }],
    },
    { headers: { "x-request-id": "req_test" } },
  );

const assistant = async (runtime: DatabaseRunner, provider: AiProviderConfig = config) => {
  const { turns, store } = createAssistantRuntime(
    {
      database: runtime,
      invitationOrigin: "https://merit.test",
      startReviewerMessage: async () => true,
    },
    provider,
  );
  const chat = await turns.create(actor, workspaceSlug);
  return { turns, store, chat };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const failDispatch =
  (runtime: DatabaseRunner, calls: () => number): DatabaseRunner =>
  (operation) =>
    runtime((db) =>
      db.transaction(async (tx) => {
        const callsBefore = calls();
        const value = await operation(tx);
        if (calls() > callsBefore) {
          throw new Error("Handoff commit failed");
        }
        return value;
      }),
    );

const rejectedTraceExport = async () => {
  const batches: string[] = [];
  const sent = deferred<void>();
  const telemetry = await ensureServerTelemetry(
    readTracingConfig({ MERIT_POSTHOG_TRACING: "1", VITE_POSTHOG_KEY: "ph_project" }, "worker"),
    {
      fetchFn: async (url, init) => {
        expect(url).toBe("https://eu.i.posthog.com/i/v0/ai/otel");
        batches.push(await new Request(url, init).text());
        sent.resolve();
        return new Response(null, { status: 503 });
      },
    },
  );
  return async (runId: string) => {
    // The timer may have exported during the DB work; flush any batch that is still queued.
    await telemetry!.forceFlush().catch(() => undefined);
    await sent.promise;
    expect(batches).toHaveLength(1);
    const payload = JSON.parse(batches[0]!) as {
      resourceSpans: {
        scopeSpans: {
          spans: {
            name: string;
            status: { code: number };
            attributes: {
              key: string;
              value: { intValue?: string | number; stringValue?: string };
            }[];
          }[];
        }[];
      }[];
    };
    const spans = payload.resourceSpans.flatMap((r) =>
      r.scopeSpans.flatMap((scope) => scope.spans),
    );
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe("gen_ai.chat");
    expect(span.status.code).toBe(1);
    const attributes = Object.fromEntries(
      span.attributes.map(({ key, value }) => [
        key,
        value.intValue === undefined ? value.stringValue : Number(value.intValue),
      ]),
    );
    expect(attributes).toMatchObject({
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "openai",
      "gen_ai.request.model": "gpt-4.1-mini",
      "gen_ai.response.model": "returned-model",
      "gen_ai.usage.input_tokens": 3200,
      "gen_ai.usage.output_tokens": 800,
      "gen_ai.usage.cache_read.input_tokens": 200,
      "http.response.status_code": 200,
      "merit.ai.outcome": "unverifiable_citation",
    });
    expect(batches[0]).not.toMatch(/private|req_test|Repair workshops|participant numbers|alder/iu);
    expect(batches[0]).not.toContain(runId);
  };
};

afterEach(async () => {
  await shutdownServerTelemetry();
  vi.unstubAllGlobals();
  setErrorReporter(null);
});

it("accounts for all 4,000 tokens of an HTTP 200 review with an unverifiable citation", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime, rows } = await aiReviewSetup({ withCriteria: false });
  const reviewer = createAiReviewer(config);
  assert(reviewer);
  const service = createReviewService({ database: runtime, reviewer });
  const runId = randomUUID();
  await service.startAiReviewRun(actor, { ...address, runId });
  const report = vi.fn();
  const finished = vi.fn();
  setErrorReporter(report);
  const verifyExport = await rejectedTraceExport();

  const observe: AiProviderObserver = (start) => {
    const end = observeAiGeneration(start);
    return (event) => {
      end(event);
      finished(event);
    };
  };

  const fetch = vi.fn(async () => {
    // An independent owner connection sees the intent before the provider receives the request.
    const { rows } = await database.client.query(
      "SELECT run_id, outcome FROM ai_provider_attempts",
    );
    expect(rows).toEqual([{ run_id: runId, outcome: null }]);
    const output = {
      criteria: [
        {
          criterionId: null,
          claims: [
            {
              text: "private claim",
              citations: [
                {
                  source: questionId,
                  part: "response",
                  quote: "private fabricated citation",
                },
              ],
            },
          ],
          gaps: [],
          strengths: [],
          weaknesses: [],
          concerns: [],
        },
      ],
      questions: [],
      reasoning: "private reasoning",
      position: "Fund",
      amount: { minorUnits: "8000", currency: "EUR" },
    };
    return completion(JSON.stringify(output));
  });
  vi.stubGlobal("fetch", fetch);

  const execute = () =>
    executeAiReviewRun(
      runtime,
      { organizationId: "alder", runId },
      {
        reviewer,
        prepareAttempt: (tx, identity) =>
          prepareAiAttempt(runtime, tx, identity, config.provider, observe),
      },
    );

  await execute();
  await execute();
  await verifyExport(runId);
  expect(fetch).toHaveBeenCalledOnce();
  expect(await rows()).toBe(0);
  expect(await service.getAiReviewRun(actor, { ...address, runId })).toMatchObject({
    run: { state: "failed" },
  });
  const attempts = (await database.client.query("SELECT * FROM ai_provider_attempts")).rows;
  expect(attempts).toEqual([
    expect.objectContaining({
      organization_id: "alder",
      feature: "ai_review",
      run_id: runId,
      outcome: "unverifiable_citation",
      http_status: 200,
      request_id: "req_test",
      input_tokens: 3200,
      output_tokens: 800,
      cached_input_tokens: 200,
      requested_model: "gpt-4.1-mini",
      returned_model: "returned-model",
    }),
  ]);
  expect(finished).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      runId,
      outcome: "unverifiable_citation",
      httpStatus: 200,
      inputTokens: 3200,
      outputTokens: 800,
    }),
  );
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      operation: "aiReview.request",
      tags: { provider: "OpenAI", providerOutcome: "unverifiable_citation", status: 200 },
    }),
  );
  expect(JSON.stringify([attempts, finished.mock.calls, report.mock.calls])).not.toMatch(
    /private fabricated|test-only-private|Repair workshops|participant numbers/,
  );
});

it("settles Claude's reported cache, geography and token counts on the chat attempt", async ({
  aiReviewSetup,
  database,
}) => {
  const { runtime } = await aiReviewSetup();
  const model = "claude-haiku-5-5";
  const { turns, chat } = await assistant(runtime, {
    provider: "anthropic",
    apiKey: "test-only",
    model,
  });
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        model,
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Hello." }],
        usage: {
          input_tokens: 40,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5,
          inference_geo: "global",
          output_tokens: 8,
        },
      },
      { headers: { "request-id": "req_claude" } },
    ),
  );
  const address = [actor, workspaceSlug, chat.id] as const;
  await turns.start(...address, { message: "Say hello." });
  await turns.advance(...address);
  const { rows } = await database.client.query(
    `SELECT p.request_id, p.returned_model, p.input_tokens, p.cached_input_tokens, p.output_tokens,
            p.outcome, s.amount_micros FROM ai_provider_attempts p
       JOIN ai_provider_spend s USING (attempt_id) WHERE p.conversation_id = $1`,
    [chat.id],
  );
  expect(rows).toEqual([
    {
      request_id: "req_claude",
      returned_model: model,
      input_tokens: 55,
      cached_input_tokens: 10,
      output_tokens: 8,
      outcome: "succeeded",
      amount_micros: "10",
    },
  ]);
});

it("accounts for the live assistant attempt after consent withdrawal discards its reply", async ({
  aiReviewSetup,
  database,
}) => {
  const { runtime } = await aiReviewSetup();
  await database.client.query(
    "UPDATE memberships SET administration='administrator' WHERE organization_id='alder' AND user_id='dana'",
  );
  const { turns, store, chat } = await assistant(runtime);
  const address = [actor, workspaceSlug, chat.id] as const;
  await turns.start(...address, { message: "private user question" });
  const response = deferred<Response>();
  const started = deferred<void>();
  const fetch = vi.fn(() => {
    started.resolve();
    return response.promise;
  });
  vi.stubGlobal("fetch", fetch);
  const running = turns.advance(...address);
  try {
    await Promise.race([started.promise, running]);
    expect(fetch).toHaveBeenCalledOnce();
    const claimed = (
      await database.client.query<{ id: string }>(
        "SELECT model_attempt_id AS id FROM assistant_conversations WHERE id = $1",
        [chat.id],
      )
    ).rows[0];
    const pending = (
      await database.client.query(
        "SELECT attempt_id, conversation_id, turn_number, outcome FROM ai_provider_attempts",
      )
    ).rows;
    expect(pending).toEqual([
      { attempt_id: claimed?.id, conversation_id: chat.id, turn_number: 1, outcome: null },
    ]);
    await store.setConsent(actor, workspaceSlug, false);
  } finally {
    response.resolve(completion("private cancelled answer"));
    await running;
  }
  expect((await turns.open(...address))?.status).toBe("stopped");
  const attempts = (await database.client.query("SELECT * FROM ai_provider_attempts")).rows;
  expect(attempts).toEqual([
    expect.objectContaining({
      feature: "assistant",
      outcome: "succeeded",
      input_tokens: 3200,
      output_tokens: 800,
    }),
  ]);
  expect(JSON.stringify(attempts)).not.toMatch(/private user|private cancelled/);
});

it("dispatches a review and an assistant step concurrently through a single pool connection", async ({
  aiReviewSetup,
  database,
  runtimeUrl,
}) => {
  const { address } = await aiReviewSetup({ withCriteria: false });
  const pool = new Pool({ connectionString: runtimeUrl, max: 1, connectionTimeoutMillis: 1000 });

  const runtime: DatabaseRunner = async (operation) => {
    const client = await pool.connect();
    try {
      return await operation(drizzle(client));
    } finally {
      client.release();
    }
  };

  const response = deferred<Response>();
  const bothSent = deferred<void>();
  const fetch = vi.fn(() => {
    if (fetch.mock.calls.length === 2) {
      bothSent.resolve();
    }
    return response.promise.then((reply) => reply.clone());
  });
  vi.stubGlobal("fetch", fetch);
  setErrorReporter(() => {});

  try {
    const reviewer = createAiReviewer(config);
    assert(reviewer);
    const runId = randomUUID();
    await createReviewService({ database: runtime, reviewer }).startAiReviewRun(actor, {
      ...address,
      runId,
    });
    const { turns, chat } = await assistant(runtime);
    const chatAddress = [actor, workspaceSlug, chat.id] as const;
    await turns.start(...chatAddress, { message: "Say hello." });
    const running = Promise.allSettled([
      executeAiReviewRun(
        runtime,
        { organizationId: "alder", runId },
        {
          reviewer,
          prepareAttempt: (tx, identity) =>
            prepareAiAttempt(runtime, tx, identity, config.provider),
        },
      ),
      turns.advance(...chatAddress),
    ]);

    try {
      await Promise.race([bothSent.promise, running]);
      expect(fetch).toHaveBeenCalledTimes(2);
      const { rows } = await database.client.query(
        `SELECT p.feature FROM ai_provider_attempts p JOIN ai_provider_spend s USING (attempt_id)
         WHERE s.amount_micros > 0 ORDER BY p.feature`,
      );
      expect(rows).toEqual([{ feature: "ai_review" }, { feature: "assistant" }]);
    } finally {
      response.resolve(completion("Hello."));
      await running;
    }
    expect(await running).toEqual([
      expect.objectContaining({ status: "fulfilled" }),
      expect.objectContaining({ status: "fulfilled" }),
    ]);
  } finally {
    await pool.end();
  }
});

it("withholds review material when consent is revoked after spend is reserved", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  await database.client.query(
    "UPDATE memberships SET administration = 'administrator' WHERE user_id = 'dana'",
  );
  const reviewer = createAiReviewer(config);
  assert(reviewer);
  const service = createReviewService({ database: runtime, reviewer });
  const request = { ...address, runId: randomUUID() };
  await service.startAiReviewRun(actor, request);
  const fetch = vi.fn(async () => completion("{}"));
  vi.stubGlobal("fetch", fetch);
  let revoked = false;

  const revokeAfterReservation: DatabaseRunner = async (operation) => {
    const result = await runtime(operation);
    if (!revoked) {
      revoked = Boolean((await database.client.query("SELECT 1 FROM ai_provider_spend")).rowCount);
      if (revoked) {
        await setWorkspaceAiConsent(runtime, actor, workspaceSlug, false);
      }
    }
    return result;
  };

  await executeAiReviewRun(
    runtime,
    { organizationId: "alder", runId: request.runId },
    {
      reviewer,
      prepareAttempt: (tx, identity) =>
        prepareAiAttempt(revokeAfterReservation, tx, identity, config.provider),
    },
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "cancelled" },
  });
  const { rows } = await database.client.query(
    "SELECT outcome, amount_micros FROM ai_provider_attempts JOIN ai_provider_spend USING (attempt_id)",
  );
  expect(rows).toEqual([{ outcome: "not_sent", amount_micros: "0" }]);
});

it("settles the provider response even when the dispatch transaction rolls back", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup({ withCriteria: false });
  const reviewer = createAiReviewer(config);
  assert(reviewer);
  const runId = randomUUID();
  await createReviewService({ database: runtime, reviewer }).startAiReviewRun(actor, {
    ...address,
    runId,
  });
  const fetch = vi.fn(async () => completion("{}"));
  vi.stubGlobal("fetch", fetch);
  setErrorReporter(() => {});

  const failingDispatch = failDispatch(runtime, () => fetch.mock.calls.length);
  const work = { organizationId: "alder", runId };

  await expect(
    executeAiReviewRun(failingDispatch, work, {
      reviewer,
      prepareAttempt: (tx, identity) => prepareAiAttempt(runtime, tx, identity, config.provider),
    }),
  ).rejects.toThrow("Handoff commit failed");
  expect(fetch).toHaveBeenCalledOnce();
  // The workflow fences a failed handoff in its settlement activity.
  await settleInterruptedAiReviewRun(runtime, work);
  expect(
    await createReviewService({ database: runtime, reviewer }).getAiReviewRun(actor, {
      ...address,
      runId,
    }),
  ).toMatchObject({ run: { state: "unconfirmed" } });
  expect(
    (
      await database.client.query(
        `SELECT run_id, outcome, input_tokens, output_tokens, amount_micros
         FROM ai_provider_attempts LEFT JOIN ai_provider_spend USING (attempt_id)`,
      )
    ).rows,
  ).toEqual([
    {
      run_id: runId,
      outcome: "invalid_output",
      input_tokens: 3200,
      output_tokens: 800,
      amount_micros: "2560",
    },
  ]);
});

it("clears the assistant claim when the handoff rolls back after sending", async ({
  aiReviewSetup,
  database,
}) => {
  const { runtime } = await aiReviewSetup();
  const fetch = vi.fn(async () => completion("An answer from the failed handoff."));
  vi.stubGlobal("fetch", fetch);
  const { turns, store, chat } = await assistant(
    failDispatch(runtime, () => fetch.mock.calls.length),
  );
  const address = [actor, workspaceSlug, chat.id] as const;
  await turns.start(...address, { message: "Say hello." });

  await turns.advance(...address);

  expect(fetch).toHaveBeenCalledOnce();
  const row = await store.read(...address);
  expect(row?.status).toBe("failed");
  expect(row?.state.modelAttempt).toBeUndefined();
  expect(row?.state.messages).toEqual([{ role: "user", text: "Say hello." }]);
  expect(await turns.advance(...address)).toBe("finished");
  const { rows } = await database.client.query(
    `SELECT p.outcome, s.amount_micros FROM ai_provider_attempts p
     JOIN ai_provider_spend s USING (attempt_id) WHERE p.conversation_id = $1`,
    [chat.id],
  );
  expect(rows).toEqual([{ outcome: "succeeded", amount_micros: "2560" }]);
});

it("records a distinct attempt for an assistant step reclaimed after lease expiry", async ({
  aiReviewSetup,
  database,
}) => {
  const { runtime } = await aiReviewSetup();
  const { turns, chat } = await assistant(runtime);
  const address = [actor, workspaceSlug, chat.id] as const;
  await turns.start(...address, { message: "private question" });
  const held = deferred<Response>();
  const entered = deferred<void>();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => {
      entered.resolve();
      return held.promise;
    })
    .mockResolvedValueOnce(completion("new answer"));
  vi.stubGlobal("fetch", fetch);
  const first = turns.advance(...address);
  try {
    await Promise.race([entered.promise, first]);
    expect(fetch).toHaveBeenCalledOnce();
    await database.client.query(
      "UPDATE assistant_conversations SET model_attempt_until=0 WHERE id=$1",
      [chat.id],
    );
    await turns.advance(...address);
    const attempts = (
      await database.client.query<{
        attempt_id: string;
        turn_number: number;
        outcome: string | null;
        input_tokens: number | null;
      }>(
        "SELECT attempt_id, turn_number, outcome, input_tokens FROM ai_provider_attempts ORDER BY started_at",
      )
    ).rows;
    expect(
      attempts.map(({ turn_number, outcome, input_tokens }) => [
        turn_number,
        outcome,
        input_tokens,
      ]),
    ).toEqual([
      [1, null, null],
      [1, "succeeded", 3200],
    ]);
    expect(new Set(attempts.map((row) => row.attempt_id)).size).toBe(2);
  } finally {
    held.resolve(
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: "superseded answer" } }],
      }),
    );
    await first;
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await turns.open(...address))?.messages.at(-1)).toMatchObject({ text: "new answer" });
});
