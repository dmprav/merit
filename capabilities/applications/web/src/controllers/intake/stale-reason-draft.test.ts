import { expect, it } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";

import { intakeDraftCommand, newIntakeDraft, type IntakeSnapshot } from "./intake-state";

const application = makeApplication({ intakeStatus: "ready" });
const earlier: IntakeSnapshot = {
  content: {
    title: "Community meals",
    applicant: "Neighbourhood Kitchen",
    requested: "24000",
    answers: [],
  },
  reason: "Budget revised.",
  contactId: null,
  summary: "",
};

it("ignores an unchanged reason draft left from a working revision that was since replaced", () => {
  // Left behind by "Use latest saved values" then Close on the earlier revision (revision 2).
  const unchangedReason = newIntakeDraft("reason", earlier, 2);
  // A new working revision started at revision 5; the author edits its applicant.
  const current = { ...earlier, reason: "" };
  const working = { kind: "revision" as const, reason: "", content: current.content };
  const content = {
    ...newIntakeDraft("metadata", current, 5),
    value: {
      applicant: "Neighbourhood Kitchen CIC",
      requested: "24000",
      projectPeriod: "",
      contactId: null,
    },
  };

  const command = intakeDraftCommand(
    content,
    {
      application,
      state: { workingRevision: working, revision: 5, workingRevisionStart: 5, history: [] },
    },
    unchangedReason,
  );

  expect(command.status).toBe("ok");
});
