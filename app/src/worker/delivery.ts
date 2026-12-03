import type { DatabaseRunner } from "@merit/db";
import { renderReviewerEmail } from "@merit/emails/reviewer";
import type { InvitationMessage } from "@merit/organizations/api";
import { productLinks } from "@merit/product/links";
import type { ReviewerMessage } from "@merit/reviews/api";

import type { EmailSender } from "../server/email/email-delivery.server";
import { sendInvitationEmail } from "../server/email/invitation-email.server";

type DeliveryDependencies = {
  database: DatabaseRunner;
  invitationOrigin: string;
  sendEmail: EmailSender;
};

export const reviewerMessageDelivery = ({
  database,
  invitationOrigin,
  sendEmail,
}: DeliveryDependencies) => ({
  database,
  reviewerUrl: (slug: string, id: string) =>
    new URL(productLinks.review(slug, id), invitationOrigin).href,
  managerUrl: (slug: string, id: string) =>
    new URL(productLinks.application(slug, id, { tab: "reviews" }), invitationOrigin).href,
  send: async (message: ReviewerMessage) =>
    sendEmail({ id: message.id, to: message.to, ...(await renderReviewerEmail(message)) }),
});

export const organizationInvitationDelivery = ({
  database,
  invitationOrigin,
  sendEmail,
}: DeliveryDependencies) => ({
  database,
  invitationUrl: (token: string) => new URL(productLinks.invitation(token), invitationOrigin).href,
  sendInvitation: (message: InvitationMessage) => sendInvitationEmail(message, sendEmail),
});
