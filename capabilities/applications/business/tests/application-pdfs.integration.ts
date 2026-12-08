import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { assert, expect } from "vite-plus/test";

import { pdfLimits, type IntakeChange, type PdfSample } from "@merit/applications/domain";
import { readMaterialVersionRecord } from "@merit/applications/scope";
import {
  createFundingApplication,
  discardStagedApplicationPdf,
  editFundingApplication,
  readManagerApplicationPdf,
  registerApplicationPdf,
  applicationPdfUploadAccess,
  type StagedApplicationPdf,
} from "@merit/applications/server";
import { reclaimApplicationFiles } from "@merit/applications/server/maintenance";
import { requireMaintenanceDatabase, withDatabase } from "@merit/db";
import { actor } from "@merit/organizations/testing/workspace";
import { createFundingRound } from "@merit/rounds/server";

import { applicationTest as it, noApplicationWork } from "./application-test";
import { readPersistedApplication } from "./persisted-application";

const upload = (filename: string) => ({
  filename,
  reference: { objectKey: `files/${randomUUID()}`, byteLength: 18, sha256: "a".repeat(64) },
});

const stage = async (
  db: Parameters<typeof registerApplicationPdf>[0],
  target: Parameters<typeof registerApplicationPdf>[2],
  file: StagedApplicationPdf,
) => {
  const saved = await registerApplicationPdf(db, actor, target, file);
  assert(saved.status === "saved");
  return saved.pdf;
};

it("keeps an old staged upload while reclaiming an unreferenced file", async ({ db, rounds }) => {
  const file = upload("Budget.pdf");
  await stage(db, { workspaceSlug: "alder", roundId: rounds.pageInput.publicId }, file);
  const orphan = `files/${randomUUID()}`;
  const deleted: string[] = [];

  await reclaimApplicationFiles(
    await requireMaintenanceDatabase(db),
    {
      delete: async (key) => {
        deleted.push(key);
      },
      async *list() {
        yield { key: file.reference.objectKey, modifiedAt: new Date(0) };
        yield { key: orphan, modifiedAt: new Date(0) };
      },
    },
    new Date("2026-12-01T00:00:00Z"),
  );

  expect(deleted).toEqual([orphan]);
});

it("claims creation uploads once in the same transaction and retains each version's exact PDF", async ({
  db,
  rounds,
}) => {
  const target = { workspaceSlug: "alder", roundId: rounds.pageInput.publicId };
  const initial = upload("Budget.pdf");
  const pdf = await stage(db, target, initial);
  expect(await applicationPdfUploadAccess(db, { userId: "birch-manager" }, target)).toBeNull();
  const input = {
    workspaceSlug: target.workspaceSlug,
    publicId: target.roundId,
    requestId: randomUUID(),
    title: "Soup kitchen",
    pdfs: [pdf],
  };
  expect(
    await createFundingApplication(db, actor, {
      ...input,
      pdfs: [{ ...pdf, byteLength: pdf.byteLength + 1 }],
    }),
  ).toEqual({ status: "invalid", error: "invalid_application" });
  const created = await createFundingApplication(db, actor, input);
  assert(created.status === "ok");
  expect(await createFundingApplication(db, actor, input)).toEqual(created);
  expect(
    await createFundingApplication(db, actor, { ...input, requestId: randomUUID() }),
  ).toMatchObject({ status: "invalid" });
  const address = { workspaceSlug: "alder", publicId: created.publicId };

  const edit = async (change: IntakeChange) => {
    const state = await readPersistedApplication(db, created.publicId);
    assert(state);
    return editFundingApplication(
      db,
      actor,
      { ...address, expectedRevision: state.revision, change },
      noApplicationWork,
    );
  };

  expect(await edit({ action: "mark_ready" })).toMatchObject({
    status: "invalid",
    error: "incomplete_application",
  });
  expect(
    await edit({
      action: "save_content",
      content: {
        applicant: "Kitchen",
        requested: "100",
        answers: [{ questionId: randomUUID(), question: "Project", response: "Meals" }],
      },
    }),
  ).toMatchObject({ status: "ok" });
  expect(await edit({ action: "mark_ready" })).toMatchObject({ status: "ok" });
  const caseTarget = { workspaceSlug: "alder", applicationId: created.publicId };
  expect(await applicationPdfUploadAccess(db, actor, caseTarget)).toBeNull();
  expect(await edit({ action: "start_revision", kind: "revision" })).toMatchObject({
    status: "ok",
  });
  const revisionPdf = await stage(db, caseTarget, upload("Revised budget.pdf"));
  expect(
    await edit({
      action: "save_revision",
      draft: {
        kind: "revision",
        reason: "Revised budget received",
        content: { pdfs: [revisionPdf] },
      },
    }),
  ).toMatchObject({ status: "ok" });
  const draft = await readPersistedApplication(db, created.publicId);
  expect(draft?.application.submission?.pdfs).toEqual([pdf]);
  expect(draft?.workingRevision?.content.pdfs).toEqual([revisionPdf]);
  expect(await edit({ action: "publish_revision" })).toMatchObject({ status: "ok" });
  const recorded = await readPersistedApplication(db, created.publicId);
  expect(recorded?.application.submission?.pdfs).toEqual([revisionPdf]);
  expect(recorded?.history[0]?.details).toMatchObject({
    before: { application: { submission: { pdfs: [pdf] } } },
    after: { application: { submission: { pdfs: [revisionPdf] } } },
  });
  expect(
    (await readMaterialVersionRecord(db, created.publicId, 1))?.content.submission?.pdfs,
  ).toEqual([pdf]);
  expect(await readManagerApplicationPdf(db, actor, { ...caseTarget, id: pdf.id })).toEqual({
    filename: initial.filename,
    reference: initial.reference,
  });
});

it("rejects forged metadata and files staged for other managers or cases", async ({
  db,
  database,
  applications,
}) => {
  const first = await applications.createApplication("First proposal");
  const second = await applications.createApplication("Second proposal");
  const target = { workspaceSlug: "alder", applicationId: first.publicId };
  await database.client.query(
    "INSERT INTO memberships (organization_id,user_id,email,role) VALUES ('alder','birch-manager','manager@example.test','program_manager')",
  );
  const pdf = await stage(db, target, upload("Budget.pdf"));
  const command = {
    ...first,
    expectedRevision: 0,
    change: { action: "save_content", content: { pdfs: [pdf] } },
  } as const;

  const attach = (user: typeof actor, caseId: string, file = pdf) =>
    editFundingApplication(
      db,
      user,
      {
        ...command,
        publicId: caseId,
        change: { ...command.change, content: { pdfs: [file] } },
      },
      noApplicationWork,
    );

  const other = { userId: "birch-manager" };
  expect(await readManagerApplicationPdf(db, other, { ...target, id: pdf.id })).toBeNull();
  expect(await attach(other, first.publicId)).toMatchObject({ status: "invalid" });
  expect(await attach(actor, second.publicId)).toMatchObject({ status: "invalid" });
  expect(await attach(actor, first.publicId, { ...pdf, filename: "Wrong.pdf" })).toMatchObject({
    status: "invalid",
  });
  expect(await attach(actor, first.publicId, { ...pdf, byteLength: pdf.byteLength + 1 })).toEqual({
    status: "invalid",
    error: "invalid_application",
  });
  expect(await attach(actor, first.publicId)).toMatchObject({ status: "ok" });
  expect(await readManagerApplicationPdf(db, other, { ...target, id: pdf.id })).toMatchObject({
    filename: pdf.filename,
  });
  expect(
    await readManagerApplicationPdf(db, other, {
      ...target,
      applicationId: second.publicId,
      id: pdf.id,
    }),
  ).toBeNull();
});

it("rejects PDFs from another round when creating or editing an application", async ({
  db,
  database,
  rounds,
  applications,
}) => {
  const { workspaceSlug, publicId: roundId } = rounds.pageInput;
  const otherRound = await createFundingRound(db, actor, {
    workspaceSlug,
    requestId: randomUUID(),
    title: "Another round",
  });
  assert(otherRound.status === "ok");
  const stagedForCreation = await stage(
    db,
    { workspaceSlug, roundId: otherRound.publicId },
    upload("Creation budget.pdf"),
  );
  const application = await applications.createApplication("Proposal to edit");
  const stagedForEdit = await stage(
    db,
    { workspaceSlug, applicationId: application.publicId },
    upload("Amended budget.pdf"),
  );
  await expect(
    database.client.query("UPDATE application_pdfs SET round_id = $1 WHERE id = $2", [
      otherRound.publicId,
      stagedForEdit.id,
    ]),
  ).rejects.toMatchObject({ constraint: "application_pdfs_case_fk" });

  const created = await createFundingApplication(db, actor, {
    workspaceSlug,
    publicId: roundId,
    requestId: randomUUID(),
    title: "New proposal",
    pdfs: [stagedForCreation],
  });
  const edited = await editFundingApplication(
    db,
    actor,
    {
      ...application,
      expectedRevision: 0,
      change: { action: "save_content", content: { pdfs: [stagedForCreation] } },
    },
    noApplicationWork,
  );
  expect({ created, edited }).toEqual({
    created: { status: "invalid", error: "invalid_application" },
    edited: { status: "invalid", error: "invalid_application" },
  });
});

it("publishes a reloaded revision removing the last PDF and keeps its earlier version readable", async ({
  db,
  applications,
}) => {
  const address = await applications.createApplication("Proposal with an optional PDF");
  const pdf = await stage(
    db,
    { workspaceSlug: address.workspaceSlug, applicationId: address.publicId },
    upload("Proposal.pdf"),
  );

  const edit = (expectedRevision: number, change: IntakeChange) =>
    editFundingApplication(db, actor, { ...address, expectedRevision, change }, noApplicationWork);

  expect(await edit(0, { action: "save_content", content: { pdfs: [pdf] } })).toMatchObject({
    status: "ok",
  });
  expect(await edit(1, { action: "mark_ready" })).toMatchObject({ status: "ok" });
  expect(await edit(2, { action: "start_revision", kind: "correction" })).toMatchObject({
    status: "ok",
  });
  expect(
    await edit(3, {
      action: "save_revision",
      draft: {
        kind: "correction",
        reason: "Remove the duplicate attachment.",
        content: { pdfs: [] },
      },
    }),
  ).toMatchObject({ status: "ok" });
  const draft = await readPersistedApplication(db, address.publicId);
  expect(draft?.application.submission?.pdfs).toEqual([pdf]);
  expect(await edit(4, { action: "publish_revision" })).toMatchObject({ status: "ok" });
  expect(draft?.workingRevision?.content.pdfs).toEqual([]);
  const previous = await readMaterialVersionRecord(db, address.publicId, 2);
  expect(previous?.content.submission?.pdfs).toEqual([pdf]);
  const current = await readMaterialVersionRecord(db, address.publicId, 3);
  expect(current?.version).toBe(3);
  expect(current?.content.submission?.pdfs ?? []).toEqual([]);
});

it("caps unattached files per target and per workspace", async ({ db, database, rounds }) => {
  const target = { workspaceSlug: "alder", roundId: rounds.pageInput.publicId };
  for (let index = 0; index < pdfLimits.stagedPerTarget; index += 1) {
    await stage(db, target, upload(`Draft ${index}.pdf`));
  }
  expect(await registerApplicationPdf(db, actor, target, upload("Extra.pdf"))).toEqual({
    status: "capped",
  });

  await database.client.query("DELETE FROM application_pdfs WHERE organization_id = 'alder'");
  const digest = "b".repeat(64);
  for (let index = 0; index < pdfLimits.stagedPerWorkspace; index += 1) {
    await database.client.query(
      `INSERT INTO application_pdfs (id, organization_id, round_id, uploader_id, filename, object_key, byte_length, sha256)
       VALUES ($1, 'alder', $2, 'birch-manager', 'Other.pdf', $3, 18, $4)`,
      [randomUUID(), target.roundId, `files/${randomUUID()}`, digest],
    );
  }
  expect(await registerApplicationPdf(db, actor, target, upload("Workspace.pdf"))).toEqual({
    status: "capped",
  });
});

it("serializes uploads to different applications at the workspace cap", async ({
  applications,
  database,
  locks,
  rounds,
}) => {
  const first = await applications.createApplication("First application");
  const second = await applications.createApplication("Second application");
  await database.client.query(
    `INSERT INTO application_pdfs (id, organization_id, round_id, uploader_id, filename, object_key, byte_length, sha256)
     SELECT gen_random_uuid(), 'alder', $1, 'birch-manager', 'Other.pdf',
            'files/' || gen_random_uuid(), 18, $2
     FROM generate_series(1, $3::int)`,
    [rounds.pageInput.publicId, "b".repeat(64), pdfLimits.stagedPerWorkspace - 1],
  );

  const result = await locks.race(
    async (tx) => {
      await stage(
        tx,
        { workspaceSlug: "alder", applicationId: first.publicId },
        upload("First.pdf"),
      );
      return { status: "ok" };
    },
    (tx) =>
      registerApplicationPdf(
        tx,
        actor,
        { workspaceSlug: "alder", applicationId: second.publicId },
        upload("Second.pdf"),
      ),
  );
  expect(result).toEqual({ status: "capped" });
});

it("reuses one demo sample row and records an object key only when a stored file is discarded", async ({
  db,
  database,
  rounds,
}) => {
  const target = { workspaceSlug: "alder", roundId: rounds.pageInput.publicId };
  const sample: StagedApplicationPdf = {
    filename: "Workshop Saturdays proposal.pdf",
    sample: "proposal" satisfies PdfSample,
    byteLength: 1200,
  };
  expect(await registerApplicationPdf(db, actor, target, sample)).toEqual({
    status: "unavailable",
  });

  await database.client.query(
    "UPDATE organizations SET kind = 'demo', demo_expires_at = now() + interval '7 days', demo_seed_version = 1 WHERE id = 'alder'",
  );
  const before = (
    await database.client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pending_file_deletions",
    )
  ).rows[0]?.count;
  const first = await stage(db, target, sample);
  const second = await stage(db, target, sample);
  expect(second).toEqual(first);
  expect(await registerApplicationPdf(db, actor, target, upload("Real.pdf"))).toEqual({
    status: "unavailable",
  });
  expect(
    await discardStagedApplicationPdf(db, actor, { workspaceSlug: "alder", id: first.id }),
  ).toBe(true);
  expect(
    (
      await database.client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pending_file_deletions",
      )
    ).rows[0]?.count,
  ).toBe(before);

  await database.client.query(
    "UPDATE organizations SET kind = 'standard', demo_expires_at = null, demo_seed_version = null WHERE id = 'alder'",
  );
  const file = upload("Budget.pdf");
  assert("reference" in file);
  const staged = await stage(db, target, file);
  await database.client.query(
    "INSERT INTO memberships (organization_id,user_id,email,role) VALUES ('alder','birch-manager','manager@example.test','program_manager')",
  );
  expect(
    await discardStagedApplicationPdf(
      db,
      { userId: "birch-manager" },
      { workspaceSlug: "alder", id: staged.id },
    ),
  ).toBe(false);
  expect(
    (await database.client.query("SELECT id FROM application_pdfs WHERE id = $1", [staged.id]))
      .rows,
  ).toHaveLength(1);

  await database.client.query("BEGIN");
  const birchRound = await database.client.query<{ id: string }>(
    `INSERT INTO funding_rounds (
       id, organization_id, manager_user_id, manager_name, title, purpose, snapshot_date, decision_status
     )
     SELECT merit_public_id(), 'birch', 'birch-manager', manager_name, title, purpose, snapshot_date, decision_status
     FROM funding_rounds WHERE id = $1
     RETURNING id`,
    [target.roundId],
  );
  await database.client.query("INSERT INTO criteria_versions (round_id, version) VALUES ($1, 1)", [
    birchRound.rows[0]?.id,
  ]);
  await database.client.query("COMMIT");
  const foreign = upload("Foreign.pdf");
  assert("reference" in foreign);
  const foreignId = randomUUID();
  await database.client.query(
    `INSERT INTO application_pdfs (
       id, organization_id, round_id, uploader_id, filename, object_key, byte_length, sha256
     ) VALUES ($1, 'birch', $2, 'dana', $3, $4, $5, $6)`,
    [
      foreignId,
      birchRound.rows[0]?.id,
      foreign.filename,
      foreign.reference.objectKey,
      foreign.reference.byteLength,
      foreign.reference.sha256,
    ],
  );
  expect(
    await discardStagedApplicationPdf(db, actor, { workspaceSlug: "alder", id: foreignId }),
  ).toBe(false);
  expect(
    (await database.client.query("SELECT id FROM application_pdfs WHERE id = $1", [foreignId]))
      .rows,
  ).toHaveLength(1);

  const attachedFile = upload("Attached.pdf");
  assert("reference" in attachedFile);
  const attached = await stage(db, target, attachedFile);
  const created = await createFundingApplication(db, actor, {
    workspaceSlug: target.workspaceSlug,
    publicId: target.roundId,
    requestId: randomUUID(),
    title: "Attached budget",
    pdfs: [attached],
  });
  assert(created.status === "ok");
  expect(
    await discardStagedApplicationPdf(db, actor, { workspaceSlug: "alder", id: attached.id }),
  ).toBe(false);
  expect(
    (
      await database.client.query(
        "SELECT object_key FROM pending_file_deletions WHERE object_key = $1",
        [attachedFile.reference.objectKey],
      )
    ).rows,
  ).toEqual([]);

  expect(
    await discardStagedApplicationPdf(db, actor, { workspaceSlug: "alder", id: staged.id }),
  ).toBe(true);
  expect(
    await discardStagedApplicationPdf(db, actor, { workspaceSlug: "alder", id: staged.id }),
  ).toBe(false);
  expect(
    (
      await database.client.query(
        "SELECT object_key FROM pending_file_deletions WHERE object_key = $1",
        [file.reference.objectKey],
      )
    ).rows,
  ).toEqual([{ object_key: file.reference.objectKey }]);
});

it("discards a staged PDF only under workspace scope", async ({ db, database, rounds }) => {
  const target = { workspaceSlug: "alder", roundId: rounds.pageInput.publicId };
  const staged = await stage(db, target, upload("Budget.pdf"));
  const runtime = await database.createRuntimeConnection();
  const discoveryScope = JSON.stringify({ kind: "discovery", userId: actor.userId });

  const result = await withDatabase(runtime, (conn) =>
    conn.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('merit.scope', ${discoveryScope}, true)`);
      return tx.execute(sql`SELECT public.merit_discard_staged_pdf(${staged.id}) AS discarded`);
    }),
  );

  expect(result.rows).toEqual([{ discarded: false }]);
  expect(await discardStagedApplicationPdf(db, actor, { ...target, id: staged.id })).toBe(true);
});
