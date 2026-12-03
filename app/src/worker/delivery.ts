import { ApplicationFailure, isCancellation } from "@temporalio/workflow";

import type { DatabaseRunner } from "@merit/db";
import { renderReviewerEmail } from "@merit/emails/reviewer";
import type { InvitationMessage } from "@merit/organizations/api";
import { productLinks } from "@merit/product/links";
import type { ReviewerMessage } from "@merit/reviews/api";
import { reportError } from "@merit/telemetry/errors";
import { withActivityTrace } from "@merit/telemetry/server";

import { EmailDeliveryError, type EmailSender } from "../server/email/email-delivery.server";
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
  send: async (message: ReviewerMessage) => {
    const content = await renderReviewerEmail(message).catch(() => {
      throw new EmailDeliveryError("Reviewer email rendering failed.", { kind: "rendering" });
    });
    await sendEmail({ id: message.id, to: message.to, ...content });
  },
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

/** Delivery errors cross the Temporal boundary with safe messages and explicit retry decisions. */
export const emailDeliveryActivity =
  <Work, Result>(operation: string, activity: (work: Work) => Promise<Result>) =>
  async (work: Work): Promise<Result> => {
    try {
      return await withActivityTrace(operation, undefined, () => activity(work));
    } catch (error) {
      if (isCancellation(error)) {
        throw error;
      }
      const deliveryError = error instanceof EmailDeliveryError ? error : undefined;
      const failure = deliveryError?.failure;
      const kind = failure?.kind ?? "unexpected";
      const message = deliveryError?.message ?? "Email delivery attempt failed.";
      const tags =
        failure && "provider" in failure
          ? { provider: failure.provider, status: "status" in failure ? failure.status : undefined }
          : undefined;
      reportError(new Error(message), {
        surface: "email",
        operation: `${operation}.${kind}`,
        tags,
      });
      throw ApplicationFailure.create({
        message,
        type: `EmailDelivery.${kind}`,
        nonRetryable: kind === "configuration",
      });
    }
  };
