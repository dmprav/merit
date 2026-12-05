import type { GrantmakingQueries } from "@merit/grantmaking/api";

export type GrantmakingOperations = GrantmakingQueries & {
  /** The absolute URL of a round or application record. */
  recordUrl: (workspaceSlug: string, kind: "application" | "round", id: string) => string;
};
