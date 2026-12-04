import { changedDraftFields } from "./field-sync";
import type { DraftPersistence, DraftWrite, DraftWriteResult } from "./persistence";

export type DraftRecoveryState = {
  epoch?: string;
  tokens: Map<string, string>;
  failures: Map<string, "conflict" | "unavailable">;
  incompatible: Set<string>;
};

/** Tracks writes and discards that must be reconciled with the next stored copy. */
export class DraftWriteRecovery<T> {
  private readonly recovery: DraftRecoveryState;
  private readonly isCleared: () => boolean;
  private readonly invalidate: () => void;
  /** Discards that never reached storage, so the stored copy still holds the old writing. */
  private failedClears = new Map<string, DraftWrite>();
  // Preserve explicit field edits across retries, including a return to the starting value.
  private failedEdits = new Map<string, { previous: unknown; editedFields: Set<string> }>();
  private readonly removals = new Set<string>();

  constructor(recovery: DraftRecoveryState, isCleared: () => boolean, invalidate: () => void) {
    this.recovery = recovery;
    this.isCleared = isCleared;
    this.invalidate = invalidate;
  }

  get failedRemovals(): ReadonlySet<string> {
    return this.removals;
  }

  clearFailure(key: string) {
    this.removals.delete(key);
    this.failedEdits.delete(key);
    this.failedClears.delete(key);
  }

  acceptWrite(changes: DraftWrite[], result: DraftWriteResult) {
    if (result.status === "cleared") {
      this.invalidate();
      return;
    }
    const { failures, incompatible, tokens } = this.recovery;
    for (const change of changes) {
      if (result.incompatible?.has(change.key)) {
        incompatible.add(change.key);
        this.retainFailedWrites([change]);
        if (change.value === undefined && !change.cleanClose) {
          this.removals.add(change.key);
        }
        continue;
      }
      failures.delete(change.key);
      this.clearFailure(change.key);
      if (change.value === undefined) {
        incompatible.delete(change.key);
      }
    }
    for (const [key, token] of result.tokens) {
      tokens.set(key, token);
    }
    for (const key of result.conflicts) {
      failures.set(key, "conflict");
    }
  }

  async persist(
    persistence: DraftPersistence<T>,
    recoverStorage: () => Promise<void>,
    changes: DraftWrite[],
    removals: string[],
  ) {
    if (this.isCleared()) {
      return;
    }
    try {
      await recoverStorage();
      if (this.isCleared()) {
        return;
      }
      const writable = changes.filter(
        (change) =>
          !this.recovery.incompatible.has(change.key) ||
          change.value === undefined ||
          "previous" in change,
      );
      await this.retryFailedClears(persistence, writable);
      if (this.isCleared()) {
        return;
      }
      const result = await persistence.write(
        this.recovery.epoch,
        writable.map((change) => this.writeWithToken(change)),
      );
      if (!this.isCleared()) {
        this.acceptWrite(writable, result);
      }
    } catch {
      if (!this.isCleared()) {
        for (const key of removals) {
          this.removals.add(key);
        }
        this.retainFailedWrites(changes);
      }
    }
  }

  // A later write for the key must not land on the stored copy the person discarded, so
  // the discard goes first with its original baseline. Storage then judges the write
  // that follows exactly as it judges one after any other discard, including when another
  // tab replaced or closed the record in the meantime. A discard that is itself the next
  // write is substituted for the queued one in writeWithToken instead.
  private async retryFailedClears(persistence: DraftPersistence<T>, changes: DraftWrite[]) {
    const clears: DraftWrite[] = [];
    for (const { key, value } of changes) {
      const failedClear = value === undefined ? undefined : this.failedClears.get(key);
      if (failedClear) {
        clears.push({ ...failedClear, token: this.recovery.tokens.get(key) });
      }
    }
    if (!clears.length) {
      return;
    }
    const edits = new Map(clears.map(({ key }) => [key, this.failedEdits.get(key)]));
    const result = await persistence.write(this.recovery.epoch, clears);
    if (this.isCleared()) {
      return;
    }
    this.acceptWrite(clears, result);
    if (result.status !== "saved") {
      return;
    }
    for (const { key } of clears) {
      const pending = edits.get(key);
      if (pending) {
        // Edits typed after the discard have not been written yet. Whether the discard
        // committed or storage skipped it because another tab changed the record, they keep
        // their delta and the baseline the editor reopened on until a write that includes
        // them succeeds. The discarded copy's baseline belongs to the discard alone.
        this.failedEdits.set(key, pending);
      }
    }
  }

  private writeWithToken(change: DraftWrite): DraftWrite {
    const token = this.recovery.tokens.get(change.key);
    const failedClear = change.value === undefined ? this.failedClears.get(change.key) : undefined;
    if (failedClear) {
      // Same discard that retryFailedClears sends ahead of a later write.
      // A clean close that failed stays clean only if this discard is one too; an explicit
      // discard must still end the lifetime.
      return { ...failedClear, cleanClose: failedClear.cleanClose && change.cleanClose, token };
    }
    if (!this.failedEdits.has(change.key)) {
      return { ...change, token };
    }
    const edits = this.accumulateEdits(change);
    if (edits.previous === undefined) {
      // An unchanged first write has no field delta. Compare its token so a collision
      // preserves both the submitted writing in this tab and the unseen stored copy.
      return { key: change.key, value: change.value, token };
    }
    return { ...change, ...edits, token };
  }

  private accumulateEdits(change: DraftWrite) {
    const pending = this.failedEdits.get(change.key);
    const editedFields = new Set([
      ...(pending?.editedFields ?? []),
      ...changedDraftFields(change.previous, change.value),
    ]);
    // Once the user edits a field after a failed seed, its displayed value supplies
    // the baseline. An unchanged retry has no such evidence.
    const previous =
      pending && !editedFields.size ? pending.previous : (pending?.previous ?? change.previous);
    return { previous, editedFields };
  }

  private retainFailedWrites(changes: DraftWrite[]) {
    for (const change of changes) {
      const { key } = change;
      if (change.value === undefined) {
        // A discard that never reached storage must not leave its field baseline queued:
        // merging a later edit into the stored copy would bring the discarded writing back.
        // Keep the baseline the stored copy was last known to hold so the retry can clear it.
        const queued = this.failedClears.get(key);
        const pending = this.failedEdits.has(key) ? this.accumulateEdits(change) : undefined;
        this.failedClears.set(
          key,
          queued
            ? { ...queued, cleanClose: queued.cleanClose && change.cleanClose }
            : pending
              ? { ...change, previous: pending.previous }
              : change,
        );
        this.failedEdits.delete(key);
      } else if ("previous" in change) {
        this.failedEdits.set(key, this.accumulateEdits(change));
      }
      this.recovery.failures.set(key, "unavailable");
    }
  }
}
