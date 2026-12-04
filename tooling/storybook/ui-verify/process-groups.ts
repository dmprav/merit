import type { ChildProcess } from "node:child_process";
import { readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import { getErrnoCode, isProcessAlive } from "../../agents/file-lock.ts";
import {
  readProcessStat,
  isProcessGroupMember,
  hasProcessExited,
  hasLiveThread,
} from "../../agents/process-stat.ts";

// By default a stopped process group gets this long to empty after SIGTERM, then after
// SIGKILL, and is checked this often meanwhile.
const PROCESS_EXIT_GRACE_MS = 5_000;
const PROCESS_KILL_WAIT_MS = 1_000;
const PROCESS_GROUP_POLL_INTERVAL_MS = 50;

/** What stopping a detached child's process group reads from the child. */
type StoppableChild = Pick<ChildProcess, "pid" | "exitCode" | "signalCode">;

/** Whether the group has any member, zombie or not; `EPERM` means one this process may not signal. */
const processGroupExists = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return getErrnoCode(error) === "EPERM";
  }
};

/** Lists `/proc`, or returns undefined when it cannot be listed. */
const listProcEntries = (): string[] | undefined => {
  try {
    return readdirSync("/proc");
  } catch {
    return undefined;
  }
};

/**
 * Whether the group has a member that has not exited, given that the group exists. A detached
 * child leads both its own group and its own session, and its descendants inherit both. On
 * Linux a member that has exited but whose new parent never reaps it, as an orphan in a
 * container without an init process can be, stays in the group as a zombie; it holds no ports
 * or pipes, so it does not count unless one of its threads still runs. A member whose entry
 * cannot be read, or a `/proc` that cannot be listed, counts as alive, so the group is still
 * signalled.
 */
const hasLiveGroupMember = (pgid: number): boolean => {
  if (process.platform !== "linux") {
    return true;
  }
  const entries = listProcEntries();
  if (entries === undefined) {
    return true;
  }
  return entries.some((entry) => {
    if (!/^\d+$/.test(entry)) {
      return false;
    }
    const reading = readProcessStat(entry);
    if (reading.kind !== "read") {
      return reading.kind === "unreadable";
    }
    return (
      isProcessGroupMember(reading.stat, pgid) &&
      (!hasProcessExited(reading.stat) || hasLiveThread(entry))
    );
  });
};

/**
 * The state of the group a detached child leads: `alive` with a member that has not exited,
 * `empty` with only exited members, or `gone` with none. Its pgid is the child's pid, and a pid
 * is not reused while any process, group, or session still bears it. So once the child has
 * exited, another process with its pid proves the group emptied and the pid was reassigned, and
 * the group's former pgid must not be signalled.
 */
type ChildGroupState = "alive" | "empty" | "gone" | "reassigned";

const readChildGroupState = (child: StoppableChild, pgid: number): ChildGroupState => {
  const childExited = child.exitCode !== null || child.signalCode !== null;
  if (childExited && isProcessAlive(pgid)) {
    return "reassigned";
  }
  if (!processGroupExists(pgid)) {
    return "gone";
  }
  return hasLiveGroupMember(pgid) ? "alive" : "empty";
};

/** Signals every process in the group; returns false when the group has no processes left. */
const signalProcessGroup = (pgid: number, signal: NodeJS.Signals): boolean => {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    if (getErrnoCode(error) === "ESRCH") {
      return false;
    }
    throw error;
  }
};

/**
 * Kills whatever is left of a group that still exists but has no member that has not exited.
 * Its exited members keep its pgid from being reassigned. A member forked after the `/proc`
 * listing is missing from it, but a group signal reaches every member, including one being
 * forked, and an exited member ignores it.
 */
const sweepEmptyGroup = (pgid: number): void => {
  signalProcessGroup(pgid, "SIGKILL");
};

/** Polls until the group is no longer alive, or the deadline passes. */
const waitForChildGroupExit = async (
  child: StoppableChild,
  pgid: number,
  timeoutMs: number,
): Promise<ChildGroupState> => {
  const deadline = Date.now() + timeoutMs;
  let state = readChildGroupState(child, pgid);
  while (state === "alive" && Date.now() < deadline) {
    await delay(PROCESS_GROUP_POLL_INTERVAL_MS);
    state = readChildGroupState(child, pgid);
  }
  return state;
};

/**
 * Children whose group no longer existed when they exited. A later stop never signals their
 * former pgid, so a pid reassigned between that exit and the stop cannot be mistaken for theirs.
 */
const groupsEmptiedAtLeaderExit = new WeakSet<StoppableChild>();

export const recordGroupEmptiedAtLeaderExit = (child: ChildProcess) => {
  child.once("exit", () => {
    const pgid = child.pid;
    if (pgid === undefined) {
      return;
    }
    try {
      // A swept group is recorded only by a stop that confirms the sweep ended it.
      const state = readChildGroupState(child, pgid);
      if (state === "empty") {
        sweepEmptyGroup(pgid);
      } else if (state === "gone") {
        groupsEmptiedAtLeaderExit.add(child);
      }
    } catch {
      // The group could not be read or swept, so a later stop signals it and reports why.
    }
  });
};

type StopProcessGroupOptions = {
  /** How long the group gets to exit after SIGTERM before SIGKILL. */
  graceMs?: number;
  /** How long the group gets to exit after SIGKILL before the stop rejects. */
  killWaitMs?: number;
};

/**
 * Stops the process group a detached child leads: SIGTERM, then SIGKILL after a grace period.
 * The child's own exit proves nothing about the group, because a descendant can outlive it and
 * keep servers and inherited pipes open, so this resolves only once the group has no member
 * left and rejects if one survives SIGKILL.
 */
export const stopProcessGroup = async (
  child: StoppableChild,
  {
    graceMs = PROCESS_EXIT_GRACE_MS,
    killWaitMs = PROCESS_KILL_WAIT_MS,
  }: StopProcessGroupOptions = {},
): Promise<void> => {
  const pgid = child.pid;
  if (pgid === undefined || groupsEmptiedAtLeaderExit.has(child)) {
    // The spawn failed, or the group was gone when its leader exited.
    return;
  }
  const stages: ReadonlyArray<[NodeJS.Signals, number]> = [
    ["SIGTERM", graceMs],
    ["SIGKILL", killWaitMs],
  ];
  for (const [signal, waitMs] of stages) {
    let state = readChildGroupState(child, pgid);
    if (state === "alive") {
      if (!signalProcessGroup(pgid, signal)) {
        return;
      }
      state = await waitForChildGroupExit(child, pgid, waitMs);
    }
    if (state === "empty") {
      // The sweep ends any member the scan missed; confirm it did before resolving.
      sweepEmptyGroup(pgid);
      state = await waitForChildGroupExit(child, pgid, killWaitMs);
    }
    if (state !== "alive") {
      return;
    }
  }
  throw new Error(`Process group ${pgid} was still running after SIGKILL.`);
};
