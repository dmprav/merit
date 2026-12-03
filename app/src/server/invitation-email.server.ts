import { renderInvitationEmail } from "@merit/emails/server";
import { defaultLocale } from "@merit/i18n/server";
import type { InvitationMessage } from "@merit/organizations/api";

import { EmailDeliveryError, type EmailSender } from "./email-delivery.server";

export const sendInvitationEmail = async (message: InvitationMessage, sendEmail: EmailSender) => {
  let content: Awaited<ReturnType<typeof renderInvitationEmail>>;
  try {
    content = await renderInvitationEmail(message, defaultLocale);
  } catch {
    throw new EmailDeliveryError("Invitation email rendering failed.", { kind: "rendering" });
  }

  await sendEmail({ id: message.id, to: message.to, ...content });
};
