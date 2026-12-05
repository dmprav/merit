import type { Database } from "@merit/db";

import type { NavigationService } from "../api/navigation";
import type {
  ApplicationRecordQueries,
  GrantmakingPageQueries,
  GrantmakingQueries,
} from "../api/service";
import { changeNavigationPin } from "./commands/navigation";
import { listWorkspaceActivity } from "./queries/activity";
import { listWorkspaceApplications } from "./queries/application-overview";
import {
  getWorkingRevision,
  getReviewRequest,
  getAssessmentVersion,
  getWithdrawalReviews,
} from "./queries/application-records";
import { applicationAuditHistory, roundBudgetHistory } from "./queries/history";
import { readNavigationPins } from "./queries/navigation";
import { getFundingApplicationPage, getFundingRoundPage, listFundingRounds } from "./queries/pages";
import {
  listApplicationReviewSummaries,
  listContactApplications,
  listFundingRoundSummaries,
  getFundingRoundOverview,
  listFundingApplications,
  getFundingApplicationContext,
  getFundingRoundContent,
  getFundingApplicationContent,
  listFundingRoundHistory,
  listFundingApplicationHistory,
} from "./queries/reading";
import { searchWorkspace } from "./queries/workspace-search";

type Dependencies = {
  database: <T>(operation: (db: Database) => Promise<T>) => Promise<T>;
};

type QueryDependencies = Dependencies & {
  /** The provider and model AI reviews would use, or null when this server has none. */
  aiReviewProvider?: { provider: string; model: string } | null;
};

export const createNavigationService = ({ database }: Dependencies): NavigationService => ({
  read: (actor) => database((db) => readNavigationPins(db, actor)),
  change: (actor, input) => database((db) => changeNavigationPin(db, actor, input)),
});

export const createGrantmakingService = ({
  database,
  aiReviewProvider = null,
}: QueryDependencies) => ({
  applicationRecords: {
    readWorkingRevision: (actor, input) => database((db) => getWorkingRevision(db, actor, input)),
    readReviewRequest: (actor, input) => database((db) => getReviewRequest(db, actor, input)),
    readAssessmentVersion: (actor, input) =>
      database((db) => getAssessmentVersion(db, actor, input)),
    readWithdrawalReviews: (actor, input) =>
      database((db) => getWithdrawalReviews(db, actor, input)),
  } satisfies ApplicationRecordQueries,
  grantmakingPages: {
    applicationAuditHistory: (actor, input) =>
      database((db) => applicationAuditHistory(db, actor, input)),
    roundBudgetHistory: (actor, input) => database((db) => roundBudgetHistory(db, actor, input)),
    readApplicationPage: (actor, input) =>
      database((db) => getFundingApplicationPage(db, actor, input, aiReviewProvider)),
    readRoundPage: (actor, input) => database((db) => getFundingRoundPage(db, actor, input)),
    listWorkspaceApplications: (actor, input) =>
      database((db) => listWorkspaceApplications(db, actor, input)),
    listRounds: (actor, input) => database((db) => listFundingRounds(db, actor, input)),
  } satisfies GrantmakingPageQueries,
  grantmaking: {
    searchWorkspace: (actor, input) => database((db) => searchWorkspace(db, actor, input)),
    listWorkspaceActivity: (actor, input) =>
      database((db) => listWorkspaceActivity(db, actor, input)),
    listReviews: (actor, input) =>
      database((db) => listApplicationReviewSummaries(db, actor, input)),
    listContactApplications: (actor, input) =>
      database((db) => listContactApplications(db, actor, input)),
    listRoundSummaries: (actor, input) =>
      database((db) => listFundingRoundSummaries(db, actor, input)),
    readRound: (actor, input) => database((db) => getFundingRoundOverview(db, actor, input)),
    listApplications: (actor, input) => database((db) => listFundingApplications(db, actor, input)),
    readApplication: (actor, input) =>
      database((db) => getFundingApplicationContext(db, actor, input)),
    roundContent: (actor, input) => database((db) => getFundingRoundContent(db, actor, input)),
    applicationContent: (actor, input) =>
      database((db) => getFundingApplicationContent(db, actor, input)),
    roundHistory: (actor, input) => database((db) => listFundingRoundHistory(db, actor, input)),
    applicationHistory: (actor, input) =>
      database((db) => listFundingApplicationHistory(db, actor, input)),
  } satisfies GrantmakingQueries,
});
