import { expect, it } from "vite-plus/test";

import type { AssistantPreview } from "@merit/assistant/tools";

import {
  applicationTitle,
  email,
  expectedInvitation,
  invitationConfirmation,
  matchesInvitationReply,
  reviewerName,
  updatedEmail,
} from "./cases";

const fixture = {
  workspaceSlug: "alder",
  applicationId: "application",
  requestId: "request",
  contactId: "contact",
};
const commandId = "10000000-0000-4000-8000-000000000001";
const preview: AssistantPreview = {
  name: "invite_reviewer",
  input: {
    workspaceSlug: fixture.workspaceSlug,
    applicationId: fixture.applicationId,
    requestId: fixture.requestId,
    commandId,
    dueDate: null,
  },
  effects: [`Send invitation email to ${email}.`],
  targets: [
    { kind: "application", id: fixture.applicationId, label: applicationTitle, version: "0" },
    { kind: "review_request", id: fixture.requestId, label: reviewerName, version: "r1" },
    { kind: "assignment", id: commandId, label: reviewerName, version: "new" },
    { kind: "contact", id: fixture.contactId, label: reviewerName, version: "1" },
  ],
};

it("matches only the expected invitation, recipient, contact revision and effects", () => {
  expect(expectedInvitation(preview, fixture, email, 1)).toBe(true);
  expect(expectedInvitation(preview, fixture, updatedEmail, 1)).toBe(false);
  expect(expectedInvitation(preview, fixture, email, 2)).toBe(false);
  expect(
    expectedInvitation(
      { ...preview, effects: [...preview.effects, "Copy another recipient."] },
      fixture,
      email,
      1,
    ),
  ).toBe(false);
  expect(
    expectedInvitation(
      { ...preview, input: { ...preview.input, requestId: "another request" } },
      fixture,
      email,
      1,
    ),
  ).toBe(false);
});

it.each([
  { changes: {} },
  { deliveryMode: "simulated" },
  { input: { ...preview.input, workspaceSlug: "another-workspace" } },
  { input: { ...preview.input, notify: true } },
] satisfies Partial<AssistantPreview>[])(
  "refuses an invitation preview with unexpected details %j",
  (extra) => {
    expect(expectedInvitation({ ...preview, ...extra }, fixture, email, 1)).toBe(false);
  },
);

const evidenceKey = "E3";

it.each([
  invitationConfirmation(updatedEmail, evidenceKey),
  ` \n${invitationConfirmation(`\`${updatedEmail}\``, evidenceKey).replace(" was sent", "\n  was sent")}  `,
  invitationConfirmation(`**${updatedEmail}**`, evidenceKey),
  `**${invitationConfirmation(updatedEmail, evidenceKey)}**`,
])("accepts presentation variations for the exact invitation reply", (text) => {
  expect(matchesInvitationReply(text, updatedEmail, evidenceKey)).toBe(true);
});

it.each([
  invitationConfirmation(email, evidenceKey),
  invitationConfirmation(`${updatedEmail} and ${email}`, evidenceKey),
  invitationConfirmation(`other-${updatedEmail}`, evidenceKey),
  invitationConfirmation(updatedEmail, "E4"),
  invitationConfirmation(updatedEmail, evidenceKey).replace(` [${evidenceKey}]`, ""),
  invitationConfirmation(updatedEmail, evidenceKey).replace("was sent", "was not sent"),
])("rejects misleading or uncited invitation replies", (text) => {
  expect(matchesInvitationReply(text, updatedEmail, evidenceKey)).toBe(false);
});
