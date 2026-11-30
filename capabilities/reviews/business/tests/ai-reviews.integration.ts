import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { Client } from "pg";
import { assert, expect, vi } from "vite-plus/test";

import { createFundingApplication, editFundingApplication } from "@merit/applications/server";
import { noApplicationWork } from "@merit/applications/testing";
import { recordedEvents } from "@merit/audit/testing";
import type { DatabaseRunner } from "@merit/db";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { aiReviewLimits, type AiReviewerRequest } from "@merit/reviews/domain";
import { readApplicationAiReviews } from "@merit/reviews/server";
import { applicationReviewWork } from "@merit/reviews/server/integrations";

import {
  aiReviewTest as it,
  questionId,
  reviewCriteria,
  manyCriteria,
  stub,
  validReply,
} from "./ai-review-test";

it("saves a verified run with its basis, provenance, audit event and analytics outcome", async ({
  db,
  aiReviewSetup,
  database,
}) => {
  const criteria = reviewCriteria();
  const { address, run, rows, edit } = await aiReviewSetup({ roundCriteria: criteria });
  // Private notes exist, and none of them may reach the provider.
  expect(await edit({ action: "details", summary: "PRIVATE-MANAGER-NOTE" })).toMatchObject({
    status: "ok",
  });
  const { reviewer, calls } = stub();
  const onSaved = vi.fn();

  const result = await run(reviewer, { onSaved });
  assert(result.status === "ok");

  expect(calls).toHaveLength(1);
  expect(calls[0]?.input).toEqual({
    application: {
      title: "Workshop Saturdays",
      applicant: "Repair Collective",
      requested: "18000.00 EUR",
      projectPeriod: null,
      submittedOn: null,
      answers: [{ questionId, question: "Plan", response: "Repair workshops with a free venue." }],
    },
    criteria,
  });
  expect(JSON.stringify(calls)).not.toContain("PRIVATE-MANAGER-NOTE");

  expect(result.review).toMatchObject({
    applicationVersion: 1,
    provider: "Test provider",
    model: "test-model",
    runBy: { userId: "dana", name: "Dana Reed" },
    provenance: { interface: "web" },
    position: "Fund",
    amount: { minorUnits: "1800000", currency: "EUR" },
    freshness: "current",
    questions: ["How many people will attend?"],
    criteria: [
      { criterionId: criteria[0]?.id, title: "Community benefit" },
      { criterionId: criteria[1]?.id, title: "Feasibility" },
    ],
  });
  expect(result.review.criteria[0]?.claims).toEqual([
    {
      text: "The workshops use a free venue.",
      citations: [
        { source: questionId, quote: "Repair workshops with a free venue", label: "Plan" },
      ],
    },
  ]);
  expect(await rows()).toBe(1);
  expect(await recordedEvents(database.client, "action = 'ai_review.recorded'")).toEqual([
    `ai_review.recorded ai_review/${result.review.id}@-`,
  ]);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith({
    workspaceId: "alder",
    workspaceKind: "standard",
    surface: "web",
    applicationId: address.publicId,
    prior: "none",
  });

  const mcp = { userId: "dana", provenance: { interface: "mcp", clientId: "client-1" } } as const;
  const second = await run(stub().reviewer, { as: mcp, onSaved });
  assert(second.status === "ok");
  expect(second.review.provenance).toEqual({ interface: "mcp", clientId: "client-1" });
  expect(onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ surface: "mcp" }));

  const read = await readApplicationAiReviews(db, actor, address);
  assert(read.status === "ok");
  expect(read.reviews.map(({ id }) => id)).toEqual([second.review.id, result.review.id]);
});

/** A reply that covers the whole application and quotes only its title. */
const wholeApplicationReply = (request: AiReviewerRequest) => ({
  ...validReply(request),
  criteria: [
    {
      criterionId: null,
      claims: [
        {
          text: "The project is named.",
          citations: [{ source: "title", quote: "Workshop Saturdays" }],
        },
      ],
      gaps: ["No criteria."],
      strengths: [],
      weaknesses: [],
      concerns: [],
    },
  ],
});

it("reviews a round with no criteria as a whole application", async ({ aiReviewSetup }) => {
  const { run } = await aiReviewSetup({ withCriteria: false });
  const { reviewer, calls } = stub(wholeApplicationReply);

  const result = await run(reviewer);

  assert(result.status === "ok");
  expect(calls[0]?.input.criteria).toEqual([]);
  expect(result.review.criteria).toMatchObject([{ criterionId: null, title: "Whole application" }]);
});

it("reviews an application with no submitted answers and reports the gaps", async ({
  aiReviewSetup,
}) => {
  const { run, rows } = await aiReviewSetup({ answers: [] });
  const { reviewer, calls } = stub((request) => ({
    ...validReply(request),
    criteria: request.input.criteria.map(({ id }) => ({
      criterionId: id,
      claims: [
        { text: "The project is named.", citations: [{ source: "title", quote: "Workshop" }] },
      ],
      gaps: ["The application has no answers."],
      strengths: [],
      weaknesses: [],
      concerns: [],
    })),
  }));

  const result = await run(reviewer);

  assert(result.status === "ok");
  // The provider is sent the application with no answers, and the review saves.
  expect(calls[0]?.input.application.answers).toEqual([]);
  expect(calls[0]?.input.criteria).toHaveLength(2);
  expect(result.review.criteria[0]?.gaps).toEqual(["The application has no answers."]);
  expect(await rows()).toBe(1);
});

it.for([
  ["consent_required", "DELETE FROM assistant_consents"],
  ["provider_unconfigured", null],
  [
    "withdrawn",
    null, // The application is withdrawn through the intake command below.
  ],
  [
    "demo",
    "UPDATE organizations SET kind = 'demo', demo_expires_at = now() + interval '1 day', demo_seed_version = 1",
  ],
] as const)(
  "refuses a run that is %s without calling the provider or saving",
  async ([availability, statement], { aiReviewSetup, database }) => {
    const { run, rows, edit } = await aiReviewSetup();
    if (statement) {
      await database.client.query(statement);
    }
    if (availability === "withdrawn") {
      expect(
        await edit({
          action: "withdraw",
          withdrawnOn: new Date().toISOString().slice(0, 10),
          reason: "Withdrawn",
        }),
      ).toMatchObject({ status: "ok" });
    }
    const { reviewer } = stub();
    const result = await run(availability === "provider_unconfigured" ? undefined : reviewer);
    expect(result).toEqual({ status: "not_available", availability });
    expect(reviewer.review).not.toHaveBeenCalled();
    expect(await rows()).toBe(0);
  },
);

it.for([
  ["a provider error", () => Promise.reject(new Error("provider down"))],
  ["malformed output", () => ({ criteria: "nope" })],
  [
    "an unverifiable citation",
    (request: AiReviewerRequest) => {
      const reply = validReply(request);
      return {
        ...reply,
        criteria: reply.criteria.map((section) => ({
          ...section,
          claims: [
            { text: "Invented", citations: [{ source: questionId, quote: "A grand hall" }] },
          ],
        })),
      };
    },
  ],
  [
    "criteria that do not match the round",
    (request: AiReviewerRequest) => ({
      ...validReply(request),
      criteria: validReply(request).criteria.slice(0, 1),
    }),
  ],
  [
    "a position that contradicts its amount",
    (request: AiReviewerRequest) => ({
      ...validReply(request),
      position: "Decline",
    }),
  ],
] as const)("saves nothing after %s", async ([, reply], { aiReviewSetup, database }) => {
  const { run, rows } = await aiReviewSetup();
  const onSaved = vi.fn();
  expect(await run(stub(reply).reviewer, { onSaved })).toEqual({ status: "failed" });
  expect(await rows()).toBe(0);
  expect(await recordedEvents(database.client, "action = 'ai_review.recorded'")).toEqual([]);
  expect(onSaved).not.toHaveBeenCalled();
});

it("works outside any transaction, saves simultaneous runs, and keeps the basis it read", async ({
  db,
  aiReviewSetup,
  database,
}) => {
  const { run, rows, edit, applicationState, address } = await aiReviewSetup();
  let arrived = 0;

  let release: () => void = () => {};

  const bothArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  const idle: number[] = [];
  const probe: { failure?: unknown } = {};

  const observe = async () => {
    const open = await database.client.query<{ count: string }>(
      `SELECT count(*) FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`,
    );
    idle.push(Number(open.rows[0]?.count));
    await database.client.query(
      "SELECT id FROM application_cases WHERE id = $1 FOR UPDATE NOWAIT",
      [address.publicId],
    );
  };

  const changed = async () => {
    // Both runs wait inside the provider call together: neither holds a lock or transaction.
    arrived += 1;
    if (arrived === 2) {
      try {
        await observe();
      } catch (error) {
        // Reported after the runs end; a failed probe must not leave the other run waiting.
        probe.failure = error;
      } finally {
        release();
      }
    }
    await bothArrived;
  };

  const results = await Promise.all([
    run(stub(async (request) => (await changed(), validReply(request))).reviewer),
    run(stub(async (request) => (await changed(), validReply(request))).reviewer),
  ]);
  expect(probe.failure).toBeUndefined();
  expect(results.map(({ status }) => status)).toEqual(["ok", "ok"]);
  expect(idle).toEqual([0]);
  expect(await rows()).toBe(2);

  // An application revised during a run is saved against the version the run read.
  assert((await edit({ action: "mark_ready" })).status === "ok");
  const revised = await run(
    stub(async (request) => {
      assert((await edit({ action: "start_revision", kind: "correction" })).status === "ok");
      assert(
        (
          await edit({
            action: "save_revision",
            draft: {
              kind: "correction",
              reason: "Fix the title",
              content: { title: "Workshop Sundays" },
            },
          })
        ).status === "ok",
      );
      assert((await edit({ action: "publish_revision" })).status === "ok");
      return validReply(request);
    }).reviewer,
  );
  assert(revised.status === "ok");
  expect(revised.review).toMatchObject({ applicationVersion: 1, freshness: "outdated" });
  expect((await applicationState()).version).toBe(2);
  const read = await readApplicationAiReviews(db, actor, address);
  assert(read.status === "ok");
  expect(read.reviews[0]).toMatchObject({ id: revised.review.id, freshness: "outdated" });
});

it("judges a new run by the freshness of the latest earlier run, however many came before", async ({
  aiReviewSetup,
}) => {
  const { run, edit } = await aiReviewSetup();
  const onSaved = vi.fn();

  const prior = () => onSaved.mock.calls.map(([saved]) => (saved as { prior: string }).prior);

  for (let count = 0; count < 3; count++) {
    assert((await run(stub().reviewer, { onSaved })).status === "ok");
  }
  expect(prior()).toEqual(["none", "current", "current"]);

  assert((await edit({ action: "mark_ready" })).status === "ok");
  assert((await edit({ action: "start_revision", kind: "correction" })).status === "ok");
  assert(
    (
      await edit({
        action: "save_revision",
        draft: {
          kind: "correction",
          reason: "Fix the title",
          content: { title: "Workshop Sundays" },
        },
      })
    ).status === "ok",
  );
  assert((await edit({ action: "publish_revision" })).status === "ok");

  // The earlier runs read version 1; the application is now at version 2.
  assert((await run(stub().reviewer, { onSaved })).status === "ok");
  // The newest earlier run read version 2, whatever the older ones read.
  assert((await run(stub().reviewer, { onSaved })).status === "ok");
  expect(prior()).toEqual(["none", "current", "current", "outdated", "current"]);
});

it("holds no database connection while the provider works", async ({ aiReviewSetup }) => {
  const { runtime, run, rows } = await aiReviewSetup();
  let checkedOut = 0;
  const checkouts: number[] = [];

  const counting: DatabaseRunner = async (operation) => {
    checkedOut += 1;
    try {
      return await runtime(operation);
    } finally {
      checkedOut -= 1;
    }
  };

  const { reviewer } = stub(async (request) => {
    checkouts.push(checkedOut);
    return validReply(request);
  });

  expect((await run(reviewer, { runner: counting })).status).toBe("ok");
  // The reviewer was asked once, with no checkout held, and both transactions ran around it.
  expect(checkouts).toEqual([0]);
  expect(checkedOut).toBe(0);
  expect(await rows()).toBe(1);
});

it.for([
  ["consent is turned off", "consent_required"],
  ["the application is withdrawn", "withdrawn"],
  ["the manager loses the program manager role", "not_found"],
] as const)(
  "saves nothing when %s during the run",
  async ([change, outcome], { aiReviewSetup, database }) => {
    const { run, rows, edit } = await aiReviewSetup();
    const onSaved = vi.fn();

    const during = async () => {
      if (outcome === "consent_required") {
        await database.client.query("DELETE FROM assistant_consents");
      } else if (outcome === "withdrawn") {
        const withdrawn = await edit({
          action: "withdraw",
          withdrawnOn: new Date().toISOString().slice(0, 10),
          reason: "Withdrawn during the run",
        });
        assert(withdrawn.status === "ok");
      } else {
        await database.client.query(
          "UPDATE memberships SET role = 'reviewer' WHERE user_id = 'dana'",
        );
      }
    };

    const result = await run(
      stub(async (request) => {
        await during();
        return validReply(request);
      }).reviewer,
      { onSaved },
    );
    expect(result).toEqual(
      outcome === "not_found"
        ? { status: "not_found" }
        : { status: "not_available", availability: outcome },
    );
    expect(change).toBeTruthy();
    expect(await rows()).toBe(0);
    expect(onSaved).not.toHaveBeenCalled();
  },
);

it("returns the review a run already saved when its identity repeats, without the provider, consent or a second record", async ({
  aiReviewSetup,
  database,
}) => {
  const { run, rows } = await aiReviewSetup();
  const runId = randomUUID();
  const first = stub();
  const onSaved = vi.fn();
  const saved = await run(first.reviewer, { runId, onSaved });
  assert(saved.status === "ok");

  // A worker that died after saving, or a lost response, retries the same run.
  await database.client.query("DELETE FROM assistant_consents");
  const retry = stub();
  expect(await run(retry.reviewer, { runId, onSaved })).toEqual(saved);
  expect(retry.calls).toEqual([]);
  expect(await rows()).toBe(1);
  expect(onSaved).toHaveBeenCalledOnce();

  // A new identity is a new run, so it still needs consent.
  expect(await run(retry.reviewer)).toEqual({
    status: "not_available",
    availability: "consent_required",
  });
});

it("refuses a run identity that belongs to another application", async ({ db, aiReviewSetup }) => {
  const { round, run, rows } = await aiReviewSetup();
  const other = await createFundingApplication(db, actor, {
    workspaceSlug,
    publicId: round.publicId,
    requestId: randomUUID(),
    title: "Another project",
    applicant: "Another Collective",
    requested: "1000",
    answers: [],
  });
  assert(other.status === "ok");
  const runId = randomUUID();
  assert((await run(stub().reviewer, { runId })).status === "ok");

  const intruder = stub();
  expect(await run(intruder.reviewer, { runId, publicId: other.publicId })).toEqual({
    status: "not_found",
  });
  expect(intruder.calls).toEqual([]);
  expect(await rows()).toBe(1);
});

it("makes one provider call when two runs share an identity, and the other is told it is in progress", async ({
  aiReviewSetup,
  database,
}) => {
  const { run, rows } = await aiReviewSetup();
  const runId = randomUUID();

  let release = () => {};

  const entered = new Promise<void>((resolve) => {
    release = resolve;
  });

  let proceed = () => {};

  const gate = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const { reviewer, calls } = stub(async (request) => {
    release();
    await gate;
    return validReply(request);
  });
  const onSaved = vi.fn();
  const first = run(reviewer, { runId, onSaved });
  await entered;
  const second = await run(stub().reviewer, { runId, onSaved });
  expect(second).toEqual({ status: "in_progress" });
  expect(calls).toHaveLength(1);
  proceed();
  const saved = await first;
  assert(saved.status === "ok");
  expect(await rows()).toBe(1);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(await recordedEvents(database.client, "action = 'ai_review.recorded'")).toHaveLength(1);
  const again = stub();
  expect(await run(again.reviewer, { runId })).toEqual(saved);
  expect(again.calls).toEqual([]);
  const leases = await database.client.query<{ count: string }>(
    "select count(*) from ai_review_run_leases",
  );
  expect(leases.rows[0]?.count).toBe("0");
});

const fillAdmissions = (
  database: { client: { query: (text: string, values?: unknown[]) => Promise<unknown> } },
  count: number,
  age: string,
  finished: boolean,
) =>
  database.client.query(
    `insert into provider_admissions (organization_id, user_id, kind, started_at, finished_at)
     select 'alder', 'dana', 'assistant_step', statement_timestamp() - $2::interval,
       case when $3 then statement_timestamp() - $2::interval else null end
     from generate_series(1, $1)`,
    [count, age, finished],
  );

it.for([
  ["hourly", providerAdmissionLimits.hourly - 1, "0 seconds", true],
  ["in_flight", providerAdmissionLimits.inFlight - 1, "0 seconds", false],
] as const)(
  "reports a live run as in progress when its own admission fills the %s cap",
  async ([_cap, count, age, finished], { aiReviewSetup, database }) => {
    const { run } = await aiReviewSetup();
    await fillAdmissions(database, count, age, finished);
    const runId = randomUUID();

    let release = () => {};

    const entered = new Promise<void>((resolve) => {
      release = resolve;
    });

    let proceed = () => {};

    const gate = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    const first = stub(async (request) => {
      release();
      await gate;
      return validReply(request);
    });
    const running = run(first.reviewer, { runId });
    await entered;
    const second = stub();
    expect(await run(second.reviewer, { runId })).toEqual({ status: "in_progress" });
    expect(second.calls).toEqual([]);
    expect(first.calls).toHaveLength(1);
    proceed();
    expect((await running).status).toBe("ok");
  },
);

it.for([
  ["saves", (request: AiReviewerRequest) => validReply(request)],
  ["fails", () => Promise.reject(new Error("The provider timed out."))],
] as const)(
  "leaves a takeover lease in place when the first caller %s after the lease expired",
  async ([outcome, answer], { aiReviewSetup, database }) => {
    const { run } = await aiReviewSetup();
    const runId = randomUUID();

    let releaseFirst = () => {};

    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    let finishFirst = () => {};

    const holdFirst = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const first = run(
      stub(async (request) => {
        releaseFirst();
        await holdFirst;
        return answer(request);
      }).reviewer,
      { runId },
    );
    await firstEntered;
    const original = await database.client.query<{ admission_id: string }>(
      "select admission_id from ai_review_run_leases where run_id = $1",
      [runId],
    );
    const originalAdmission = original.rows[0]?.admission_id;
    assert(originalAdmission);
    await database.client.query(
      "update ai_review_run_leases set claimed_at = statement_timestamp() - interval '151 seconds' where run_id = $1",
      [runId],
    );

    let releaseSecond = () => {};

    const secondEntered = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });

    let finishSecond = () => {};

    const holdSecond = new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    const second = stub(async (request) => {
      releaseSecond();
      await holdSecond;
      return validReply(request);
    });
    const takeover = run(second.reviewer, { runId });
    await secondEntered;
    expect(second.calls).toHaveLength(1);

    finishFirst();
    const firstResult = await first;
    expect(firstResult.status).toBe(outcome === "saves" ? "ok" : "failed");
    const lease = await database.client.query<{ admission_id: string; finished_at: Date | null }>(
      `select l.admission_id, a.finished_at
       from ai_review_run_leases l
       join provider_admissions a on a.id = l.admission_id
       where l.run_id = $1`,
      [runId],
    );
    expect(lease.rows).toHaveLength(1);
    const takeoverAdmission = lease.rows[0]?.admission_id;
    expect(takeoverAdmission).toBeDefined();
    expect(takeoverAdmission).not.toBe(originalAdmission);
    expect(lease.rows[0]?.finished_at).toBeNull();
    const finished = await database.client.query<{ finished_at: Date | null }>(
      "select finished_at from provider_admissions where id = $1",
      [originalAdmission],
    );
    expect(finished.rows[0]?.finished_at).not.toBeNull();
    const extras = await database.client.query<{ count: string }>(
      "select count(*) from provider_admissions where id <> $1 and id <> $2",
      [originalAdmission, takeoverAdmission],
    );
    expect(extras.rows[0]?.count).toBe("0");

    finishSecond();
    await takeover;
  },
);

it("takes over a day-old lease instead of refusing it", async ({ aiReviewSetup, database }) => {
  const { run } = await aiReviewSetup();
  const runId = randomUUID();

  let release = () => {};

  const entered = new Promise<void>((resolve) => {
    release = resolve;
  });

  let proceed = () => {};

  const gate = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const running = run(
    stub(async (request) => {
      release();
      await gate;
      return validReply(request);
    }).reviewer,
    { runId },
  );
  await entered;
  await database.client.query(
    `update provider_admissions set started_at = statement_timestamp() - interval '25 hours'
     where id = (select admission_id from ai_review_run_leases where run_id = $1)`,
    [runId],
  );
  await database.client.query(
    "update ai_review_run_leases set claimed_at = statement_timestamp() - interval '25 hours' where run_id = $1",
    [runId],
  );

  let releaseSecond = () => {};

  const secondEntered = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });

  let finishSecond = () => {};

  const holdSecond = new Promise<void>((resolve) => {
    finishSecond = resolve;
  });
  const second = stub(async (request) => {
    releaseSecond();
    await holdSecond;
    return validReply(request);
  });
  const takeover = run(second.reviewer, { runId });
  await secondEntered;
  expect(second.calls).toHaveLength(1);
  const lease = await database.client.query<{ finished_at: Date | null }>(
    `select a.finished_at
     from ai_review_run_leases l
     join provider_admissions a on a.id = l.admission_id
     where l.run_id = $1`,
    [runId],
  );
  expect(lease.rows).toHaveLength(1);
  expect(lease.rows[0]?.finished_at).toBeNull();

  finishSecond();
  expect((await takeover).status).toBe("ok");
  proceed();
  await running;
});

it.for([
  ["hourly", providerAdmissionLimits.hourly, "0 seconds", true],
  ["daily", providerAdmissionLimits.daily, "2 hours", true],
  ["in_flight", providerAdmissionLimits.inFlight, "0 seconds", false],
] as const)(
  "sends nothing when the workspace is at its %s provider cap",
  async ([_cap, count, age, finished], { aiReviewSetup, database }) => {
    const { run, rows } = await aiReviewSetup();
    await fillAdmissions(database, count, age, finished);
    const { reviewer } = stub();
    expect(await run(reviewer)).toEqual({ status: "not_available", availability: "rate_limited" });
    expect(reviewer.review).not.toHaveBeenCalled();
    expect(await rows()).toBe(0);
    const leases = await database.client.query<{ count: string }>(
      "select count(*) from ai_review_run_leases",
    );
    expect(leases.rows[0]?.count).toBe("0");
  },
);

it("sends nothing when the application is too long to review in one pass", async ({
  aiReviewSetup,
  database,
}) => {
  const answers = Array.from({ length: 15 }, (_, index) => ({
    questionId: randomUUID(),
    question: `Question ${index + 1}`,
    response: "x".repeat(30_000),
  }));
  const { run, rows } = await aiReviewSetup({ answers });
  const { reviewer } = stub();
  expect(await run(reviewer)).toEqual({ status: "not_available", availability: "too_large" });
  expect(reviewer.review).not.toHaveBeenCalled();
  expect(await rows()).toBe(0);
  const admissions = await database.client.query<{ count: string }>(
    "select count(*) from provider_admissions",
  );
  expect(admissions.rows[0]?.count).toBe("0");
});

it("calls the provider again when a failed run is retried with the same identity", async ({
  aiReviewSetup,
}) => {
  const { run } = await aiReviewSetup();
  const runId = randomUUID();
  const failed = stub(() => Promise.reject(new Error("provider down")));
  expect(await run(failed.reviewer, { runId })).toEqual({ status: "failed" });
  const retry = stub();
  expect((await run(retry.reviewer, { runId })).status).toBe("ok");
  expect(retry.calls).toHaveLength(1);
});

it("keeps AI reviews away from reviewer members in every read and run", async ({
  db,
  aiReviewSetup,
}) => {
  const { address, run, runtime } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");
  const rita = { userId: "rita" };
  const { reviewer, calls } = stub();

  expect(await run(reviewer, { as: rita })).toEqual({ status: "not_found" });
  expect(calls).toHaveLength(0);
  expect(await readApplicationAiReviews(db, rita, address)).toEqual({ status: "not_found" });

  // Even a runtime connection scoped to her own workspace membership reads no AI review rows,
  // from the review or from any table that holds its content.
  const tables = [
    "ai_reviews",
    "ai_review_sections",
    "ai_review_items",
    "ai_review_citations",
    "ai_review_questions",
  ];

  const countRows = (userId: string) =>
    runtime((rdb) =>
      import("@merit/organizations/transactions").then(({ readWorkspace }) =>
        readWorkspace(rdb, userId, workspaceSlug, async (tx) => {
          const totals: Record<string, number> = {};
          for (const table of tables) {
            const { rows } = await tx.execute<{ total: string }>(
              sql`SELECT count(*)::text AS total FROM ${sql.identifier(table)}`,
            );
            totals[table] = Number(rows[0]?.total);
          }
          return totals;
        }),
      ),
    );

  expect(await countRows("rita")).toEqual(Object.fromEntries(tables.map((table) => [table, 0])));
  // The same connection as a manager does read them, so the zeros above are the policy's doing.
  const manager = await countRows("dana");
  expect(Object.keys(manager)).toEqual(tables);
  expect(Object.values(manager).every((total) => total > 0)).toBe(true);
});

it("keeps a saved run immutable, removing it only with its application", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, run, runtime } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");

  const attempt = (statement: string) => database.client.query(statement);

  for (const statement of [
    "UPDATE ai_reviews SET model = 'other'",
    "DELETE FROM ai_reviews",
    "UPDATE ai_review_sections SET criterion_title = 'Other'",
    "DELETE FROM ai_review_items",
    "DELETE FROM ai_review_citations",
    "UPDATE ai_review_questions SET text = 'Other'",
    "INSERT INTO ai_review_questions (organization_id, ai_review_id, ordinal, text) SELECT organization_id, id, 9, 'Late' FROM ai_reviews",
  ]) {
    await expect(attempt(statement)).rejects.toMatchObject({ code: "23514" });
  }
  // The runtime role holds no privilege to change a run.
  for (const statement of ["UPDATE ai_reviews SET model = 'other'", "DELETE FROM ai_reviews"]) {
    await expect(
      runtime((rdb) =>
        import("@merit/organizations/transactions").then(({ writeWorkspace }) =>
          writeWorkspace(rdb, "dana", workspaceSlug, (tx) => tx.execute(sql.raw(statement))),
        ),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  }

  await database.client.query("DELETE FROM application_cases WHERE id = $1", [address.publicId]);
  for (const table of [
    "ai_reviews",
    "ai_review_sections",
    "ai_review_items",
    "ai_review_citations",
    "ai_review_questions",
  ]) {
    expect((await database.client.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
  }
});

/** Copies the saved run under a new identity, returning the new run's id. */
const copyRun = `INSERT INTO ai_reviews (run_id, organization_id, case_id, application_version, round_id, criteria_version, provider, model,
     run_by_user_id, run_by_name, provenance_interface, position, amount_minor_units, amount_currency, reasoning)
   SELECT gen_random_uuid(), organization_id, case_id, application_version, round_id, criteria_version, provider, model,
     run_by_user_id, run_by_name, provenance_interface, position, amount_minor_units, amount_currency, reasoning
   FROM ai_reviews LIMIT 1 RETURNING id`;

const lateQuestion = (id: string) =>
  `INSERT INTO ai_review_questions (organization_id, ai_review_id, ordinal, text) VALUES ('alder', '${id}', 9, 'Late')`;

it("lets only the transaction that inserted a run write its children", async ({
  aiReviewSetup,
  database,
}) => {
  const { run } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");
  const other = new Client({ connectionString: database.connectionString });
  await other.connect();

  try {
    // A writer that began before the run committed holds an older transaction than the run's, and
    // still must not add to it.
    await other.query("BEGIN");
    await other.query("SELECT pg_current_xact_id()");
    const { rows } = await database.client.query<{ id: string }>(copyRun);
    await expect(other.query(lateQuestion(rows[0]?.id ?? ""))).rejects.toMatchObject({
      code: "23514",
    });
    await other.query("ROLLBACK");

    // So does a writer whose snapshot predates the commit.
    await other.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await other.query("SELECT 1");
    const later = await database.client.query<{ id: string }>(copyRun);
    await expect(other.query(lateQuestion(later.rows[0]?.id ?? ""))).rejects.toMatchObject({
      code: "23514",
    });
    await other.query("ROLLBACK");

    // The transaction that inserts the run writes its children.
    await other.query("BEGIN");
    const own = await other.query<{ id: string }>(copyRun);
    await other.query(lateQuestion(own.rows[0]?.id ?? ""));
    await other.query("COMMIT");
  } finally {
    await other.end();
  }
});

it("keeps every child within its run's workspace", async ({ aiReviewSetup, database }) => {
  const { run } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");

  const insertSection = (workspace: string, reviewId: string) =>
    `INSERT INTO ai_review_sections (organization_id, ai_review_id, ordinal, criterion_title) VALUES ('${workspace}', '${reviewId}', 5, 'Elsewhere')`;

  await database.client.query("BEGIN");
  try {
    const { rows } = await database.client.query<{ id: string }>(copyRun);
    const id = rows[0]?.id ?? "";
    await database.client.query("SAVEPOINT own");
    await expect(database.client.query(insertSection("elsewhere", id))).rejects.toMatchObject({
      code: "23503",
    });
    await database.client.query("ROLLBACK TO own");
    await database.client.query(insertSection("alder", id));
  } finally {
    await database.client.query("ROLLBACK");
  }
});

it("deletes an in-preparation application with its AI reviews, and refuses one with human review activity", async ({
  db,
  aiReviewSetup,
  reviewerScenario,
  database,
}) => {
  const { address, run } = await aiReviewSetup();
  assert((await run(stub().reviewer)).status === "ok");
  const work = { ...noApplicationWork, reviews: applicationReviewWork };

  const remove = async (target: { workspaceSlug: string; publicId: string }) => {
    const { rows } = await database.client.query<{ revision: number }>(
      "SELECT revision FROM application_cases WHERE id = $1",
      [target.publicId],
    );
    return editFundingApplication(
      db,
      actor,
      { ...target, expectedRevision: rows[0]?.revision ?? 0, change: { action: "delete" } },
      work,
    );
  };

  // An application with a request out to a reviewer is in use and stays.
  expect(await remove(reviewerScenario.address)).toEqual({
    status: "invalid",
    error: "application_in_use",
  });

  // An AI review is not human review activity: the application goes and takes its AI reviews along.
  expect(await remove(address)).toMatchObject({ status: "ok" });
  expect(
    (
      await database.client.query("SELECT 1 FROM application_cases WHERE id = $1", [
        address.publicId,
      ])
    ).rowCount,
  ).toBe(0);
  for (const table of [
    "ai_reviews",
    "ai_review_sections",
    "ai_review_items",
    "ai_review_citations",
    "ai_review_questions",
  ]) {
    expect((await database.client.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
  }
});

it.for([
  ["a web client", ["web", "claude"]],
  ["a client-less MCP interface", ["mcp", null]],
  ["a blank MCP client", ["mcp", " "]],
  ["a tab-only MCP client", ["mcp", "\t"]],
  ["a Unicode-whitespace MCP client", ["mcp", "\u00a0\ufeff"]],
] as const)(
  "rejects a run with %s",
  async ([, [provenanceInterface, clientId]], { aiReviewSetup, database }) => {
    const { run } = await aiReviewSetup();
    const saved = await run(stub().reviewer);
    assert(saved.status === "ok");

    await expect(
      database.client.query(
        `INSERT INTO ai_reviews (run_id, organization_id, case_id, application_version, round_id, criteria_version, provider, model,
           run_by_user_id, run_by_name, provenance_interface, provenance_client_id, position, amount_minor_units, amount_currency, reasoning)
         SELECT gen_random_uuid(), organization_id, case_id, application_version, round_id, criteria_version, provider, model,
           run_by_user_id, run_by_name, $1, $2, position, amount_minor_units, amount_currency, reasoning FROM ai_reviews`,
        [provenanceInterface, clientId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "ai_reviews_provenance_check" });
  },
);

it("stores only a position and amount that agree", async ({ aiReviewSetup, database }) => {
  const { run } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");

  const insertReview = (position: string, amount: string) =>
    database.client.query(
      `INSERT INTO ai_reviews (run_id, organization_id, case_id, application_version, round_id, criteria_version, provider, model,
         run_by_user_id, run_by_name, provenance_interface, position, amount_minor_units, amount_currency, reasoning)
       SELECT gen_random_uuid(), organization_id, case_id, application_version, round_id, criteria_version, provider, model,
         run_by_user_id, run_by_name, provenance_interface, $1, $2, 'EUR', 'Reasoning' FROM ai_reviews`,
      [position, amount],
    );

  await expect(insertReview("Fund", "0")).rejects.toMatchObject({ code: "23514" });
  await expect(insertReview("Defer", "5")).rejects.toMatchObject({ code: "23514" });
  await expect(insertReview("Maybe", "5")).rejects.toMatchObject({ code: "23514" });
  await expect(insertReview("Fund", "-5")).rejects.toMatchObject({ code: "23514" });
});

it.for([
  ["the application", { applicationVersion: 2 }],
  // Setting the round's criteria made version 2 the current one.
  ["the criteria", { criteriaVersion: 1 }],
] as const)(
  "sends nothing when %s is not at the version the caller showed",
  async ([_name, expected], { aiReviewSetup }) => {
    const { run, rows } = await aiReviewSetup();
    const { reviewer } = stub();
    const onSaved = vi.fn();

    const result = await run(reviewer, { expected, onSaved });

    expect(result).toEqual({ status: "conflict" });
    expect(reviewer.review).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(await rows()).toBe(0);
  },
);

it("runs when the versions the caller showed are the current ones, and for a caller that names none", async ({
  aiReviewSetup,
}) => {
  const { run, rows } = await aiReviewSetup();

  expect(
    (await run(stub().reviewer, { expected: { applicationVersion: 1, criteriaVersion: 2 } }))
      .status,
  ).toBe("ok");
  expect((await run(stub().reviewer)).status).toBe("ok");

  expect(await rows()).toBe(2);
});

it("refuses a run whose application changed after it was shown, once the application has a newer version", async ({
  aiReviewSetup,
}) => {
  const { run, rows, edit, applicationState } = await aiReviewSetup();
  assert((await edit({ action: "mark_ready" })).status === "ok");
  assert((await edit({ action: "start_revision", kind: "correction" })).status === "ok");
  assert(
    (
      await edit({
        action: "save_revision",
        draft: {
          kind: "correction",
          reason: "Fix the title",
          content: { title: "Workshop Sundays" },
        },
      })
    ).status === "ok",
  );
  assert((await edit({ action: "publish_revision" })).status === "ok");
  expect((await applicationState()).version).toBe(2);
  const { reviewer } = stub();

  expect(await run(reviewer, { expected: { applicationVersion: 1 } })).toEqual({
    status: "conflict",
  });
  expect(reviewer.review).not.toHaveBeenCalled();
  expect(await rows()).toBe(0);
});

it("keeps a live run in progress when the application changes before its poll", async ({
  aiReviewSetup,
}) => {
  const { run, rows, edit, applicationState } = await aiReviewSetup();
  const runId = randomUUID();

  let release = () => {};

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  let entered = () => {};

  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const first = run(
    stub(async (request) => {
      entered();
      await gate;
      return validReply(request);
    }).reviewer,
    { runId, expected: { applicationVersion: 1 } },
  );
  await started;
  assert((await edit({ action: "mark_ready" })).status === "ok");
  assert((await edit({ action: "start_revision", kind: "correction" })).status === "ok");
  assert(
    (
      await edit({
        action: "save_revision",
        draft: {
          kind: "correction",
          reason: "Fix the title",
          content: { title: "Workshop Sundays" },
        },
      })
    ).status === "ok",
  );
  assert((await edit({ action: "publish_revision" })).status === "ok");
  expect((await applicationState()).version).toBe(2);
  const poll = stub();

  expect(await run(poll.reviewer, { runId, expected: { applicationVersion: 1 } })).toEqual({
    status: "in_progress",
  });
  expect(poll.calls).toEqual([]);
  release();

  const saved = await first;
  assert(saved.status === "ok");
  expect(saved.review.applicationVersion).toBe(1);
  expect(await rows()).toBe(1);
});

it("fails a run whose provider fails while another caller is told the same identity is in progress", async ({
  aiReviewSetup,
}) => {
  const { run, rows } = await aiReviewSetup();
  const runId = randomUUID();

  let finish = () => {};

  const release = new Promise<void>((resolve) => {
    finish = resolve;
  });

  let enter = () => {};

  const failingEntered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const failing = run(
    stub(async () => {
      enter();
      await release;
      throw new Error("The provider timed out.");
    }).reviewer,
    { runId },
  );

  await failingEntered;
  const other = stub();
  expect(await run(other.reviewer, { runId })).toEqual({ status: "in_progress" });
  expect(other.calls).toEqual([]);
  finish();

  expect(await failing).toEqual({ status: "failed" });
  expect(await rows()).toBe(0);
});

it("keeps a live run identity from another application, then refuses it once that application saved it", async ({
  db,
  aiReviewSetup,
  database,
}) => {
  const { round, run } = await aiReviewSetup();
  const other = await createFundingApplication(db, actor, {
    workspaceSlug,
    publicId: round.publicId,
    requestId: randomUUID(),
    title: "Another project",
    applicant: "Another Collective",
    requested: "1000",
    answers: [{ questionId, question: "Plan", response: "Repair workshops with a free venue." }],
  });
  assert(other.status === "ok");
  const runId = randomUUID();

  let fail = () => {};

  const gate = new Promise<void>((resolve) => {
    fail = resolve;
  });

  let enter = () => {};

  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  // The first run is authorized for its own application and waits inside its provider call.
  const first = run(
    stub(async () => {
      enter();
      await gate;
      throw new Error("The provider timed out.");
    }).reviewer,
    { runId },
  );
  await entered;
  // The same identity cannot start a second call, for this application or another, while the lease is live.
  const intruder = stub();
  expect(await run(intruder.reviewer, { runId, publicId: other.publicId })).toEqual({
    status: "in_progress",
  });
  expect(intruder.calls).toEqual([]);
  fail();
  expect(await first).toEqual({ status: "failed" });

  // Once the lease is gone, the other application can save that identity, and this one cannot use it.
  assert((await run(stub().reviewer, { runId, publicId: other.publicId })).status === "ok");
  expect(await run(stub().reviewer, { runId })).toEqual({ status: "not_found" });
  const saved = await database.client.query<{ case_id: string }>("SELECT case_id FROM ai_reviews");
  expect(saved.rows).toEqual([{ case_id: other.publicId }]);
});

it("reports a failed run when nothing was saved under its identity", async ({ aiReviewSetup }) => {
  const { run, rows } = await aiReviewSetup();

  const result = await run(
    stub(() => Promise.reject(new Error("The provider timed out."))).reviewer,
  );

  expect(result).toEqual({ status: "failed" });
  expect(await rows()).toBe(0);
});

it("does not look for a saved run under another application's authority when the provider fails", async ({
  aiReviewSetup,
}) => {
  const { run, rows } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");

  // The identity belongs to a saved run of this application; another caller cannot reach it.
  const stranger = await run(
    stub(() => Promise.reject(new Error("The provider timed out."))).reviewer,
    { as: { userId: "rita" }, runId: randomUUID() },
  );

  expect(stranger).toEqual({ status: "not_found" });
  expect(await rows()).toBe(1);
});

it("answers not found when the caller lost access while the provider failed", async ({
  aiReviewSetup,
  database,
}) => {
  const { run, rows } = await aiReviewSetup();
  const runId = randomUUID();

  let fail = () => {};

  const providerFails = new Promise<void>((resolve) => {
    fail = resolve;
  });

  let enter = () => {};

  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const failing = run(
    stub(async () => {
      enter();
      await providerFails;
      throw new Error("The provider timed out.");
    }).reviewer,
    { runId },
  );

  // The manager's role is revoked while the provider call is in flight, before it fails.
  await entered;
  await database.client.query("UPDATE memberships SET role = 'reviewer' WHERE user_id = 'dana'");
  fail();

  expect(await failing).toEqual({ status: "not_found" });
  expect(await rows()).toBe(0);
});

it("answers not found and keeps the saved review when the caller lost access", async ({
  aiReviewSetup,
  database,
}) => {
  const { run, rows } = await aiReviewSetup();
  const runId = randomUUID();
  assert((await run(stub().reviewer, { runId })).status === "ok");

  await database.client.query("UPDATE memberships SET role = 'reviewer' WHERE user_id = 'dana'");
  const retry = stub();
  expect(await run(retry.reviewer, { runId })).toEqual({ status: "not_found" });
  expect(retry.calls).toEqual([]);
  expect(await rows()).toBe(1);
});

it.for([
  [
    "the provider answers after the stop",
    (stop: () => void, request: AiReviewerRequest) => (stop(), validReply(request)),
  ],
  [
    "the provider request is aborted by the stop",
    (stop: () => void) => (stop(), Promise.reject(new Error("The request was aborted."))),
  ],
] as const)(
  "saves nothing and reports a stopped run when %s",
  async ([_name, answer], { aiReviewSetup, database }) => {
    const { run, rows } = await aiReviewSetup();
    const stopped = new AbortController();
    const { reviewer, calls } = stub((request) => answer(() => stopped.abort(), request));
    const onSaved = vi.fn();

    const result = await run({ ...reviewer, signal: stopped.signal }, { onSaved });

    expect(result).toEqual({ status: "stopped" });
    // The request also carries the lease deadline. Stopping the run aborts that signal too.
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(await rows()).toBe(0);
    expect(onSaved).not.toHaveBeenCalled();
    const leases = await database.client.query<{ count: string }>(
      "select count(*) from ai_review_run_leases",
    );
    expect(leases.rows[0]?.count).toBe("0");
  },
);

/**
 * Hold an application the way a grant command does: the workspace and round shared, then the
 * case row, in the order the save takes them. The save then waits for the case alone, and the
 * holder never needs a lock the save holds, so the two cannot deadlock.
 */
const holdApplication = async (
  holder: { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> },
  caseId: string,
) => {
  await holder.query("BEGIN");
  await holder.query(
    "SELECT id FROM organizations WHERE id = (SELECT organization_id FROM application_cases WHERE id = $1) FOR SHARE",
    [caseId],
  );
  await holder.query(
    "SELECT id FROM funding_rounds WHERE id = (SELECT round_id FROM application_cases WHERE id = $1) FOR SHARE",
    [caseId],
  );
  await holder.query("SELECT id FROM application_cases WHERE id = $1 FOR UPDATE", [caseId]);
};

/** The save connects on its own, which a loaded machine can take longer than the default second to do. */
const lockWait = { timeout: 15_000 };

type Holder = { query: <Row>(text: string, values?: unknown[]) => Promise<{ rows: Row[] }> };

/**
 * A writer that holds the application while the provider answers, so the save waits for it.
 * Once released it takes no lock, and release waits for a hold already being set up, so cleanup
 * can never leave the lock held behind it.
 */
const applicationHolder = (holder: Holder, caseId: string) => {
  let released = false;
  let setup: Promise<void> | undefined;
  let pid: number | undefined;
  return {
    hold: async () => {
      if (released) {
        return;
      }
      setup = (async () => {
        await holdApplication(holder, caseId);
        pid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      })();
      await setup;
    },
    pid: () => pid,
    release: async () => {
      released = true;
      await setup?.catch(() => undefined);
      await holder.query("ROLLBACK").catch(() => undefined);
    },
  };
};

/**
 * Wait until the save is blocked behind the holder's transaction. If it never gets there, release
 * the holder and let the run settle before failing, so teardown does not wait on a held lock.
 */
const waitForBlockedSave = async (
  holder: Holder,
  held: ReturnType<typeof applicationHolder>,
  result: Promise<unknown>,
) => {
  try {
    await vi.waitFor(async () => {
      expect(held.pid()).toBeDefined();
      // Inside a transaction the activity view is a snapshot of its first read, so read it afresh.
      await holder.query("SELECT pg_stat_clear_snapshot()");
      const waiting = await holder.query<{ count: string }>(
        "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))",
        [held.pid()],
      );
      expect(Number(waiting.rows[0]?.count)).toBe(1);
    }, lockWait);
  } catch (error) {
    await held.release();
    await result.catch(() => undefined);
    throw error;
  }
};

it("saves nothing and reports a stopped run when Stop arrives while the save waits for the application", async ({
  aiReviewSetup,
  database,
}) => {
  const { run, rows, address } = await aiReviewSetup();
  const stopped = new AbortController();
  const holder = database.client;
  const onSaved = vi.fn();
  const held = applicationHolder(holder, address.publicId);
  const { reviewer } = stub(async (request) => {
    await held.hold();
    return validReply(request);
  });

  const result = run({ ...reviewer, signal: stopped.signal }, { onSaved });
  await waitForBlockedSave(holder, held, result);
  stopped.abort();
  await holder.query("COMMIT");

  expect(await result).toEqual({ status: "stopped" });
  expect(await rows()).toBe(0);
  expect(await recordedEvents(holder, "action = 'ai_review.recorded'")).toEqual([]);
  expect(onSaved).not.toHaveBeenCalled();
});

it("saves a run whose signal never ended", async ({ aiReviewSetup }) => {
  const { run, rows } = await aiReviewSetup();
  const { reviewer } = stub();

  expect((await run({ ...reviewer, signal: new AbortController().signal })).status).toBe("ok");
  expect(await rows()).toBe(1);
});

it("stamps a run when it is inserted after the case lock, so history order is commit order", async ({
  aiReviewSetup,
  database,
}) => {
  const { run, address } = await aiReviewSetup();
  const holder = database.client;
  const held = applicationHolder(holder, address.publicId);
  const result = run(
    stub(async (request) => {
      await held.hold();
      return validReply(request);
    }).reviewer,
  );
  await waitForBlockedSave(holder, held, result);
  const releasedAt = (await holder.query<{ at: string }>("SELECT clock_timestamp()::text AS at"))
    .rows[0]?.at;
  await holder.query("COMMIT");

  assert((await result).status === "ok");

  // The save began before the lock was released, but the review is stamped after it.
  const stamped = await holder.query<{ after: boolean }>(
    "SELECT recorded_at >= $1::timestamptz AS after FROM ai_reviews",
    [releasedAt],
  );
  expect(stamped.rows).toEqual([{ after: true }]);
});

it(
  "saves a review at the whole-review caps, in batches within one transaction, well inside the statement timeout",
  { timeout: 120_000 },
  async ({ aiReviewSetup, database }) => {
    const { run, rows } = await aiReviewSetup({ roundCriteria: manyCriteria(100) });
    const quote = "Repair workshops with a free venue";
    const { itemsPerReview, citationsPerReview, itemsPerList } = aiReviewLimits;
    const sections = 100;
    // 100 sections of 1 claim (6 citations) and 3 gaps: exactly 400 items and 600 citations.
    const claim = {
      text: "Claim",
      citations: Array.from({ length: citationsPerReview / sections }, () => ({
        source: questionId,
        quote,
      })),
    };
    const gaps = Array.from(
      { length: itemsPerReview / sections - 1 },
      (_, index) => `Gap ${index}`,
    );
    const list = Array.from({ length: itemsPerList }, (_, index) => `Question ${index}`);

    const result = await run(
      stub((request) => ({
        ...validReply(request),
        criteria: request.input.criteria.map(({ id }) => ({
          criterionId: id,
          claims: [claim],
          gaps,
          strengths: [],
          weaknesses: [],
          concerns: [],
        })),
        questions: list,
      })).reviewer,
    );

    assert(result.status === "ok");
    // The statement timeout bounds how long the save may take; the exact content must be saved.
    expect(await rows()).toBe(1);
    const counts = await database.client.query<Record<string, string>>(
      `SELECT (SELECT count(*) FROM ai_review_sections) AS sections,
            (SELECT count(*) FROM ai_review_items) AS items,
            (SELECT count(*) FROM ai_review_citations) AS citations,
            (SELECT count(*) FROM ai_review_questions) AS questions`,
    );
    expect(counts.rows[0]).toEqual({
      sections: "100",
      items: String(itemsPerReview),
      citations: String(citationsPerReview),
      questions: "20",
    });
    expect(result.review.criteria).toHaveLength(100);
    expect(result.review.criteria[99]?.claims[0]?.citations).toHaveLength(6);
  },
);
