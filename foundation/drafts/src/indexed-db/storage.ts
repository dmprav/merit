import { liveQuery } from "dexie";

import { mergeDraftFields } from "../field-sync";
import { draftLifetime } from "../persistence";
import type { DraftRecovery, DraftWrite, DraftWriteResult } from "../persistence";
import type { DraftFormat, DraftValues } from "../types";
import { database, type StoredDraft } from "./database";
import { decodeDraft } from "./format";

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
  const cleanClosures = new Set<string>();
  for (const row of rows) {
    tokens.set(row.key, row.token);
    if (row.value === undefined) {
      if (row.cleanClose) {
        cleanClosures.add(row.key);
      }
      continue;
    }
    try {
      drafts[row.key] = decodeDraft(row, format);
    } catch {
      incompatible.add(row.key);
    }
  }
  return { epoch, drafts, tokens, incompatible, cleanClosures };
};

export const readCurrentDrafts = <T>(scope: string, kind: string, format: DraftFormat<T>) =>
  database.transaction("r", database.scopes, database.drafts, async () => {
    const owner = await database.scopes.get(scope);
    return owner ? readRecords(scope, kind, format, owner.epoch) : undefined;
  });

export const observeDrafts = <T>(
  read: () => Promise<DraftRecovery<T> | undefined>,
  receive: (current: DraftRecovery<T> | undefined) => void,
  error: () => void,
) => liveQuery(read).subscribe({ next: receive, error });

export const observeScopeEpoch = (
  scope: string,
  receive: (epoch: string | undefined) => void,
  error: () => void,
) =>
  liveQuery(async () => (await database.scopes.get(scope))?.epoch).subscribe({
    next: receive,
    error,
  });

/** Demo work for an account stays with that account. Other accounts do not. */
export const scopeBelongsToPrincipal = (scope: string, userId: string) =>
  scope === userId || scope.startsWith(`${userId}:demo:`);

// Live tokens keep their draft lifetime across edits. A hard deletion establishes the
// next lifetime. Pre-sync UUIDs are valid lifetime identifiers without a write suffix.

const nextToken = (current?: StoredDraft) =>
  draftLifetime(current?.token) + ":" + crypto.randomUUID();

const clearReviewedCopy = <T>(
  current: StoredDraft | undefined,
  change: DraftWrite,
  format: DraftFormat<T>,
  stored: T | undefined,
) => {
  if (current?.token !== change.token) {
    return "skip";
  }
  if (
    current?.value !== undefined &&
    (change.previous === undefined ||
      JSON.stringify(stored) !== JSON.stringify(format.schema.parse(change.previous)))
  ) {
    return "skip";
  }
  return {
    value: undefined,
    cleanClose: change.cleanClose,
    token: change.cleanClose ? nextToken(current) : crypto.randomUUID(),
  };
};

const writeReviewedToken = (
  current: StoredDraft | undefined,
  change: DraftWrite,
  syncFields?: boolean,
) => {
  if (current?.token !== change.token) {
    return change.value === undefined ? "skip" : "conflict";
  }
  const token = syncFields && change.value !== undefined ? nextToken(current) : crypto.randomUUID();
  return { value: change.value, token };
};

const clearUnreadableCopy = (current: StoredDraft, change: DraftWrite) =>
  change.value === undefined && !change.cleanClose
    ? writeReviewedToken(current, change)
    : "incompatible";

const mergeStoredFields = <T>(
  current: StoredDraft,
  stored: T,
  change: DraftWrite,
  format: DraftFormat<T>,
) => {
  if (draftLifetime(current.token) !== draftLifetime(change.token)) {
    return "skip";
  }
  const previous = change.previous === undefined ? undefined : format.schema.parse(change.previous);
  const merged = mergeDraftFields(
    previous,
    format.schema.parse(change.value),
    stored,
    current.mixedBasis,
    change.editedFields,
  );
  return {
    value: format.schema.parse(merged.value),
    mixedBasis: merged.mixedBasis,
    token: nextToken(current),
  };
};

const prepareWrite = <T>(
  current: StoredDraft | undefined,
  change: DraftWrite,
  format: DraftFormat<T>,
) => {
  let stored: T | undefined;
  // An unchanged synchronized seed may retry using only its token. Preserve unreadable writing there too.
  if (
    current?.value !== undefined &&
    ("previous" in change || (format.syncFields && change.value !== undefined))
  ) {
    try {
      stored = decodeDraft(current, format);
    } catch {
      return clearUnreadableCopy(current, change);
    }
  }
  if (!("previous" in change)) {
    return writeReviewedToken(current, change, format.syncFields);
  }
  if (change.value === undefined) {
    return clearReviewedCopy(current, change, format, stored);
  }
  if (current && stored !== undefined) {
    return mergeStoredFields(current, stored, change, format);
  }
  const sameLifetime = draftLifetime(current?.token) === draftLifetime(change.token);
  if (current?.cleanClose ? !sameLifetime : current?.token !== change.token) {
    return "skip";
  }
  return { value: change.value, token: nextToken(current) };
};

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
    const incompatible = new Set<string>();
    for (const change of changes) {
      const current = await database.drafts.get([scope, kind, change.key]);
      const write = prepareWrite(current, change, format);
      if (write === "conflict") {
        conflicts.add(change.key);
      } else if (write === "incompatible") {
        incompatible.add(change.key);
      }
      if (typeof write === "string") {
        continue;
      }
      await database.drafts.put({
        scope,
        kind,
        key: change.key,
        version: format.version,
        ...write,
      });
      tokens.set(change.key, write.token);
    }
    return { status: "saved", tokens, conflicts, incompatible } as const;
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

export const retainStoredDrafts = (userId: string, stillCurrent: () => boolean = () => true) =>
  database.transaction("rw", database.scopes, database.drafts, async () => {
    const keys = [
      ...(await database.scopes.toCollection().primaryKeys()),
      ...(await database.drafts.orderBy("scope").uniqueKeys()),
    ];
    if (!stillCurrent()) {
      throw new Error("Draft retention was superseded");
    }
    const scopes = new Set(keys.filter((key): key is string => typeof key === "string"));
    for (const scope of scopes) {
      if (scopeBelongsToPrincipal(scope, userId)) {
        continue;
      }
      await database.drafts.where("scope").equals(scope).delete();
      await database.scopes.delete(scope);
    }
  });
