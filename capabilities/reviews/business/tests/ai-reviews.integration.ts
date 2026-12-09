import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { Client } from "pg";
import { assert, expect, vi } from "vite-plus/test";

import {
  administrationLevels,
  membershipRoles,
  permits,
  type OrganizationSubject,
} from "@merit/access";
import { createFundingApplication, editFundingApplication } from "@merit/applications/server";
import { noApplicationWork } from "@merit/applications/testing";
import { recordedEvents } from "@merit/audit/testing";
import type { Database, DatabaseRunner } from "@merit/db";
import { fromMinorUnits } from "@merit/money";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { ProviderSpendLimitError } from "@merit/organizations/domain/provider-attempt";
import { setWorkspaceAiConsent } from "@merit/organizations/server/ai-consent";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { readWorkspace } from "@merit/organizations/transactions";
import { aiReviewLimits, type AiReviewerRequest } from "@merit/reviews/domain";
import {
  createReviewService,
  executeAiReviewRun,
  reconcileAiReviewRuns,
  settleInterruptedAiReviewRun,
  readApplicationAiReviews,
} from "@merit/reviews/server";
import { applicationReviewWork } from "@merit/reviews/server/integrations";
import { editFundingRound } from "@merit/rounds/server";
import * as telemetry from "@merit/telemetry";

import {
  aiReviewTest as it,
  questionId,
  reviewCriteria,
  manyCriteria,
  stub,
  validReply,
} from "./ai-review-test";

const gate = () => {
  let resolve = () => {};

  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { resolve, promise };
};

/** Report a worker that exits before the checkpoint, and bound a worker stuck reaching it. */
const waitForCheckpoint = async (entered: Promise<void>, running: Promise<unknown>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      entered,
      running.then(() => {
        throw new Error("Worker finished before the expected checkpoint");
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Worker did not reach the checkpoint")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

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
      requested: { minorUnits: "1800000", currency: "EUR" },
      requestedText: "18000.00 EUR",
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
        {
          source: questionId,
          part: "response",
          quote: "Repair workshops with a free venue",
          label: "Plan",
        },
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
          citations: [{ source: "title", part: null, quote: "Workshop Saturdays" }],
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
        {
          text: "The project is named.",
          citations: [{ source: "title", part: null, quote: "Workshop Saturdays" }],
        },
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

it("runs a cited review in an opted-in demo workspace", async ({ aiReviewSetup, database }) => {
  const { run, rows } = await aiReviewSetup();
  await database.client.query(
    "UPDATE organizations SET kind = 'demo', demo_expires_at = now() + interval '1 day', demo_seed_version = 1",
  );
  const { reviewer } = stub();
  expect(await run(reviewer)).toMatchObject({ status: "ok" });
  expect(reviewer.review).toHaveBeenCalledOnce();
  expect(await rows()).toBe(1);
});

it.for([
  ["consent_required", "DELETE FROM assistant_consents"],
  ["provider_unconfigured", null],
  ["round_ended", "UPDATE funding_rounds SET ended_at = now()"],
  [
    "withdrawn",
    null, // The application is withdrawn through the intake command below.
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
            {
              text: "Invented",
              citations: [{ source: questionId, part: "response", quote: "A grand hall" }],
            },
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

it("waits outside any transaction, saves simultaneous runs, and keeps the basis it read", async ({
  db,
  aiReviewSetup,
  database,
}) => {
  const { run, rows, edit, revise, applicationState, address } = await aiReviewSetup();
  let arrived = 0;

  let release: () => void = () => {};

  const bothArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  const probe: { failure?: unknown } = {};

  const observe = async () => {
    const open = await database.client.query<{ count: string }>(
      `SELECT count(*) FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`,
    );
    expect(Number(open.rows[0]?.count)).toBe(0);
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
        await vi.waitFor(observe, { timeout: 5000 });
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
  expect(await rows()).toBe(2);

  // An application revised during a run is saved against the version the run read.
  assert((await edit({ action: "mark_ready" })).status === "ok");
  const revised = await run(
    stub(async (request) => {
      await revise();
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
  const { run, edit, revise } = await aiReviewSetup();
  const onSaved = vi.fn();

  const prior = () => onSaved.mock.calls.map(([saved]) => (saved as { prior: string }).prior);

  for (let count = 0; count < 3; count++) {
    assert((await run(stub().reviewer, { onSaved })).status === "ok");
  }
  expect(prior()).toEqual(["none", "current", "current"]);

  assert((await edit({ action: "mark_ready" })).status === "ok");
  await revise();

  // The earlier runs read version 1; the application is now at version 2.
  assert((await run(stub().reviewer, { onSaved })).status === "ok");
  // The newest earlier run read version 2, whatever the older ones read.
  assert((await run(stub().reviewer, { onSaved })).status === "ok");
  expect(prior()).toEqual(["none", "current", "current", "outdated", "current"]);
});

it("holds the workspace lock at provider handoff and releases the connection before the reply", async ({
  aiReviewSetup,
}) => {
  const { runtime, run, rows } = await aiReviewSetup();
  let connection: Database | undefined;
  let heldAtHandoff = false;
  const probed = gate();
  const finish = gate();

  const observeCheckout: DatabaseRunner = async (operation) => {
    try {
      return await runtime((db) => {
        connection = db;
        return operation(db);
      });
    } finally {
      connection = undefined;
    }
  };

  const { reviewer } = stub(async (request) => {
    // Enqueue the probe on the sender's connection at dispatch. PostgreSQL records the
    // row locker in xmax. A probe outside the transaction cannot see that XID as its own.
    try {
      const lock = await connection
        ?.execute<{ held: boolean }>(
          sql`SELECT xmax = pg_current_xact_id_if_assigned()::xid AS held
              FROM organizations WHERE id = 'alder'`,
        )
        .execute();
      heldAtHandoff = lock?.rows[0]?.held === true;
    } finally {
      probed.resolve();
    }
    await finish.promise;
    return validReply(request);
  });

  const result = run(reviewer, { runner: observeCheckout });
  try {
    await waitForCheckpoint(probed.promise, result);
    expect(heldAtHandoff).toBe(true);
    await vi.waitFor(() => expect(connection).toBeUndefined());
  } finally {
    finish.resolve();
    await result;
  }
  expect((await result).status).toBe("ok");
  expect(await rows()).toBe(1);
});

it.for([
  ["consent is turned off", "consent_required"],
  ["the application is withdrawn", "withdrawn"],
  ["the round ends", "round_ended"],
  ["the manager loses the program manager role", "not_found"],
] as const)(
  "saves nothing when %s during the run",
  async ([change, outcome], { aiReviewSetup, database }) => {
    const { run, rows, edit } = await aiReviewSetup();
    const onSaved = vi.fn();

    const during = async () => {
      if (outcome === "consent_required") {
        await database.client.query("DELETE FROM assistant_consents");
      } else if (outcome === "round_ended") {
        await database.client.query("UPDATE funding_rounds SET ended_at = now()");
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
        : { status: outcome === "consent_required" ? "cancelled" : "failed" },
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

it.for(["expired demo", "disabled user"])(
  "skips a queued AI review belonging to an %s during reconciliation",
  async (reason, { aiReviewSetup, database }) => {
    const { address, runtime } = await aiReviewSetup();
    const { reviewer } = stub();
    const service = createReviewService({ database: runtime, reviewer });
    const runId = randomUUID();
    expect(await service.startAiReviewRun(actor, { ...address, runId })).toMatchObject({
      run: { runId, state: "queued" },
    });

    if (reason === "expired demo") {
      await database.client.query(`
        UPDATE organizations SET kind = 'demo', demo_expires_at = now() - interval '1 hour',
          demo_seed_version = 1 WHERE id = 'alder'
      `);
    } else {
      await database.client.query(
        "INSERT INTO app_users (id, name, active) VALUES ('disabled', 'Disabled', false)",
      );
      await database.client.query(
        "UPDATE ai_review_runs SET user_id = 'disabled' WHERE run_id = $1",
        [runId],
      );
    }
    const start = vi.fn(async () => true);
    await reconcileAiReviewRuns({ database: runtime, start });
    expect(start).not.toHaveBeenCalled();
  },
);

it("claims a repeated submission once, discovers it across clients, and returns one saved review", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime, rows } = await aiReviewSetup();
  const request = { ...address, runId: randomUUID() };
  const work = { organizationId: "alder", runId: request.runId };
  const entered = gate();
  const finish = gate();
  const { reviewer, calls } = stub(async (request) => {
    entered.resolve();
    await finish.promise;
    return validReply(request);
  });
  const service = createReviewService({ database: runtime, reviewer });
  const accepted = { status: "ok", run: { runId: request.runId, state: "queued" } };
  expect(
    await Promise.all([
      service.startAiReviewRun(actor, request),
      service.startAiReviewRun(actor, request),
    ]),
  ).toEqual([accepted, accepted]);
  const start = vi.fn(async () => true);
  expect(await reconcileAiReviewRuns({ database: runtime, start })).toBeUndefined();
  expect(start).toHaveBeenCalledExactlyOnceWith(work);
  const onSaved = vi.fn();
  const active = executeAiReviewRun(runtime, work, { reviewer, onSaved });
  try {
    await waitForCheckpoint(entered.promise, active);
    const running = { runId: request.runId, state: "running" };
    expect(await service.startAiReviewRun(actor, request)).toEqual({ status: "ok", run: running });
    const duplicate = stub();
    await executeAiReviewRun(runtime, work, { reviewer: duplicate.reviewer, onSaved });
    expect(duplicate.calls).toHaveLength(0);
    expect(calls).toHaveLength(1);
  } finally {
    finish.resolve();
    await active;
  }
  const saved = await service.getAiReviewRun(actor, request);
  expect(saved).toMatchObject({
    status: "ok",
    run: { runId: request.runId, state: "saved", review: { applicationVersion: 1 } },
  });
  expect(await service.cancelAiReviewRun(actor, request)).toEqual(saved);
  expect(await service.startAiReviewRun(actor, request)).toEqual(saved);
  expect(await rows()).toBe(1);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(await recordedEvents(database.client, "action = 'ai_review.recorded'")).toHaveLength(1);
});

it("matches grant-work permissions for AI review visibility under row security", async ({
  db,
  aiReviewSetup,
  database,
}) => {
  const { address, run, runtime } = await aiReviewSetup();
  const saved = await run(stub().reviewer);
  assert(saved.status === "ok");
  const rita = { userId: "rita" };
  const { reviewer, calls } = stub();

  expect(await run(reviewer, { as: rita })).toEqual({ status: "not_found" });
  expect(calls).toHaveLength(0);
  expect(await readApplicationAiReviews(db, rita, address)).toEqual({ status: "not_found" });

  const tables = [
    "ai_review_runs",
    "ai_reviews",
    "ai_review_sections",
    "ai_review_items",
    "ai_review_citations",
    "ai_review_questions",
  ];
  const resource = { organizationId: "alder" };

  // The same person can manage Birch. Selecting it must still hide Alder's review.
  await database.client.query(
    "INSERT INTO memberships (organization_id, user_id, email, role) VALUES ('birch', $1, 'dana@example.test', 'program_manager')",
    [actor.userId],
  );

  await runtime(async (rdb) => {
    const verifyVisibility = (subject: OrganizationSubject, slug: string) =>
      readWorkspace(rdb, subject.userId, slug, async (tx) => {
        for (const table of tables) {
          const { rows } = await tx.execute<{ visible: boolean }>(
            sql`SELECT EXISTS (SELECT 1 FROM ${sql.identifier(table)}) AS visible`,
          );
          expect(rows[0]?.visible, JSON.stringify({ table, subject, resource })).toBe(
            permits(subject, "work_on_grants", resource),
          );
        }
      });

    for (const role of membershipRoles) {
      for (const administration of administrationLevels) {
        if (administration === "owner" && role !== "program_manager") {
          continue;
        }
        await database.client.query(
          "UPDATE memberships SET role = $1, administration = $2 WHERE organization_id = $3 AND user_id = $4",
          [role, administration, resource.organizationId, rita.userId],
        );
        await verifyVisibility(
          { ...rita, role, administration, organizationId: resource.organizationId, active: true },
          workspaceSlug,
        );
      }
    }

    await verifyVisibility(
      {
        ...actor,
        role: "program_manager",
        administration: "none",
        organizationId: "birch",
        active: true,
      },
      "birch",
    );
  });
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
    "ai_review_runs",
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
const copyRun = `
  WITH source AS (SELECT * FROM ai_reviews LIMIT 1),
  run AS (
    INSERT INTO ai_review_runs (run_id, organization_id, case_id, application_version, round_id, criteria_version,
      provider, model, user_id, provenance_interface, provenance_client_id, state)
    SELECT gen_random_uuid(), organization_id, case_id, application_version, round_id, criteria_version,
      provider, model, run_by_user_id, provenance_interface, provenance_client_id, 'saved'
    FROM source RETURNING run_id
  )
  INSERT INTO ai_reviews (run_id, organization_id, case_id, application_version, round_id, criteria_version, provider, model,
    run_by_user_id, run_by_name, provenance_interface, provenance_client_id, position, amount_minor_units, amount_currency, reasoning)
  SELECT run.run_id, organization_id, case_id, application_version, round_id, criteria_version, provider, model,
    run_by_user_id, run_by_name, provenance_interface, provenance_client_id, position, amount_minor_units, amount_currency, reasoning
  FROM source CROSS JOIN run RETURNING id`;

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

    // The older snapshot cannot see the parent, so its FK rejects the insert first.
    await other.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await other.query("SELECT 1");
    const later = await database.client.query<{ id: string }>(copyRun);
    await expect(other.query(lateQuestion(later.rows[0]?.id ?? ""))).rejects.toMatchObject({
      code: "23503",
      constraint: "ai_review_questions_review_fk",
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
  const { run, rows, edit, revise, applicationState } = await aiReviewSetup();
  assert((await edit({ action: "mark_ready" })).status === "ok");
  await revise();
  expect((await applicationState()).version).toBe(2);
  const { reviewer } = stub();

  expect(await run(reviewer, { expected: { applicationVersion: 1 } })).toEqual({
    status: "conflict",
  });
  expect(reviewer.review).not.toHaveBeenCalled();
  expect(await rows()).toBe(0);
});

it.for(["queued", "running"] as const)(
  "fences an expired activity while the run is %s and before its provider handoff",
  async (interruptAt, { aiReviewSetup }) => {
    const { address, runtime, rows } = await aiReviewSetup();
    const work = { organizationId: "alder", runId: randomUUID() };
    const request = { ...address, runId: work.runId };
    const { reviewer, calls } = stub();
    const service = createReviewService({ database: runtime, reviewer });
    await service.startAiReviewRun(actor, request);
    let interrupted = false;

    const interrupt: DatabaseRunner = async (operation) => {
      const result = await runtime(operation);
      const observed = await service.getAiReviewRun(actor, request);
      if (!interrupted && observed.status === "ok" && observed.run.state === interruptAt) {
        interrupted = true;
        await settleInterruptedAiReviewRun(runtime, work);
      }
      return result;
    };

    await executeAiReviewRun(interrupt, work, { reviewer });
    await executeAiReviewRun(runtime, work, { reviewer });
    expect(interrupted).toBe(true);
    expect(calls).toHaveLength(0);
    expect(await rows()).toBe(0);
    expect(await service.getAiReviewRun(actor, request)).toMatchObject({
      run: { state: interruptAt === "queued" ? "failed" : "unconfirmed" },
    });
  },
);

it("accepts a review while provider slots are full and runs it once a slot opens", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  const work = { organizationId: "alder", runId: randomUUID() };
  const request = { ...address, runId: work.runId };
  const { reviewer, calls } = stub();
  const startReviewWork = vi.fn(async () => {});
  const service = createReviewService({ database: runtime, reviewer, startReviewWork });
  await database.client.query(
    `insert into provider_admissions (organization_id, user_id, kind, started_at)
     select $1, $2, 'assistant_step', statement_timestamp() from generate_series(1, $3::int)`,
    [work.organizationId, actor.userId, providerAdmissionLimits.inFlight],
  );
  expect(await service.startAiReviewRun(actor, request)).toEqual({
    status: "ok",
    run: { runId: work.runId, state: "queued" },
  });
  expect(startReviewWork).toHaveBeenCalledExactlyOnceWith(work);

  const execute = () => executeAiReviewRun(runtime, work, { reviewer });

  expect(await execute()).toBe("waiting");
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "queued" },
  });
  expect(calls).toHaveLength(0);
  expect(
    (await database.client.query("select id from provider_admissions where kind = 'ai_review'"))
      .rows,
  ).toEqual([]);

  await database.client.query(
    `update provider_admissions set finished_at = statement_timestamp()
     where id = (select id from provider_admissions where kind = 'assistant_step' limit 1)`,
  );
  await execute();
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "saved" },
  });
  expect(calls).toHaveLength(1);
});

it("keeps a queued run waiting while its identity has a live lease", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  const work = { organizationId: "alder", runId: randomUUID() };
  const request = { ...address, runId: work.runId };
  const { reviewer, calls } = stub();
  const service = createReviewService({ database: runtime, reviewer });
  await service.startAiReviewRun(actor, request);
  await database.client.query(
    `WITH admission AS (
       INSERT INTO provider_admissions (organization_id, user_id, kind, started_at)
       VALUES ($1, $2, 'ai_review', statement_timestamp()) RETURNING id
     )
     INSERT INTO ai_review_run_leases (organization_id, case_id, run_id, user_id, admission_id, claimed_at)
     SELECT organization_id, case_id, run_id, user_id, admission.id, statement_timestamp()
     FROM ai_review_runs CROSS JOIN admission WHERE run_id = $3`,
    [work.organizationId, actor.userId, work.runId],
  );

  const execute = () => executeAiReviewRun(runtime, work, { reviewer });

  expect(await execute()).toBe("waiting");
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "queued" },
  });
  expect(calls).toHaveLength(0);

  await database.client.query(
    "UPDATE ai_review_run_leases SET claimed_at = statement_timestamp() - interval '3 minutes' WHERE run_id = $1",
    [work.runId],
  );
  await execute();
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "saved" },
  });
  expect(calls).toHaveLength(1);
});

it.for(["hourly", "daily"] as const)(
  "refuses new runs and reports the age and %s refusal of a queued review at claim",
  async (reason, { aiReviewSetup, database }) => {
    const { address, runtime } = await aiReviewSetup();
    const work = { organizationId: "alder", runId: randomUUID() };
    const request = { ...address, runId: work.runId };
    const { reviewer, calls } = stub();
    const service = createReviewService({ database: runtime, reviewer });
    await service.startAiReviewRun(actor, request);
    await database.client.query(
      "update ai_review_runs set recorded_at = clock_timestamp() - interval '30 seconds' where run_id = $1",
      [work.runId],
    );
    const caps = providerAdmissionLimits;
    const age = reason === "daily" ? "2 hours" : "0 seconds";
    await database.client.query(
      `insert into provider_admissions (organization_id, user_id, kind, started_at, finished_at)
       select $1, $2, 'assistant_step',
         statement_timestamp() - case when slot <= $4::int then interval '0 seconds' else $3::interval end,
         case when slot > $4::int then statement_timestamp() end
       from generate_series(1, $5::int) as admission(slot)`,
      [work.organizationId, actor.userId, age, caps.inFlight, caps[reason]],
    );

    const refused = await service.startAiReviewRun(actor, { ...request, runId: randomUUID() });
    expect(refused).toMatchObject({ status: "not_available", availability: "rate_limited" });
    // The window frees an hour (or, for the day, a day) after its oldest call started.
    const freesIn = reason === "daily" ? 22 * 60 : 60;
    const retryAt =
      refused.status === "not_available" && refused.availability === "rate_limited"
        ? new Date(refused.retryAt).getTime()
        : Number.NaN;
    expect(Math.abs(retryAt - Date.now() - freesIn * 60_000)).toBeLessThan(60_000);
    using observed = vi.spyOn(telemetry, "setSpanAttributes");
    await executeAiReviewRun(runtime, work, { reviewer });
    const claims = observed.mock.calls
      .map(([, attributes]) => attributes)
      .filter((attributes) => "merit.review.admission" in attributes);
    expect(claims.map((attributes) => attributes["merit.review.admission"])).toEqual([reason]);
    expect(claims[0]?.["merit.review.queue_age_ms"]).toBeGreaterThanOrEqual(30_000);
    const failed = await service.getAiReviewRun(actor, request);
    expect(failed).toMatchObject({ run: { state: "failed" } });
    expect(failed.status === "ok" && "retryAt" in failed.run && failed.run.retryAt).toBeTruthy();
    expect(calls).toHaveLength(0);
  },
);

it("withholds the pinned material when consent is revoked after claim and before handoff", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  const work = { organizationId: "alder", runId: randomUUID() };
  const request = { ...address, runId: work.runId };
  const { reviewer, calls } = stub();
  const service = createReviewService({ database: runtime, reviewer });

  await database.client.query(
    "UPDATE memberships SET administration='administrator' WHERE user_id='dana'",
  );
  await service.startAiReviewRun(actor, request);

  const revokeAfterClaim: DatabaseRunner = async (operation) => {
    const result = await runtime(operation);
    const observed = await service.getAiReviewRun(actor, request);
    if (observed.status === "ok" && observed.run.state === "running") {
      await setWorkspaceAiConsent(runtime, actor, workspaceSlug, false);
    }
    return result;
  };

  await executeAiReviewRun(revokeAfterClaim, work, { reviewer });
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "cancelled" },
  });
  expect(calls).toHaveLength(0);
});

it("never resends a run after the worker lost its provider outcome, including a late answer", async ({
  aiReviewSetup,
}) => {
  const { runtime, address, rows } = await aiReviewSetup();
  const work = { organizationId: "alder", runId: randomUUID() };
  const request = { ...address, runId: work.runId };
  const entered = gate();
  const finish = gate();
  const { reviewer, calls } = stub(async (request) => {
    entered.resolve();
    await finish.promise;
    return validReply(request);
  });
  const service = createReviewService({ database: runtime, reviewer });
  await service.startAiReviewRun(actor, request);
  const first = executeAiReviewRun(runtime, work, { reviewer });
  try {
    await waitForCheckpoint(entered.promise, first);
    await settleInterruptedAiReviewRun(runtime, work);
    const duplicate = stub();
    await executeAiReviewRun(runtime, work, { reviewer: duplicate.reviewer });
    expect(duplicate.calls).toHaveLength(0);
    expect(await service.startAiReviewRun(actor, request)).toEqual({
      status: "ok",
      run: { runId: work.runId, state: "unconfirmed" },
    });
  } finally {
    finish.resolve();
    await first;
  }
  expect(calls).toHaveLength(1);
  expect(await rows()).toBe(0);
});
it("reserves the run identity for the first application even before its provider returns", async ({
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
    requested: "18000",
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
  // The other application cannot take the reserved identity.
  expect((await run(stub().reviewer, { runId, publicId: other.publicId })).status).toBe(
    "not_found",
  );
  fail();

  expect(await first).toEqual({ status: "failed" });
  const saved = await database.client.query<{ case_id: string }>("SELECT case_id FROM ai_reviews");
  expect(saved.rows).toEqual([]);
});

it("does not send a review when its lease has less than the provider timeout left", async ({
  aiReviewSetup,
  database,
}) => {
  const { runtime, run } = await aiReviewSetup();
  let aged = false;

  const runner: DatabaseRunner = async (operation) => {
    const result = await runtime(operation);
    if (!aged) {
      const updated = await database.client.query(
        `update ai_review_run_leases
         set claimed_at = statement_timestamp() - interval '61 seconds'
         where organization_id = 'alder'`,
      );
      aged = (updated.rowCount ?? 0) > 0;
    }
    return result;
  };

  const provider = stub(validReply);
  const result = await run(provider.reviewer, { runner });
  expect(provider.calls).toEqual([]);
  expect(result).toEqual({ status: "failed" });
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

it("answers not found, and does not return the saved run, when the caller lost access while the provider failed", async ({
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

  // A distinct run saves while the manager's provider call is in flight,
  // and then the manager's role is revoked before that call fails.
  await entered;
  assert((await run(stub().reviewer)).status === "ok");
  await database.client.query("UPDATE memberships SET role = 'reviewer' WHERE user_id = 'dana'");
  fail();

  expect(await failing).toEqual({ status: "not_found" });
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
  "saves nothing and reports interruption when %s",
  async ([_name, answer], { aiReviewSetup }) => {
    const { run, rows } = await aiReviewSetup();
    const stopped = new AbortController();
    const { reviewer, calls } = stub((request) => answer(() => stopped.abort(), request));
    const onSaved = vi.fn();

    const result = await run(reviewer, { signal: stopped.signal, onSaved });

    expect(result).toEqual({ status: "unconfirmed" });
    // The provider request follows the run's signal, including the lease deadline composed with it.
    expect(stopped.signal.aborted).toBe(true);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(await rows()).toBe(0);
    expect(onSaved).not.toHaveBeenCalled();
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

it("serializes acceptance with workspace revocation and never revives the queued run on re-enable", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime, rows } = await aiReviewSetup();
  const { reviewer, calls } = stub();
  const service = createReviewService({ database: runtime, reviewer });

  const runId = randomUUID();
  const work = { organizationId: "alder", runId };
  const request = { ...address, runId };
  const holder = database.client;
  await holder.query("UPDATE memberships SET administration='administrator' WHERE user_id='dana'");
  // Hold only the case. While acceptance waits on it, revocation must wait on acceptance.
  await holder.query("BEGIN");
  await holder.query("SELECT id FROM application_cases WHERE id = $1 FOR UPDATE", [
    address.publicId,
  ]);
  const accepted = service.startAiReviewRun(actor, request);
  let revoke: ReturnType<typeof setWorkspaceAiConsent> | undefined;
  try {
    const blockedBehind = async (pid: number) => {
      await holder.query("SELECT pg_stat_clear_snapshot()");
      const waiting = await holder.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))",
        [pid],
      );
      expect(waiting.rows).toHaveLength(1);
      return waiting.rows[0]!.pid;
    };

    const {
      rows: [backend],
    } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    assert(backend);
    const acceptingPid = await vi.waitFor(() => blockedBehind(backend.pid), { timeout: 3000 });
    revoke = setWorkspaceAiConsent(runtime, actor, workspaceSlug, false);
    await vi.waitFor(() => blockedBehind(acceptingPid), { timeout: 3000 });
  } finally {
    await holder.query("ROLLBACK");
    await Promise.allSettled([accepted, revoke]);
  }
  expect(await accepted).toEqual({ status: "ok", run: { runId, state: "queued" } });
  expect(await revoke).toMatchObject({ endingReviews: [work] });
  await setWorkspaceAiConsent(runtime, actor, workspaceSlug, true);
  await executeAiReviewRun(runtime, work, { reviewer });
  expect(await service.getAiReviewRun(actor, request)).toEqual({
    status: "ok",
    run: { runId, state: "cancelled" },
  });
  expect(calls).toHaveLength(0);
  expect(await rows()).toEqual(0);
});

it("cancels the run when consent withdrawal overlaps disabling the chat owner", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();
  const service = createReviewService({ database: runtime, reviewer: stub().reviewer });
  const runId = randomUUID();
  expect(await service.startAiReviewRun(actor, { ...address, runId })).toMatchObject({
    run: { runId, state: "queued" },
  });
  const holder = database.client;
  await holder.query(`
    INSERT INTO assistant_conversations (organization_id, user_id, membership_id, status, state)
    SELECT organization_id, user_id, id, 'running', '{}' FROM memberships
    WHERE organization_id = 'alder' AND user_id = 'dana'
  `);
  const disabling = new Client({
    connectionString: database.connectionString,
    statement_timeout: 5000,
  });
  await disabling.connect();
  try {
    const {
      rows: [backend],
    } = await disabling.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    assert(backend);
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM assistant_conversations ORDER BY id FOR UPDATE");
    // Consent withdrawal holds the chat before cancelling its workspace's runs.
    const disabled = disabling.query("UPDATE app_users SET active = false WHERE id = 'dana'");
    void disabled.catch(() => {});
    try {
      await vi.waitFor(
        async () => {
          const {
            rows: [wait],
          } = await holder.query<{ blocked: boolean }>(
            "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked",
            [backend.pid],
          );
          expect(wait?.blocked).toBe(true);
        },
        { timeout: 3000 },
      );
      await holder.query("DELETE FROM assistant_consents WHERE organization_id = 'alder'");
      await holder.query("COMMIT");
    } finally {
      await holder.query("ROLLBACK");
      await disabled;
    }
  } finally {
    await disabling.end();
  }
  expect(
    (await holder.query("SELECT state FROM ai_review_runs WHERE run_id = $1", [runId])).rows,
  ).toEqual([{ state: "cancelled" }]);
  expect((await holder.query("SELECT status FROM assistant_conversations")).rows).toEqual([
    { status: "unavailable" },
  ]);
});

it("cancels the accepted run while another command holds its application lock", async ({
  aiReviewSetup,
  database,
}) => {
  const { address, runtime } = await aiReviewSetup();

  const bounded: DatabaseRunner = (use) =>
    runtime((db) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '2s'`);
        return use(tx);
      }),
    );

  const { reviewer } = stub();
  const service = createReviewService({ database: bounded, reviewer });
  const request = { ...address, runId: randomUUID() };
  expect(await service.startAiReviewRun(actor, request)).toMatchObject({
    run: { state: "queued" },
  });
  const holder = applicationHolder(database.client, address.publicId);
  try {
    await holder.hold();
    expect(await service.cancelAiReviewRun(actor, request)).toMatchObject({
      run: { state: "cancelled" },
    });
  } finally {
    await holder.release();
  }
});

it.for(["cancel", "withdraw consent", "remove manager role"] as const)(
  "discards a late answer when an administrator or manager chooses to %s",
  async (action, { aiReviewSetup, database }) => {
    const { address, runtime, rows } = await aiReviewSetup();
    const started = gate();
    const finish = gate();
    const { reviewer } = stub(async (request) => {
      started.resolve();
      await finish.promise;
      return validReply(request);
    });
    const stopReviewWork = vi.fn(async () => {});
    const service = createReviewService({ database: runtime, reviewer, stopReviewWork });
    const work = { organizationId: "alder", runId: randomUUID() };
    const request = { ...address, runId: work.runId };
    await service.startAiReviewRun(actor, request);
    const running = executeAiReviewRun(runtime, work, { reviewer });
    try {
      await waitForCheckpoint(started.promise, running);
      if (action === "cancel") {
        expect(await service.cancelAiReviewRun({ userId: "rita" }, request)).toEqual({
          status: "not_found",
        });
        expect(await service.cancelAiReviewRun(actor, request)).toMatchObject({
          run: { state: "cancelled" },
        });
        expect(stopReviewWork).toHaveBeenCalledWith(work);
      } else if (action === "withdraw consent") {
        await database.client.query(
          "UPDATE memberships SET administration='administrator' WHERE user_id='dana'",
        );
        expect(await setWorkspaceAiConsent(runtime, actor, workspaceSlug, false)).toMatchObject({
          endingReviews: [work],
        });
        await setWorkspaceAiConsent(runtime, actor, workspaceSlug, true);
      } else {
        await database.client.query("UPDATE memberships SET role='reviewer' WHERE user_id='dana'");
        expect(await service.getAiReviewRun(actor, request)).toEqual({ status: "not_found" });
        await database.client.query(
          "UPDATE memberships SET role='program_manager' WHERE user_id='dana'",
        );
      }
    } finally {
      finish.resolve();
      await running;
    }
    expect(await service.getAiReviewRun(actor, request)).toEqual({
      status: "ok",
      run: { runId: work.runId, state: "cancelled" },
    });
    expect(await rows()).toBe(0);
  },
);

it.for([{ provider: "A different provider" }, { model: "a-replacement-model" }])(
  "refuses to send material to a different worker provider or model",
  async (change, { aiReviewSetup }) => {
    const { address, runtime, rows } = await aiReviewSetup();
    const { reviewer, calls } = stub();
    const service = createReviewService({ database: runtime, reviewer });
    const work = { organizationId: "alder", runId: randomUUID() };
    const request = { ...address, runId: work.runId };
    expect(await service.startAiReviewRun(actor, request)).toMatchObject({
      run: { state: "queued" },
    });
    await executeAiReviewRun(runtime, work, { reviewer: { ...reviewer, ...change } });
    expect(await service.getAiReviewRun(actor, request)).toEqual({
      status: "ok",
      run: { runId: work.runId, state: "failed" },
    });
    expect(calls).toHaveLength(0);
    expect(await rows()).toBe(0);
  },
);

it("loads the pinned version when the application changes before dispatch", async ({
  aiReviewSetup,
}) => {
  const { address, runtime, edit, revise } = await aiReviewSetup();
  const { reviewer, calls } = stub();
  const service = createReviewService({ database: runtime, reviewer });
  const work = { organizationId: "alder", runId: randomUUID() };
  const request = { ...address, runId: work.runId };
  await service.startAiReviewRun(actor, request);
  assert((await edit({ action: "mark_ready" })).status === "ok");
  await revise({ title: "Sunday workshops" }, "Correct title");
  await executeAiReviewRun(runtime, work, { reviewer });
  expect(calls[0]?.input.application.title).toBe("Workshop Saturdays");
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    run: { state: "saved", review: { applicationVersion: 1, freshness: "outdated" } },
  });
});

it("uses the pinned criteria when the round changes after acceptance", async ({
  db,
  aiReviewSetup,
}) => {
  const criteria = reviewCriteria();
  const { address, round, runtime } = await aiReviewSetup({ roundCriteria: criteria });
  const { reviewer, calls } = stub();
  const service = createReviewService({ database: runtime, reviewer });
  const work = { organizationId: "alder", runId: randomUUID() };
  const request = { ...address, runId: work.runId };
  expect(await service.startAiReviewRun(actor, request)).toMatchObject({
    status: "ok",
    run: { state: "queued" },
  });

  expect(
    await editFundingRound(
      db,
      actor,
      {
        workspaceSlug,
        publicId: round.publicId,
        expectedRevision: 1,
        change: {
          section: "criteria",
          criteria: [
            ...criteria,
            { id: randomUUID(), title: "Added after acceptance", description: "" },
          ],
        },
      },
      async () => fromMinorUnits(0n),
    ),
  ).toMatchObject({ status: "ok", revision: 2 });

  await executeAiReviewRun(runtime, work, { reviewer });

  expect(calls[0]?.input.criteria).toEqual(criteria);
  expect(await service.getAiReviewRun(actor, request)).toMatchObject({
    status: "ok",
    run: {
      state: "saved",
      review: {
        freshness: "outdated",
        criteria: criteria.map(({ id, title }) => ({ criterionId: id, title })),
      },
    },
  });
});

it("saves nothing and reports interruption when the activity aborts while the save waits for the application", async ({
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

  const result = run(reviewer, { signal: stopped.signal, onSaved });
  await waitForBlockedSave(holder, held, result);
  stopped.abort();
  await holder.query("COMMIT");

  expect(await result).toEqual({ status: "unconfirmed" });
  expect(await rows()).toBe(0);
  expect(await recordedEvents(holder, "action = 'ai_review.recorded'")).toEqual([]);
  expect(onSaved).not.toHaveBeenCalled();
});

it("keeps a cancelled run from stopping another run using the same reviewer", async ({
  aiReviewSetup,
}) => {
  const { run, rows } = await aiReviewSetup();
  const { reviewer, calls } = stub();

  expect((await run(reviewer, { signal: AbortSignal.abort() })).status).toBe("failed");
  expect(calls).toHaveLength(0);
  expect((await run(reviewer, { signal: new AbortController().signal })).status).toBe("ok");
  expect(calls).toHaveLength(1);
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
        part: "response" as const,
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

it("restores a spend-limited review's retry time after the page reopens", async ({
  aiReviewSetup,
}) => {
  const { address, rows, run, runtime } = await aiReviewSetup();
  const retryAt = "2026-12-03T08:30:00.000Z";
  const { reviewer } = stub(() => {
    throw new ProviderSpendLimitError(retryAt);
  });
  const runId = randomUUID();
  expect(await run(reviewer, { runId })).toEqual({ status: "failed" });
  const service = createReviewService({ database: runtime, reviewer });
  expect(await service.getAiReviewRun(actor, { ...address, runId })).toEqual({
    status: "ok",
    run: { runId, state: "failed", retryAt },
  });
  expect(await rows()).toBe(0);
});
