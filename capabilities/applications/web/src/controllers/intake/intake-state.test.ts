import { expect, it } from "vite-plus/test";

import type { WorkingRevision } from "@merit/applications/domain";
import { makeApplication } from "@merit/applications/testing/fixtures";

import {
  intakeChange,
  intakeSnapshot,
  intakeConfirmationChange,
  intakeDraftCommand,
  intakeRenameCommand,
  intakeMenuActions,
  newIntakeDraft,
  reconcileIntake,
  type IntakeSnapshot,
} from "./intake-state";
import { intakeStorage } from "./storage";

const target = (
  application: ReturnType<typeof makeApplication>,
  workingRevision: WorkingRevision | null,
  revision: number,
  workingRevisionStart?: number,
) => ({ application, state: { workingRevision, revision, workingRevisionStart, history: [] } });

const baseline: IntakeSnapshot = {
  content: {
    title: "Community meals",
    applicant: "Neighbourhood Kitchen",
    requested: "24000",
    projectPeriod: "Spring 2027",
    answers: [
      {
        questionId: "20d4f45b-11ea-5074-a1b4-8a12c1087f7f",
        question: "Plan",
        response: "Weekly shared meals.",
      },
    ],
  },
  reason: "",
  contactId: null,

  summary: "A local meal programme.",
};

it("sends only the selected section and its contact selection", () => {
  const draft = {
    ...newIntakeDraft("metadata", baseline, 1),
    value: {
      applicant: "Updated applicant",
      requested: "28000",
      projectPeriod: "Summer 2027",
      contactId: "selected-contact",
    },
  };

  expect(intakeChange(draft, null, "")).toEqual({
    action: "save_content",
    contactId: "selected-contact",
    content: {
      applicant: "Updated applicant",
      requested: "28000",
      projectPeriod: "Summer 2027",
    },
  });

  const summary = {
    ...newIntakeDraft("details", baseline, 1),
    value: { summary: "Staff interpretation" },
  };

  expect(intakeChange(summary, null, "")).toEqual({
    action: "details",
    summary: "Staff interpretation",
  });
});

it("keeps locally edited fields and incorporates remote changes when explicitly reconciled", () => {
  const draft = newIntakeDraft("metadata", baseline, 1);
  draft.value.requested = "28000";
  const latest = {
    ...baseline,
    contactId: "new-contact",
    content: { ...baseline.content, applicant: "Corrected applicant", requested: "26000" },
  };
  const reconciled = reconcileIntake(draft, latest, 2);

  expect(reconciled).toMatchObject({
    revision: 2,
    baseline: latest,
    value: { applicant: "Corrected applicant", requested: "28000", contactId: "new-contact" },
  });
  expect(draft.revision).toBe(1);
  expect(draft.baseline).toBe(baseline);
});

it("reconciles submission answers as an ordered list and retains a separately edited reason", () => {
  const draft = newIntakeDraft("content", baseline, 1);
  draft.value.answers = [
    {
      questionId: "572b207b-2c15-5a81-b30d-fb2742580566",
      question: "Local",
      response: "Local response",
    },
  ];
  const latest = {
    ...baseline,
    reason: "Remote explanation",
    content: {
      ...baseline.content,
      answers: [
        {
          questionId: "69c2e5c8-c755-5b25-82db-55efa50e2e41",
          question: "Remote",
          response: "Remote response",
        },
      ],
    },
  };

  expect(reconcileIntake(draft, latest, 2).value.answers).toEqual(draft.value.answers);

  const reason = {
    ...newIntakeDraft("reason", baseline, 1),
    value: { reason: "Local explanation" },
  };

  expect(reconcileIntake(reason, latest, 2).value.reason).toBe("Local explanation");
  expect(
    intakeChange(
      reconcileIntake(draft, latest, 2),
      { kind: "correction", content: latest.content, reason: latest.reason },
      reason.value.reason,
    ),
  ).toMatchObject({
    action: "save_revision",
    draft: {
      kind: "correction",
      reason: "Local explanation",
      content: { answers: draft.value.answers },
    },
  });
});

it.each(["title", "metadata", "content", "details", "reason"] as const)(
  "recovers the current %s draft with its original revision and baseline",
  (section) => {
    const draft = newIntakeDraft(section, baseline, 4);

    expect(intakeStorage.parse(JSON.parse(JSON.stringify(draft)))).toEqual(draft);
  },
);

it("preserves omitted optional fields in unchanged metadata", () => {
  const snapshot = {
    ...baseline,
    contactId: undefined,
    content: { ...baseline.content, projectPeriod: undefined },
  };
  const draft = newIntakeDraft("metadata", snapshot, 1);
  const change = intakeChange(draft, null, "");

  expect(change).toEqual({
    action: "save_content",
    content: { applicant: snapshot.content.applicant, requested: snapshot.content.requested },
  });
  expect(change).not.toHaveProperty("contactId");
});

it("keeps submitted title edits in a revision and starts a correction only when needed", () => {
  const preparing = makeApplication();
  const submitted = makeApplication({ intakeStatus: "ready" });
  const working = { kind: "revision" as const, reason: "New plan", content: baseline.content };

  expect(intakeRenameCommand(preparing, null, "New title")).toMatchObject({
    action: "save_content",
    content: { title: "New title" },
  });
  expect(intakeRenameCommand(submitted, null, "New title")).toEqual({
    action: "start_revision",
    kind: "correction",
  });
  expect(intakeRenameCommand(submitted, working, "New title")).toBeNull();
});

it("saves edits to independent intake fields against the current revision", () => {
  const application = makeApplication({ intakeStatus: "in_preparation" });
  const snapshot = intakeSnapshot(application, null);
  const draft = newIntakeDraft("metadata", snapshot, 1);
  draft.value.requested = "28000";
  const current = {
    ...application,
    submission: { version: 1, answers: [], ...application.submission, projectPeriod: "Autumn" },
  };
  expect(intakeDraftCommand(draft, target(current, null, 2))).toMatchObject({
    status: "ok",
    revision: 2,
    change: { action: "save_content", content: { requested: "28000" } },
  });
});

it("rebases within the same working revision, including the newest explanation", () => {
  const application = makeApplication({ intakeStatus: "ready" });
  const draft = newIntakeDraft("metadata", baseline, 4);
  draft.value.requested = "28000";
  const working = {
    kind: "revision" as const,
    content: { ...baseline.content, applicant: "Corrected name", projectPeriod: "Autumn" },
    reason: "Correct the dates",
  };
  expect(intakeDraftCommand(draft, target(application, working, 6, 3))).toMatchObject({
    status: "ok",
    revision: 6,
    change: {
      action: "save_revision",
      draft: {
        content: { applicant: "Corrected name", requested: "28000" },
        reason: "Correct the dates",
      },
    },
  });
  expect(intakeDraftCommand(draft, target(application, working, 6, 5))).toEqual({
    status: "conflict",
  });
  const diverging = { ...working, content: { ...working.content, requested: "25000" } };
  expect(intakeDraftCommand(draft, target(application, diverging, 6, 3))).toEqual({
    status: "conflict",
  });
  const same = { ...working, content: { ...working.content, requested: "28000.00" } };
  expect(intakeDraftCommand(draft, target(application, same, 6, 3)).status).toBe("ok");
  const reason = {
    ...newIntakeDraft("reason", baseline, 4),
    value: { reason: "Different reason" },
  };
  expect(intakeDraftCommand(draft, target(application, working, 6, 3), reason)).toEqual({
    status: "conflict",
  });
});

it("ignores an unchanged explanation from a previous working revision", () => {
  const application = makeApplication({ intakeStatus: "ready" });
  const working = {
    kind: "revision" as const,
    reason: "New explanation",
    content: baseline.content,
  };
  const current = intakeSnapshot(application, working);
  const content = newIntakeDraft("metadata", current, 5);
  content.value.applicant = "Neighbourhood Kitchen CIC";
  const earlier = newIntakeDraft("reason", baseline, 2);

  expect(intakeDraftCommand(content, target(application, working, 5, 5), earlier)).toMatchObject({
    status: "ok",
    revision: 5,
    change: { draft: { reason: working.reason } },
  });
  earlier.value.reason = "Changed explanation";
  expect(intakeDraftCommand(content, target(application, working, 5, 5), earlier)).toEqual({
    status: "conflict",
  });
});

it("rejects a submission save when its edited explanation has an older revision and the start is unknown", () => {
  const application = makeApplication({ intakeStatus: "ready" });
  const working = { kind: "revision" as const, reason: "Saved reason", content: baseline.content };
  const content = newIntakeDraft("content", baseline, 4);
  const reason = newIntakeDraft("reason", baseline, 3);
  reason.value.reason = "Changed reason";

  expect(intakeDraftCommand(content, target(application, working, 4), reason)).toEqual({
    status: "conflict",
  });
});

it("requires a working revision to save submission content once the application is ready", () => {
  const application = makeApplication({ intakeStatus: "ready" });
  const content = newIntakeDraft("content", baseline, 4);

  expect(intakeDraftCommand(content, target(application, null, 4))).toEqual({
    status: "invalid",
    error: "revision_unavailable",
  });
});

it("saves staff details independently of both stale section and explanation revisions", () => {
  const application = makeApplication({ intakeStatus: "ready" });
  const draft = newIntakeDraft("details", baseline, 2);
  draft.value.summary = "Updated staff summary";
  const reason = newIntakeDraft("reason", baseline, 3);

  expect(intakeDraftCommand(draft, target(application, null, 4), reason)).toEqual({
    status: "ok",
    revision: 2,
    change: {
      action: "details",
      summary: "Updated staff summary",
    },
  });
});

const noUsage = {
  hasReviews: false,
  hasRecommendation: false,
  hasDecision: false,
  hasCommitment: false,
};

it("offers revision actions according to the submission lifecycle", () => {
  const preparing = makeApplication();
  const submitted = makeApplication({ intakeStatus: "ready" });
  const working = { kind: "correction" as const, reason: "", content: baseline.content };

  expect(intakeMenuActions(preparing, null, false, noUsage)).toEqual(["withdraw", "delete"]);
  expect(intakeMenuActions(submitted, null, false, noUsage)).toEqual([
    "start_revision",
    "correct",
    "withdraw",
  ]);
  expect(intakeMenuActions(submitted, working, true, noUsage)).toEqual([
    "title",
    "discard_revision",
    "withdraw",
  ]);
});

it("keeps a closed title draft reachable once no working revision remains", () => {
  const submitted = makeApplication({ intakeStatus: "ready" });

  expect(intakeMenuActions(submitted, null, true, noUsage)).toEqual([
    "title",
    "start_revision",
    "correct",
    "withdraw",
  ]);
});

it("hides deletion once the application has a committee decision", () => {
  const preparing = makeApplication();

  expect(intakeMenuActions(preparing, null, false, noUsage)).toEqual(["withdraw", "delete"]);
  // A deferral or decline still allows withdrawal; the server checks commitments when it runs.
  expect(
    intakeMenuActions(preparing, null, false, {
      ...noUsage,
      hasDecision: true,
    }),
  ).toEqual(["withdraw"]);
  expect(
    intakeMenuActions(preparing, null, false, {
      ...noUsage,
      hasDecision: true,
      hasCommitment: true,
    }),
  ).toEqual(["withdraw"]);
});

it("offers no actions and no edits while withdrawn", () => {
  const withdrawn = makeApplication({
    intakeStatus: "ready",
    withdrawal: {
      withdrawnOn: "2027-02-03",
      reason: "Applicant stepped back",
      recorder: { userId: "manager", name: "Dana Reed", recordedAt: "2027-02-04T09:30:00Z" },
    },
  });
  const working = { kind: "correction" as const, reason: "", content: baseline.content };

  expect(intakeMenuActions(withdrawn, null, false, noUsage)).toEqual([]);
  expect(intakeMenuActions(withdrawn, working, true, noUsage)).toEqual([]);
  expect(intakeRenameCommand(withdrawn, null, "New title")).toBeNull();
  expect(
    intakeDraftCommand(newIntakeDraft("content", baseline, 4), target(withdrawn, working, 4)),
  ).toEqual({ status: "invalid", error: "revision_unavailable" });
});

it("builds each confirmed command only from the values it needs", () => {
  expect(intakeConfirmationChange("delete")).toEqual({ action: "delete" });
  expect(intakeConfirmationChange("discard_revision")).toEqual({ action: "discard_revision" });
  expect(
    intakeConfirmationChange("withdraw", { withdrawnOn: "2027-02-03", reason: "  Stepped back " }),
  ).toEqual({ action: "withdraw", withdrawnOn: "2027-02-03", reason: "Stepped back" });
  expect(intakeConfirmationChange("withdraw", { reason: "Stepped back" })).toBeNull();
  expect(intakeConfirmationChange("reinstate", { reason: " Applicant returned " })).toEqual({
    action: "reinstate",
    reason: "Applicant returned",
  });
  expect(intakeConfirmationChange("reinstate", { reason: "" })).toBeNull();
});

it("preserves question IDs through edits, draft recovery, and repeated command construction", () => {
  const draft = newIntakeDraft("content", baseline, 4);
  const first = draft.value.answers[0]!;
  const originalQuestion = baseline.content.answers[0]!.question;
  first.question = "Renamed";
  expect(draft.baseline.content.answers[0]!.question).toBe(originalQuestion);
  const recovered = intakeStorage.parse(JSON.parse(JSON.stringify(draft)));
  expect(recovered).toEqual(draft);
  expect(intakeChange(recovered as typeof draft, null, "")).toEqual(intakeChange(draft, null, ""));
});

it("rejects draft answers without a question identity", () => {
  const draft = newIntakeDraft("content", baseline, 4);
  expect(() =>
    intakeStorage.parse({
      ...draft,
      value: { answers: [{ question: "Plan", response: "Unfinished" }] },
    }),
  ).toThrow();
});

it("retains staged PDFs through local draft recovery and sends them with the working revision", () => {
  const pdf = { id: crypto.randomUUID(), filename: "budget.pdf", byteLength: 128 };
  const local = newIntakeDraft("content", baseline, 3);
  local.value.pdfs = [pdf];
  const restored = intakeStorage.parse(JSON.parse(JSON.stringify(local)));
  if (restored.section !== "content") {
    throw new Error("Expected a submission draft");
  }

  const working = {
    kind: "revision" as const,
    content: baseline.content,
    reason: "Revised budget",
  };
  expect(intakeChange(restored, working, working.reason)).toEqual({
    action: "save_revision",
    draft: {
      kind: "revision",
      reason: working.reason,
      content: { answers: baseline.content.answers, pdfs: [pdf] },
    },
  });
  const latest = { ...baseline, content: { ...baseline.content, answers: [] } };
  expect(reconcileIntake(restored, latest, 4).value).toEqual({ answers: [], pdfs: [pdf] });
});
