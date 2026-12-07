import { z } from "zod";

import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { workspaceSlugSchema } from "@merit/organizations/api";

import {
  demoGuideChapterIds,
  mapDemoGuideChapters,
  type DemoGuide,
  type DemoGuideCandidates,
  type DemoGuideDestination,
} from "../../api/demo-guide";
import { readDemoGuideRecords } from "../persistence/queries/demo-guide";
import { grantReadOr } from "./read";

const demoGuideInput = z.strictObject({ workspaceSlug: workspaceSlugSchema });

const confirmedGuide = (
  candidates: DemoGuideCandidates,
  records: {
    roundId: string | null;
    meetingDate: string | null;
    roundIds: string[];
    applicationIds: string[];
  } | null,
): DemoGuide => {
  // Activity needs no seeded record: it opens for anyone who can read the workspace.
  const exists = (destination: DemoGuideDestination) => {
    switch (destination.kind) {
      case "application":
        return records?.applicationIds.includes(destination.applicationRef) ?? false;
      case "round":
        return records?.roundIds.includes(destination.roundRef) ?? false;
      case "activity":
        return records !== null;
    }
  };

  return {
    roundRef: records?.roundId ?? null,
    meetingDate: records?.meetingDate ?? null,
    chapters: mapDemoGuideChapters<"chapter">((id) => {
      const { candidate, facts } = candidates.chapters[id];
      return { destination: exists(candidate) ? candidate : null, facts };
    }),
  };
};

/** The rounds and applications the chapters would open, for one bounded read. */
const candidateRecords = (candidates: DemoGuideCandidates) => {
  const destinations = demoGuideChapterIds.map((id) => candidates.chapters[id].candidate);
  return {
    roundIds: destinations.flatMap((candidate) =>
      candidate.kind === "round" ? [candidate.roundRef] : [],
    ),
    applicationIds: destinations.flatMap((candidate) =>
      candidate.kind === "application" ? [candidate.applicationRef] : [],
    ),
  };
};

/**
 * Confirms the guided demo's candidate records in the actor's workspace. A missing record, or a
 * workspace the actor can no longer work on, leaves that chapter without a destination.
 */
export const readDemoGuide = (
  db: Database,
  actor: Actor,
  { workspaceSlug, candidates }: { workspaceSlug: string; candidates: DemoGuideCandidates },
): Promise<DemoGuide> =>
  grantReadOr(
    db,
    actor,
    { workspaceSlug },
    {
      schema: demoGuideInput,
      run: async (tx, request) =>
        confirmedGuide(
          candidates,
          (await readDemoGuideRecords(tx, actor.userId, {
            workspaceSlug: request.workspaceSlug,
            roundId: candidates.roundId,
            ...candidateRecords(candidates),
          })) ?? null,
        ),
      onInvalid: () => confirmedGuide(candidates, null),
    },
  );
