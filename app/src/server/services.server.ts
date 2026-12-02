import type { GrantOutcome, ServerAnalytics } from "@merit/analytics/server";
import {
  applicationPdfUploadAccess,
  createApplicationsService,
  discardStagedApplicationPdf,
  readManagerApplicationPdf,
  registerApplicationPdf,
} from "@merit/applications/server";
import {
  contactApplicationWork,
  roundHasApplications,
} from "@merit/applications/server/integrations";
import { createContactService } from "@merit/contacts/server";
import type { Database, DatabaseRunner } from "@merit/db";
import { confirmDecisionConditions, createDecisionsService } from "@merit/decisions/server";
import { applicationDecisionWork, roundCommitments } from "@merit/decisions/server/integrations";
import { renderReviewerEmail } from "@merit/emails/reviewer";
import type { RoundClosureService } from "@merit/grantmaking/api";
import {
  readClosureFacts,
  createGrantmakingService,
  createNavigationService,
} from "@merit/grantmaking/server";
import type { InvitationMessage } from "@merit/organizations/api";
import type { WorkspaceChangeObserver } from "@merit/organizations/domain";
import { createOrganizationService, type InvitationWork } from "@merit/organizations/server";
import { productLinks } from "@merit/product/links";
import { createRecommendationsService } from "@merit/recommendations/server";
import { applicationRecommendationWork } from "@merit/recommendations/server/integrations";
import type { ReviewerMessage } from "@merit/reviews/api";
import type { AiReviewer } from "@merit/reviews/domain";
import { createReviewService, readReviewerApplicationPdf } from "@merit/reviews/server";
import {
  createReviewerService,
  type AiReviewRunWork,
  type ReviewerDelivery,
  type ReviewerMessageWork,
} from "@merit/reviews/server";
import {
  closeOutstandingCaseReviews,
  applicationReviewWork,
  contactReviewWork,
  isCurrentAssessment,
  revokeMembershipReviews,
} from "@merit/reviews/server/integrations";
import { endRound, createRoundsService } from "@merit/rounds/server";
import { instrumentService } from "@merit/telemetry";
import { reportError } from "@merit/telemetry/errors";
import type { Keyring } from "@merit/workflows/encryption";
import type { OutcomeWait } from "@merit/workflows/outcome";

import type { EmailSender } from "./email-delivery.server";
import type { OrganizationIdentity } from "./identity.server";
import { sendInvitationEmail } from "./invitation-email.server";
import { readInvitationKey } from "./runtime-config.server";

type Dependencies = {
  invitationKey?: () => Keyring;
  database: <T>(operation: (db: Database) => Promise<T>) => Promise<T>;
  analytics?: ServerAnalytics;
  identity: OrganizationIdentity;
  networkAddress?: string;
  /**
   * Starts a reviewer message's delivery workflow after its record commits. It never rejects
   * and answers whether the work runs or ran.
   */
  startReviewerMessage: (work: ReviewerMessageWork) => Promise<boolean>;
  /** Starts an organization invitation's delivery workflow after it commits; it never rejects. */
  startOrganizationInvitation: (work: InvitationWork) => Promise<boolean>;
  /** How long a request waits for the first delivery outcome. */
  deliveryWait?: OutcomeWait;
  deferReviewerDelivery?: (delivery: ReviewerDelivery) => void;
  /** Absent when no model provider is configured on this server. */
  aiReviewProvider?: Pick<AiReviewer, "provider" | "model">;
  startReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
  stopReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
};

/** What the delivery activities, which run in the worker, need to send an email. */
type DeliveryDependencies = Pick<Dependencies, "database"> & {
  /** The origin of the links in emails, which only the worker needs. */
  invitationOrigin: string;
  sendEmail: EmailSender;
};

/** What the delivery activities, which run in the worker, need to send a reviewer message. */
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

const query =
  <Args extends unknown[], T>(
    database: DatabaseRunner,
    operation: (db: Database, ...args: Args) => Promise<T>,
  ) =>
  (...args: Args) =>
    database((db) => operation(db, ...args));

export const createPdfRepository = (database: DatabaseRunner) => ({
  uploadAccess: query(database, applicationPdfUploadAccess),
  register: query(database, registerApplicationPdf),
  discard: query(database, discardStagedApplicationPdf),
  forManager: query(database, readManagerApplicationPdf),
  forReviewer: query(database, readReviewerApplicationPdf),
});

type Observe = (event: GrantOutcome["event"]) => WorkspaceChangeObserver | undefined;

/** The services that carry grant work through its lifecycle, from rounds to committee decisions. */
const createGrantWorkServices = (
  database: Dependencies["database"],
  observe: Observe,
  aiReviewProvider: Dependencies["aiReviewProvider"],
) => ({
  grantmaking: instrumentService("grantmaking", {
    ...createGrantmakingService({ database, aiReviewProvider }),
    endRound: ((actor, input) =>
      database((db) =>
        endRound(db, actor, input, {
          readFacts: readClosureFacts,
          closeReviews: closeOutstandingCaseReviews,
        }),
      )) satisfies RoundClosureService["endRound"],
    confirmDecisionConditions: ((actor, input) =>
      database((db) =>
        confirmDecisionConditions(db, actor, input),
      )) satisfies RoundClosureService["confirmDecisionConditions"],
  }),
  rounds: instrumentService(
    "rounds",
    createRoundsService({
      database,
      roundHasApplications,
      roundCommitments,
      onCreated: observe("round_created"),
    }),
  ),
  applications: instrumentService(
    "applications",
    createApplicationsService({
      database,
      onCreated: observe("application_recorded"),
      work: {
        reviews: applicationReviewWork,
        recommendations: applicationRecommendationWork,
        decisions: applicationDecisionWork,
      },
    }),
  ),
  recommendations: instrumentService(
    "recommendations",
    createRecommendationsService({
      database,
      isCurrentAssessment,
      onSaved: observe("funding_recommendation_saved"),
    }),
  ),
  decisions: instrumentService(
    "decisions",
    createDecisionsService({ database, onSaved: observe("committee_decision_recorded") }),
  ),
});

/** What the delivery activities, which run in the worker, need to send an organization invitation. */
export const organizationInvitationDelivery = ({
  database,
  invitationOrigin,
  sendEmail,
}: DeliveryDependencies) => ({
  database,
  invitationUrl: (token: string) => new URL(productLinks.invitation(token), invitationOrigin).href,
  sendInvitation: (message: InvitationMessage) => sendInvitationEmail(message, sendEmail),
});

/** Telemetry sees the operation only: the cause of a failed read can carry record details. */
const reportOutcomeError = (operation: string) => () =>
  reportError(new Error("A delivery outcome could not be read."), {
    surface: "server",
    operation,
  });

const reportInvitationOutcomeError = reportOutcomeError("organization-invitation.outcome");
const reportReviewerOutcomeError = reportOutcomeError("reviewer-message.outcome");

/** Manager review commands, AI reviews and reviewer participation share one review capability. */
const createReviewServices = (
  {
    database,
    startReviewerMessage,
    deliveryWait,
    deferReviewerDelivery,
    aiReviewProvider,
    startReviewWork,
    stopReviewWork,
  }: Dependencies,
  observe: Observe,
) => ({
  reviews: instrumentService(
    "reviews",
    createReviewService({
      database,
      reviewer: aiReviewProvider,
      startReviewWork,
      stopReviewWork,
    }),
  ),
  reviewer: instrumentService(
    "reviewer",
    createReviewerService({
      database,
      start: startReviewerMessage,
      wait: deliveryWait,
      deferDelivery: deferReviewerDelivery,
      onOutcomeError: reportReviewerOutcomeError,
      onSubmitted: observe("assessment_submitted"),
    }),
  ),
});

export const createApplicationServices = (dependencies: Dependencies) => {
  const {
    invitationKey = readInvitationKey,
    database,
    analytics,
    identity,
    networkAddress,
    startOrganizationInvitation,
    deliveryWait,
    aiReviewProvider,
  } = dependencies;

  const observe: Observe = (event) =>
    analytics && ((workspace) => analytics.captureGrantOutcome({ event, ...workspace }));

  const grantWork = createGrantWorkServices(database, observe, aiReviewProvider);

  const navigation = instrumentService("navigation", createNavigationService({ database }));
  const contacts = instrumentService(
    "contacts",
    createContactService({
      database,
      grantWork: { applications: contactApplicationWork, reviews: contactReviewWork },
    }),
  );
  const organizations = instrumentService(
    "organizations",
    createOrganizationService({
      invitationKey,
      revokeReviewAccess: revokeMembershipReviews,
      database,
      ...identity,
      networkAddress,
      start: startOrganizationInvitation,
      wait: deliveryWait,
      onOutcomeError: reportInvitationOutcomeError,
    }),
  );

  return {
    ...grantWork,
    ...createReviewServices(dependencies, observe),
    navigation,
    contacts,
    organizations,
  };
};

/** The identity of surfaces that only read workspaces and members, never provision or invite. */
export const toolIdentity: OrganizationIdentity = {
  isOperator: async () => false,
  verifiedEmails: async () => [],
  displayName: async () => null,
};

/**
 * The operations the MCP and assistant tools run, selected from the application services.
 * `linkBase` is the URL that product links, such as a workspace home, resolve against.
 */
export const toolOperations = (
  services: ReturnType<typeof createApplicationServices>,
  { linkBase }: { linkBase: string },
) => ({
  rounds: services.rounds,
  applications: services.applications,
  reviews: services.reviews,
  reviewer: services.reviewer,
  recommendations: services.recommendations,
  decisions: services.decisions,
  grantmaking: {
    ...services.grantmaking,
    recordUrl: (workspaceSlug: string, kind: "application" | "round", id: string) =>
      new URL(
        kind === "round"
          ? productLinks.round(workspaceSlug, id)
          : productLinks.application(workspaceSlug, id),
        linkBase,
      ).href,
  },
  contacts: services.contacts,
  organizations: {
    workspacesPage: services.organizations.workspacesPage,
    membersPage: services.organizations.membersPage,
    workspaceHomeUrl: (workspace: Parameters<typeof productLinks.workspaceHome>[0]) =>
      new URL(productLinks.workspaceHome(workspace), linkBase).href,
  },
});
