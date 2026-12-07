import type { GrantmakingQueries } from "@merit/grantmaking/api";

// oxlint-disable-next-line merit/max-contract-members -- The workspace catalog installs all grantmaking reads together and uses one URL builder for round and application results.
export type GrantmakingOperations = GrantmakingQueries & {
  /** The absolute URL of a round or application record. */
  recordUrl: (workspaceSlug: string, kind: "application" | "round", id: string) => string;
};
