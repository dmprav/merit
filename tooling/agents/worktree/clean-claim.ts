import { assertSafeManagedDatabaseName } from "../../scripts/local-postgres.ts";
import { currentCheckoutPath, assertCheckoutIdentity } from "./checkout-identity.ts";
import { type CleanClaim, cleanRefusal, isClaimOwnerAlive } from "./claims.ts";
import { type RepoGit, linkedCheckoutPaths } from "./git.ts";
import { databaseNameForSlug, defaultBranchForSlug } from "./naming.ts";
import {
  canonicalPath,
  isInsideDirectory,
  pathsOverlap,
  defaultWorktreePath,
  containsPath,
} from "./paths.ts";
import { type WorktreeRecord, type WorktreeRegistry, writeWorktreeRegistry } from "./registry.ts";

export type CleanTarget = CleanClaim & {
  slug: string;
  worktreePath: string;
  /** The registered record, whose checkout identity removal must still match. */
  identity: WorktreeRecord | undefined;
  branch: string;
  cleanupPolicy: NonNullable<WorktreeRecord["cleanupPolicy"]>;
};

export const assertNoNestedWorktrees = (
  normalizedPath: string,
  otherPaths: Iterable<string>,
): void => {
  for (const otherPath of otherPaths) {
    const otherCanonicalPath = canonicalPath(otherPath);
    if (isInsideDirectory(otherCanonicalPath, normalizedPath)) {
      throw new Error(
        `Refusing to remove "${normalizedPath}": it contains another worktree at "${otherCanonicalPath}". Move or remove that worktree first.`,
      );
    }
  }
};

/** A registered checkout's recorded path and, if it was moved with `git worktree move`, its current one. */
const registeredPaths = (record: WorktreeRecord): Set<string> =>
  new Set([canonicalPath(record.path), currentCheckoutPath(record) ?? canonicalPath(record.path)]);

/** Refuses an unrecorded slug whose default path matches or overlaps another registered checkout. */
const assertUnrecordedPathFree = (
  slug: string,
  normalizedPath: string,
  others: readonly WorktreeRecord[],
): void => {
  for (const other of others) {
    for (const otherPath of registeredPaths(other)) {
      if (pathsOverlap(normalizedPath, otherPath)) {
        throw new Error(
          `Refusing to clean unrecorded worktree "${slug}": default path "${normalizedPath}" overlaps registered worktree "${other.slug}" at "${otherPath}". Run \`vp run worktree:clean ${other.slug}\` instead.`,
        );
      }
    }
  }
};

/** Older interrupted cleanups could have originated in rollback. Their branch stays for inspection. */
const cleanupPolicyFor = (record: WorktreeRecord | undefined): CleanTarget["cleanupPolicy"] =>
  record?.cleanupPolicy ??
  (record?.status === "creating" || record?.status === "cleaning" ? "keep-branch" : "standard");

/** Checks what the clean may remove and marks the record `cleaning` so no other operation takes it. */
export const claimCleanup = (
  registry: WorktreeRegistry,
  { slug, git, cleanToken }: { slug: string; git: RepoGit; cleanToken: string },
): CleanTarget => {
  const record = registry.worktrees[slug];
  const refusal = cleanRefusal(slug, record, Boolean(record && isClaimOwnerAlive(record)));
  if (refusal) {
    throw new Error(refusal);
  }
  const worktreePath = record?.path ?? defaultWorktreePath(git.root, slug);
  const normalizedPath = canonicalPath(worktreePath);
  if (containsPath(normalizedPath, git.root)) {
    throw new Error(
      `Refusing to remove primary repository root or ancestor directory "${normalizedPath}".`,
    );
  }
  const others = Object.values(registry.worktrees).filter((other) => other.slug !== slug);
  if (!record) {
    assertUnrecordedPathFree(slug, normalizedPath, others);
  }
  assertNoNestedWorktrees(normalizedPath, [
    ...others.map((other) => other.path),
    ...linkedCheckoutPaths(git.worktrees(), git.root),
  ]);
  assertCheckoutIdentity(worktreePath, record);
  const databaseName = record?.databaseName ?? databaseNameForSlug(slug);
  assertSafeManagedDatabaseName(databaseName);

  const cleanupPolicy = cleanupPolicyFor(record);
  if (record) {
    registry.worktrees[slug] = {
      ...record,
      status: "cleaning",
      cleanupPolicy,
      cleanToken,
      ownerPid: process.pid,
    };
    writeWorktreeRegistry(git.root, registry);
  }
  return {
    slug,
    worktreePath,
    normalizedPath,
    identity: record,
    cleanupPolicy,
    branch: record?.branch ?? defaultBranchForSlug(slug),
    databaseName,
    databaseCreated: record?.databaseCreated ?? false,
    claimed: Boolean(record),
    cleanToken,
  };
};
