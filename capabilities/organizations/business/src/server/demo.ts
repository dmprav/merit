import { sha256Hex } from "@merit/crypto";
import type { Database, Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";

import {
  lockDemoUser,
  expireDemo,
  insertDemo,
  lockExpiredDemo,
  deleteDemo,
  consumeDemoEntry,
  removeOldDemoEntryLimits,
} from "./persistence/commands/demo";
import { currentDemo, expiredDemos, hasMembership, type Demo } from "./persistence/demo";
import { readScoped, writeScoped, writeWorkspace } from "./persistence/tenant";

const lifetime = 7 * 24 * 60 * 60 * 1000;

export const readDemoWorkspace = async (db: Database, actor: Actor) => {
  const workspace = await readScoped(db, { kind: "demo", userId: actor.userId }, (tx) =>
    currentDemo(tx, actor.userId),
  );
  return !workspace
    ? ({ status: "empty" } as const)
    : !workspace.demoExpiresAt || workspace.demoExpiresAt <= new Date()
      ? ({ status: "expired" } as const)
      : ({ status: "ready", workspace } as const);
};

/** The caller supplies capability-owned seed writes in this transaction. A reset
 * names the old workspace, so retrying it cannot reset its replacement. */
export const startDemoWorkspace = async (
  db: Database,
  actor: Actor,
  input: { fresh: boolean; resetWorkspaceId?: string },
  seedVersion: number,
  seed: (tx: Transaction, workspace: Demo, userId: string) => Promise<void>,
) => {
  const newId = crypto.randomUUID();
  return writeScoped(db, { kind: "demo", userId: actor.userId, newId }, async (tx) => {
    const user = await lockDemoUser(tx, actor.userId);
    if (!user?.active) {
      return { status: "unavailable" } as const;
    }

    const current = await currentDemo(tx, actor.userId);
    const activeWorkspace =
      current?.demoExpiresAt && current.demoExpiresAt > new Date() ? current : undefined;
    if (input.resetWorkspaceId && current?.id !== input.resetWorkspaceId) {
      return activeWorkspace
        ? ({ status: "ready", workspace: activeWorkspace } as const)
        : ({ status: "expired" } as const);
    }
    if (activeWorkspace && !input.resetWorkspaceId) {
      return { status: "ready", workspace: activeWorkspace } as const;
    }
    if (current && !activeWorkspace && !input.fresh) {
      return { status: "expired" } as const;
    }

    if (current) {
      await expireDemo(tx, current.id);
    }
    const workspace = await insertDemo(
      tx,
      newId,
      user.id,
      seedVersion,
      new Date(Date.now() + lifetime),
    );
    await writeWorkspace(tx, user.id, workspace.slug, (scoped) => seed(scoped, workspace, user.id));
    return { status: "ready", workspace } as const;
  });
};

/** Operator cleanup only. The runtime does not receive blanket audit DELETE privileges. */
export const removeExpiredDemos = async (
  db: Database,
  removeContent: (tx: Transaction, organizationId: string) => Promise<void>,
) => {
  await db.transaction((tx) => removeOldDemoEntryLimits(tx));
  const batchSize = 100;
  let count;
  do {
    const expired = await expiredDemos(db, batchSize);
    count = expired.length;
    for (const item of expired) {
      await db.transaction(async (tx) => {
        const workspace = await lockExpiredDemo(tx, item.id);
        if (!workspace) {
          return;
        }
        await removeContent(tx, workspace.id);
        await deleteDemo(tx, workspace.id);
      });
    }
  } while (count === batchSize);
};

export const allowDemoEntry = async (db: Database, networkAddress: string) => {
  const bucket = `${Math.floor(Date.now() / 3600000)}:${networkAddress}`;
  const hash = await sha256Hex(bucket);
  return db.transaction((tx) => consumeDemoEntry(tx, hash));
};

export const canRemoveGuest = async (db: Database, userId: string) =>
  !(await hasMembership(db, userId));
