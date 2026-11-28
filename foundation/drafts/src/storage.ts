import { liveQuery } from "dexie";

import { database } from "./database";
import { mergeDraftFields } from "./field-sync";
import { decodeDraft } from "./format";
import type { DraftRecovery, DraftWrite, DraftWriteResult } from "./persistence";
import type { DraftFormat, DraftValues } from "./types";

export const restoreDrafts = async <T>(
  scope: string,
  kind: string,
  format: DraftFormat<T>,
): Promise<DraftRecovery<T>> =>
  database.transaction("rw", database.scopes, database.drafts, async () => {
    let owner = await database.scopes.get(scope);
    if (!owner) {
      owner = {
        scope,
        epoch: crypto.randomUUID(),
      };
      await database.scopes.add(owner);
    }
    return readRecords(scope, kind, format, owner.epoch);
  });

const readRecords = async <T>(
  scope: string,
  kind: string,
  format: DraftFormat<T>,
  epoch: string,
): Promise<DraftRecovery<T>> => {
  const rows = await database.drafts.where("[scope+kind]").equals([scope, kind]).toArray();
  const drafts: DraftValues<T> = {};
  const tokens = new Map<string, string>();
  const incompatible = new Set<string>();
  for (const row of rows) {
    tokens.set(row.key, row.token);
    if (row.value === undefined) {
      continue;
    }
    try {
      drafts[row.key] = decodeDraft(row, format);
    } catch {
      incompatible.add(row.key);
    }
  }
  return { epoch, drafts, tokens, incompatible };
};

export const readCurrentDrafts = <T>(scope: string, kind: string, format: DraftFormat<T>) =>
  database.transaction("r", database.scopes, database.drafts, async () => {
    const owner = await database.scopes.get(scope);
    return owner ? readRecords(scope, kind, format, owner.epoch) : undefined;
  });

export const observeDrafts = <T>(
  read: () => Promise<DraftRecovery<T> | undefined>,
  receive: (current: DraftRecovery<T> | undefined) => void,
) => liveQuery(read).subscribe(receive);

export const writeDrafts = <T>(
  scope: string,
  kind: string,
  epoch: string | undefined,
  format: DraftFormat<T>,
  changes: DraftWrite[],
): Promise<DraftWriteResult> =>
  database.transaction("rw", database.scopes, database.drafts, async () => {
    const owner = await database.scopes.get(scope);
    if (!owner || owner.epoch !== epoch) {
      return { status: "cleared" } as const;
    }
    const tokens = new Map<string, string>();
    const conflicts = new Set<string>();
    for (const change of changes) {
      const current = await database.drafts.get([scope, kind, change.key]);
      let value = change.value;
      if ("previous" in change && current?.value !== undefined && value !== undefined) {
        // Merge inside the transaction so a write from another tab cannot interleave.
        const stored = decodeDraft(current, format);
        value = format.schema.parse(mergeDraftFields(change.previous, value, stored));
      } else if (current?.token !== change.token) {
        // Stale deletes preserve a newer recovery copy. Stale edits cannot revive a tombstone.
        if (!("previous" in change) && value !== undefined) {
          conflicts.add(change.key);
        }
        continue;
      }
      const token = crypto.randomUUID();
      // Tombstones prevent an older tab from recreating a draft after another tab clears it.
      await database.drafts.put({
        scope,
        kind,
        key: change.key,
        value,
        version: format.version,
        token,
      });
      tokens.set(change.key, token);
    }
    return { status: "saved", tokens, conflicts } as const;
  });

export const clearStoredDrafts = (scope?: string) =>
  database.transaction("rw", database.scopes, database.drafts, async () => {
    if (scope === undefined) {
      await database.drafts.clear();
      await database.scopes.clear();
      return;
    }
    await database.scopes.put({ scope, epoch: crypto.randomUUID() });
    await database.drafts.where("scope").equals(scope).delete();
  });
