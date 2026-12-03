import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import * as emails from "@merit/emails/server";
import type { InvitationMessage } from "@merit/organizations/api";
import { productLinks } from "@merit/product/links";

import type { EmailSender } from "./email-delivery.server";
import { sendInvitationEmail } from "./invitation-email.server";

afterEach(() => vi.restoreAllMocks());

const message: InvitationMessage = {
  id: "invitation-id",
  to: "recipient@example.test",
  organizationName: "Alder Foundation",
  url: new URL(productLinks.invitation("private-token"), "https://merit.example").href,
  expiresAt: new Date("2026-11-16T12:00:00Z"),
  administration: "owner",
  role: "program_manager",
};

it(
  "sends the organization's invitation link in HTML and plain text with its recipient and retry identity",
  { timeout: 10_000 },
  async () => {
    const sendEmail = vi.fn<EmailSender>().mockResolvedValue(undefined);

    await sendInvitationEmail(message, sendEmail);

    expect(sendEmail).toHaveBeenCalledOnce();
    const call = sendEmail.mock.calls[0];
    assert.isDefined(call);
    const [sent] = call;

    expect(sent).toMatchObject({
      id: message.id,
      to: message.to,
      subject: "Join Alder Foundation on Merit",
    });
    expect(sent.html).toContain(`href="${message.url}"`);
    expect(sent.text).toContain(message.url);
  },
);

it("describes rendering failure safely and does not send incomplete content", async () => {
  vi.spyOn(emails, "renderInvitationEmail").mockRejectedValueOnce(new Error(message.url));
  const sendEmail = vi.fn<EmailSender>();

  const error = await sendInvitationEmail(message, sendEmail).catch((failure: unknown) => failure);
  expect(error).toMatchObject({
    message: "Invitation email rendering failed.",
    failure: { kind: "rendering" },
  });
  expect(error).not.toHaveProperty("cause");
  expect(sendEmail).not.toHaveBeenCalled();
});
