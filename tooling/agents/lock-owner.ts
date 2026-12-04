import { readFileSync } from "node:fs";

import { z } from "zod";

import type { ReclaimContext } from "./file-lock.ts";
import { parseProcessStat } from "./process-stat.ts";

const LOCK_WRITE_GRACE_MS = 1_000;
// A reclaim marker is itself a lock, so a dead reclaimer's marker is reclaimed one level deeper.
export const MAX_RECLAIM_DEPTH = 3;

export const lockMetadataSchema = z.object({
  pid: z.number().int().positive(),
  token: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  startTime: z.string().min(1).optional(),
});

type LockMetadata = z.infer<typeof lockMetadataSchema>;

export type LockOwner = Pick<LockMetadata, "pid" | "startTime">;

export const getErrnoCode = (error: unknown): string | undefined => {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
};

export const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return getErrnoCode(error) === "EPERM";
  }
};

export const readOptionalFile = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Combines boot ID and start ticks into one identity. A partial identity is never returned:
 * comparing `boot:ticks` against bare `ticks` would misclassify a live owner as a reused PID.
 */
export const combineProcessIdentity = (
  bootId: string | undefined,
  startTicks: string | undefined,
): string | undefined => (bootId && startTicks ? `${bootId}:${startTicks}` : undefined);

/**
 * Identifies a process instance by boot ID and kernel start time so a reused PID is not mistaken
 * for the lock owner. Returns undefined where `/proc` is unavailable, falling back to PID liveness.
 */
export const readProcessStartTime = (pid: number): string | undefined => {
  const stat = readOptionalFile(`/proc/${pid}/stat`);
  if (stat === undefined) {
    return undefined;
  }
  const startTicks = parseProcessStat(stat)?.startTicks;
  if (!startTicks) {
    return undefined;
  }
  return combineProcessIdentity(
    readOptionalFile("/proc/sys/kernel/random/boot_id")?.trim(),
    startTicks,
  );
};

export const sameFile = (
  left: { dev: number; ino: number },
  right: { dev: number; ino: number },
): boolean => left.dev === right.dev && left.ino === right.ino;

const parseLockMetadata = (raw: string): LockMetadata | undefined => {
  try {
    const parsed = lockMetadataSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

// ui:verify's output lock wrote only its PID before it moved onto this lock, and a checkout that
// still runs that version can hold the same directory.
const LEGACY_PID_LOCK_PATTERN = /^[1-9]\d*\n?$/;

/** Reads who holds a lock: its metadata, or the PID alone from an earlier ui:verify lock. */
export const parseLockOwner = (raw: string): LockOwner | undefined =>
  parseLockMetadata(raw) ??
  (LEGACY_PID_LOCK_PATTERN.test(raw) ? { pid: Number.parseInt(raw, 10) } : undefined);

export const isStaleLockContent = (
  raw: string,
  ageMs: number,
  context: Pick<ReclaimContext, "staleMs" | "isOwnerAlive">,
): boolean => {
  const owner = parseLockOwner(raw);
  if (owner) {
    // Never expire a lock solely by age while its owner process is still alive.
    return !context.isOwnerAlive(owner);
  }
  // Locks are published complete, so unreadable content is foreign or damaged; allow a short grace.
  return ageMs >= Math.min(context.staleMs, LOCK_WRITE_GRACE_MS);
};
