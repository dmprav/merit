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
import type { RoundClosureService } from "@merit/grantmaking/api";
import {
  readLockedRoundClosureFacts,
  readRoundClosure,
  createGrantmakingService,
  createNavigationService,
} from "@merit/grantmaking/server";
import type { WorkspaceChangeObserver } from "@merit/organizations/domain";
import {
  createOrganizationService,
  createOrganizationWorkspaceQueries,
  type InvitationWork,
} from "@merit/organizations/server";
import { productLinks } from "@merit/product/links";
import { createRecommendationsService } from "@merit/recommendations/server";
import { applicationRecommendationWork } from "@merit/recommendations/server/integrations";
import type { ManagerAssignmentService, ReviewerParticipationService } from "@merit/reviews/api";
import type { AiReviewer } from "@merit/reviews/domain";
import { createReviewService, readReviewerApplicationPdf } from "@merit/reviews/server";
import {
  createReviewerService,
  type AiReviewRunWork,
  type ReviewerMessageWork,
} from "@merit/reviews/server";
import {
  closeReviewsForRoundClosure,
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

import type { ApplicationRequestContext } from "../request-context";
import type { OrganizationIdentity } from "./identity.server";

export type GrantServiceDependencies = {
  database: DatabaseRunner;
  analytics?: ServerAnalytics;
  /**
   * Starts a reviewer message's delivery workflow after its record commits. It never rejects
   * and answers whether the work runs or ran.
   */
  startReviewerMessage: (work: ReviewerMessageWork) => Promise<boolean>;
  /** How long a request waits for the first delivery outcome. */
  deliveryWait?: OutcomeWait;
  /** Absent when no model provider is configured on this server. */
  aiReviewProvider?: Pick<AiReviewer, "provider" | "model">;
  startReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
  stopReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
};

type WebServiceDependencies = GrantServiceDependencies & {
  identity: OrganizationIdentity;
  networkAddress?: string;
  invitationKey: () => Keyring;
  /** Starts an organization invitation's delivery workflow after it commits; it never rejects. */
  startOrganizationInvitation: (work: InvitationWork) => Promise<boolean>;
};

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
  database: DatabaseRunner,
  observe: Observe,
  aiReviewProvider: GrantServiceDependencies["aiReviewProvider"],
) => {
  const { grantmaking, grantmakingPages, applicationRecords } = createGrantmakingService({
    database,
    aiReviewProvider,
  });
  return {
    grantmaking: instrumentService("grantmaking", grantmaking),
    grantmakingPages: instrumentService("grantmaking", grantmakingPages),
    applicationRecords: instrumentService("grantmaking", applicationRecords),
    roundClosure: instrumentService<RoundClosureService>("grantmaking", {
      readRoundClosure: query(database, readRoundClosure),
      endRound: (actor, input) =>
        database((db) =>
          endRound(db, actor, input, {
            readFacts: readLockedRoundClosureFacts,
            closeReviews: closeReviewsForRoundClosure,
          }),
        ),
      confirmDecisionConditions: (actor, input) =>
        database((db) => confirmDecisionConditions(db, actor, input)),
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
  };
};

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
    aiReviewProvider,
    startReviewWork,
    stopReviewWork,
  }: GrantServiceDependencies,
  observe: Observe,
  deferReviewerDelivery: boolean,
) => {
  const assignments = instrumentService(
    "reviewer",
    createReviewerService({
      database,
      start: startReviewerMessage,
      wait: deliveryWait,
      deferDelivery: deferReviewerDelivery,
      onOutcomeError: reportReviewerOutcomeError,
      onSubmitted: observe("assessment_submitted"),
    }),
  );
  const reviewer: ReviewerParticipationService = assignments;
  const managerAssignments: ManagerAssignmentService = assignments;
  return {
    reviews: instrumentService(
      "reviews",
      createReviewService({
        database,
        reviewer: aiReviewProvider,
        startReviewWork,
        stopReviewWork,
      }),
    ),
    reviewer,
    managerAssignments,
  };
};

export const createGrantServices = (
  dependencies: GrantServiceDependencies,
  { deferReviewerDelivery = false }: { deferReviewerDelivery?: boolean } = {},
) => {
  const { database, analytics, aiReviewProvider } = dependencies;

  const observe: Observe = (event) =>
    analytics && ((workspace) => analytics.captureGrantOutcome({ event, ...workspace }));

  return {
    ...createGrantWorkServices(database, observe, aiReviewProvider),
    ...createReviewServices(dependencies, observe, deferReviewerDelivery),
    contacts: instrumentService(
      "contacts",
      createContactService({
        database,
        grantWork: { applications: contactApplicationWork, reviews: contactReviewWork },
      }),
    ),
  };
};

export const createWebServices = ({
  invitationKey,
  identity,
  networkAddress,
  startOrganizationInvitation,
  ...grantDependencies
}: WebServiceDependencies): Omit<
  ApplicationRequestContext,
  "applicationPdfs" | "assistant" | "demo" | "secureCookies" | "currentIdentity"
> => {
  const organizations = instrumentService(
    "organizations",
    createOrganizationService({
      invitationKey,
      revokeReviewAccess: revokeMembershipReviews,
      database: grantDependencies.database,
      ...identity,
      networkAddress,
      start: startOrganizationInvitation,
      wait: grantDependencies.deliveryWait,
      onOutcomeError: reportInvitationOutcomeError,
    }),
  );
  return {
    ...createGrantServices(grantDependencies),
    navigation: instrumentService(
      "navigation",
      createNavigationService({ database: grantDependencies.database }),
    ),
    accessRequests: organizations,
    operatorAccessRequests: organizations,
    operatorOrganizations: organizations,
    invitationAcceptance: organizations,
    workspaceDiscovery: organizations,
    team: organizations,
  };
};

/**
 * The operations the MCP and assistant tools run with their own actor.
 * `linkBase` is the URL that product links, such as a workspace home, resolve against.
 */
export const createToolOperations = (
  dependencies: GrantServiceDependencies,
  { linkBase, deferReviewerDelivery }: { linkBase: string; deferReviewerDelivery?: boolean },
) => {
  const {
    grantmaking,
    grantmakingPages: _grantmakingPages,
    ...services
  } = createGrantServices(dependencies, { deferReviewerDelivery });
  return {
    ...services,
    grantmaking: {
      ...grantmaking,
      recordUrl: (workspaceSlug: string, kind: "application" | "round", id: string) =>
        new URL(
          kind === "round"
            ? productLinks.round(workspaceSlug, id)
            : productLinks.application(workspaceSlug, id),
          linkBase,
        ).href,
    },
    organizations: {
      ...instrumentService("organizations", createOrganizationWorkspaceQueries(dependencies)),
      workspaceHomeUrl: (workspace: Parameters<typeof productLinks.workspaceHome>[0]) =>
        new URL(productLinks.workspaceHome(workspace), linkBase).href,
    },
  };
};
