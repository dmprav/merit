import { ensureInactiveUser } from "@merit/auth/server";
import type { Database, DatabaseRunner } from "@merit/db";
import { readDemoGuide } from "@merit/grantmaking/server";
import {
  demoGuideCandidates,
  exampleSeedVersion,
  fundingExampleAuthor,
  seedFundingExample,
} from "@merit/grantmaking/server/demo";
import type { Actor } from "@merit/identity";
import { startDemoWorkspace, allowDemoEntry } from "@merit/organizations/server/demo";

// A missing address denies entry when rate limiting is enabled.
export const checkDemoEntry = async (
  database: DatabaseRunner,
  networkAddress: string | undefined,
) => {
  if (!networkAddress) {
    return { status: "unavailable" } as const;
  }
  const allowed = await database((db) => allowDemoEntry(db, networkAddress));
  return allowed ? null : ({ status: "limited" } as const);
};

export const demoDestination = async (
  database: DatabaseRunner,
  workspace: { id: string; slug: string; demoExpiresAt: Date | null },
  actor: Actor,
) => {
  if (!workspace.demoExpiresAt) {
    throw new Error("Demo workspace is missing demoExpiresAt.");
  }
  const candidates = await demoGuideCandidates(workspace.id);
  const guide = await database((db) =>
    readDemoGuide(db, actor, { workspaceSlug: workspace.slug, candidates }),
  );
  return {
    status: "ready" as const,
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
    expiresAt: workspace.demoExpiresAt.toISOString(),
    guide,
  };
};

export const seedDemoWorkspace = (
  db: Database,
  actor: Actor,
  input: { fresh: boolean; resetWorkspaceId?: string },
) =>
  startDemoWorkspace(db, actor, input, exampleSeedVersion, async (connection, workspace, userId) =>
    seedFundingExample(
      connection,
      workspace.id,
      userId,
      await ensureInactiveUser(connection, fundingExampleAuthor),
    ),
  );

export const createAccountDemoServices = (
  database: DatabaseRunner,
  networkAddress: string | undefined,
) => ({
  start: async (actor: Actor, input: { fresh: boolean }) => {
    const problem = await checkDemoEntry(database, networkAddress);
    if (problem) {
      return problem;
    }
    const result = await database((db) => seedDemoWorkspace(db, actor, input));
    if (result.status !== "ready") {
      return result;
    }
    // MCP keeps its own result: the records of the "What changed" and "Commit within budget" chapters.
    const { guide, ...ready } = await demoDestination(database, result.workspace, actor);
    const application = guide.chapters.whatChanged.destination;
    const round = guide.chapters.commitWithinBudget.destination;
    return {
      ...ready,
      ...(application ? { applicationRef: application.applicationRef } : {}),
      ...(round ? { roundRef: round.roundRef } : {}),
    };
  },
});
