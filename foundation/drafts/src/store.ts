import { changedDraftFields } from "./field-sync";
import { draftLifetime } from "./persistence";
import type { DraftPersistence, DraftRecovery, DraftWrite, DraftWriteResult } from "./persistence";
import { sameDraftValue } from "./same-draft-value";
import type { DraftSnapshot, DraftStatus, DraftValues } from "./types";

type Lifecycle = "idle" | "restoring" | "ready" | "cleared";

type RecoveryState = {
  epoch?: string;
  tokens: Map<string, string>;
  failures: Map<string, "conflict" | "unavailable">;
  incompatible: Set<string>;
};

export class DraftStore<T> {
  private readonly persistence?: DraftPersistence<T>;
  private readonly initial: DraftSnapshot<T>;
  private snapshot: DraftSnapshot<T>;
  private lifecycle: Lifecycle;
  private observationFailed = false;
  private recovery: RecoveryState = {
    tokens: new Map(),
    failures: new Map(),
    incompatible: new Set(),
  };
  /** Discards that never reached storage, so the stored copy still holds the old writing. */
  private failedClears = new Map<string, DraftWrite>();
  // Preserve explicit field edits across retries, including a return to the starting value.
  private failedEdits = new Map<string, { previous: unknown; editedFields: Set<string> }>();
  // Only an explicitly seeded value is known to be reproducible from the saved record.
  private pristineSeeds = new Map<string, T>();
  private failedRemovals = new Set<string>();
  private pending = Promise.resolve();
  private pendingWrites = new Set<{ protectOnUnload: boolean }>();
  private listeners = new Set<() => void>();
  private keyRevisions = new Map<string, number>();
  private pendingResolutions = new Map<string, number>();

  constructor(persistence?: DraftPersistence<T>) {
    this.persistence = persistence;
    this.lifecycle = persistence ? "idle" : "ready";
    this.initial = {
      drafts: {},
      status: persistence ? "restoring" : "memory",
      ready: !persistence,
      storageUnavailable: false,
      conflicts: new Set(),
    };
    this.snapshot = this.initial;
  }

  getSnapshot = () => this.snapshot;
  getServerSnapshot = () => this.initial;
  whenIdle = () => this.pending;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private status(): DraftStatus {
    const { lifecycle, recovery } = this;
    if (lifecycle === "cleared") {
      return "cleared";
    }
    if (!this.persistence) {
      return "memory";
    }
    if (lifecycle !== "ready") {
      return "restoring";
    }
    if (this.pendingWrites.size) {
      return "saving";
    }
    if ([...recovery.failures.values()].includes("conflict")) {
      return "conflict";
    }
    return this.observationFailed || !recovery.epoch || recovery.failures.size
      ? "unavailable"
      : "saved";
  }

  private hasWriting(key: string, drafts = this.snapshot.drafts) {
    return drafts[key] !== undefined && !sameDraftValue(drafts[key], this.pristineSeeds.get(key));
  }

  shouldWarnBeforeUnload = () =>
    !this.isCleared() &&
    (this.snapshot.storageUnavailable ||
      this.failedRemovals.size > 0 ||
      Array.from(this.pendingWrites).some((write) => write.protectOnUnload));

  private publish(drafts = this.snapshot.drafts) {
    const status = this.status();
    const conflicts = new Set(
      [...this.recovery.failures.entries()]
        .filter(([, failure]) => failure === "conflict")
        .map(([key]) => key),
    );
    // Returning to the opening value after a local or observed edit is a write of its own.
    for (const [key, seed] of this.pristineSeeds) {
      if (!sameDraftValue(drafts[key], seed)) {
        this.pristineSeeds.delete(key);
      }
    }
    this.snapshot = {
      drafts,
      status,
      ready: status !== "restoring",
      storageUnavailable:
        status !== "cleared" &&
        Array.from(this.recovery.failures.keys()).some((key) => this.hasWriting(key, drafts)),
      conflicts,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  start = (precedingWrites: Promise<void> = Promise.resolve()) => {
    if (this.lifecycle === "idle") {
      this.lifecycle = "restoring";
      this.pending = this.restore(precedingWrites);
    }
  };

  private isCleared() {
    return this.lifecycle === "cleared";
  }

  private async restore(precedingWrites: Promise<void>) {
    let drafts = this.snapshot.drafts;
    try {
      await precedingWrites;
      if (this.isCleared() || !this.persistence) {
        return;
      }
      const result = await this.persistence.restore();
      if (this.isCleared()) {
        return;
      }
      this.recovery = {
        epoch: result.epoch,
        tokens: result.tokens,
        incompatible: result.incompatible,
        failures: new Map([...result.incompatible].map((key) => [key, "unavailable"])),
      };
      drafts = result.drafts;
    } catch {
      // An absent epoch keeps failed restoration unavailable without blocking in-memory editing.
    }
    if (!this.isCleared()) {
      this.lifecycle = "ready";
      this.publish(drafts);
    }
  }

  noteObservationFailure = () => {
    this.observationFailed = true;
    if (!this.isCleared()) {
      this.publish();
    }
  };

  observe = (latest: DraftRecovery<T> | undefined) => {
    this.observationFailed = false;
    this.applyObservedDrafts(latest);
  };

  private applyObservedDrafts(latest: DraftRecovery<T> | undefined) {
    if (this.lifecycle !== "ready" || !this.recovery.epoch) {
      return;
    }
    if (!latest || latest.epoch !== this.recovery.epoch) {
      this.invalidate();
      return;
    }
    if (this.pendingWrites.size) {
      // The last queued write rereads storage to include updates received while input was pending.
      return;
    }
    const drafts = { ...latest.drafts };
    const tokens = new Map(latest.tokens);
    for (const key of latest.cleanClosures ?? []) {
      // A peer closed its pristine editor. Keep this tab’s open copy available to edit.
      if (
        this.snapshot.drafts[key] !== undefined &&
        draftLifetime(this.recovery.tokens.get(key)) === draftLifetime(tokens.get(key))
      ) {
        drafts[key] = this.snapshot.drafts[key];
      }
    }
    for (const key of this.recovery.failures.keys()) {
      // Keep both writing and token together when the person hasn't seen the stored value.
      drafts[key] = this.snapshot.drafts[key];
      const seen = this.recovery.tokens.get(key);
      if (seen === undefined) {
        tokens.delete(key);
      } else {
        tokens.set(key, seen);
      }
    }
    for (const key of latest.incompatible) {
      this.recovery.failures.set(key, "unavailable");
      drafts[key] = this.snapshot.drafts[key];
    }
    this.recovery.incompatible = latest.incompatible;
    this.recovery.tokens = tokens;
    this.publish(drafts);
  }

  update = (change: (previous: DraftValues<T>) => DraftValues<T>, pristine = false) => {
    if (this.isCleared()) {
      return;
    }
    if (this.lifecycle !== "ready") {
      throw new Error("Wait for draft restoration before editing");
    }
    const previous = this.snapshot.drafts;
    const next = change(previous);
    if (!this.persistence) {
      this.publish(next);
      return;
    }
    const keys = new Set([...Object.keys(previous), ...Object.keys(next), ...this.failedRemovals]);

    const isModified = (key: string) => !sameDraftValue(previous[key], next[key]);

    const modified = [...keys].filter(isModified);

    const canRetryUnchanged = (key: string) =>
      !this.pendingResolutions.has(key) &&
      (modified.length === 0
        ? this.recovery.failures.has(key)
        : this.recovery.failures.get(key) === "unavailable");

    const retried = [...keys].filter((key) => !isModified(key) && canRetryUnchanged(key));
    if (pristine) {
      for (const key of modified) {
        const seed = next[key];
        if (seed !== undefined) {
          this.pristineSeeds.set(key, seed);
        }
      }
    }
    const syncFields = this.persistence.readCurrent && this.recovery.epoch;
    const changes = [...modified, ...retried].map((key) =>
      syncFields && this.recovery.failures.get(key) !== "conflict"
        ? {
            key,
            value: next[key],
            previous: previous[key],
            cleanClose: pristine && next[key] === undefined,
          }
        : { key, value: next[key] },
    );
    if (!changes.length) {
      return;
    }
    for (const { key } of changes) {
      this.keyRevisions.set(key, (this.keyRevisions.get(key) ?? 0) + 1);
    }
    // A pending explicit deletion can otherwise leave a discarded or saved draft on disk.
    const protectOnUnload = changes.some(({ key, value }) =>
      value === undefined ? !pristine : this.hasWriting(key, next),
    );
    const removals = pristine ? [] : modified.filter((key) => next[key] === undefined);
    void this.enqueue(protectOnUnload, () => this.persist(changes, removals));
    this.publish(next);
  };

  private async recoverStorage(persistence: DraftPersistence<T>) {
    if (this.recovery.epoch) {
      return;
    }
    const result = await persistence.restore();
    if (this.isCleared()) {
      return;
    }
    this.recovery.epoch = result.epoch;
    // Never adopt a write token for content the person did not see before editing.
    this.publish({ ...result.drafts, ...this.snapshot.drafts });
  }

  private acceptWrite(changes: DraftWrite[], result: DraftWriteResult) {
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
          this.failedRemovals.add(change.key);
        }
        continue;
      }
      failures.delete(change.key);
      this.failedRemovals.delete(change.key);
      this.failedEdits.delete(change.key);
      this.failedClears.delete(change.key);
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

  private async persist(changes: DraftWrite[], removals: string[]) {
    if (this.isCleared() || !this.persistence) {
      return;
    }
    try {
      await this.recoverStorage(this.persistence);
      if (this.isCleared()) {
        return;
      }
      const writable = changes.filter(
        (change) =>
          !this.recovery.incompatible.has(change.key) ||
          change.value === undefined ||
          "previous" in change,
      );
      await this.retryFailedClears(this.persistence, writable);
      if (this.isCleared()) {
        return;
      }
      const result = await this.persistence.write(
        this.recovery.epoch,
        writable.map((change) => this.writeWithToken(change)),
      );
      if (!this.isCleared()) {
        this.acceptWrite(writable, result);
      }
    } catch {
      if (!this.isCleared()) {
        for (const key of removals) {
          this.failedRemovals.add(key);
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

  private enqueue(protectOnUnload: boolean, write: () => Promise<void>) {
    const pending = { protectOnUnload };
    this.pendingWrites.add(pending);
    this.pending = this.pending.then(async () => {
      try {
        await write();
      } finally {
        this.pendingWrites.delete(pending);
        await this.finishWrite();
      }
    });
    return this.pending;
  }

  private async finishWrite() {
    if (this.lifecycle !== "ready") {
      return;
    }
    // The local write has settled even if reading peer changes takes longer.
    this.publish();
    if (!this.pendingWrites.size && this.persistence?.readCurrent) {
      try {
        const beforeRead = this.snapshot;
        const latest = await this.persistence.readCurrent();
        // A live observation or a new edit may have already published a more recent snapshot.
        if (this.snapshot === beforeRead) {
          this.applyObservedDrafts(latest);
        }
      } catch {
        // Persistence handles write failures; a later observation can retry this refresh.
      }
    }
  }

  resolveConflict = (key: string, choice: "keep" | "use_stored"): Promise<void> => {
    if (this.isCleared() || this.lifecycle !== "ready" || !this.persistence) {
      return Promise.resolve();
    }
    const revision = this.keyRevisions.get(key) ?? 0;
    this.pendingResolutions.set(key, (this.pendingResolutions.get(key) ?? 0) + 1);
    const resolution = this.enqueue(this.hasWriting(key), () =>
      this.applyConflictResolution(key, choice, revision),
    );
    this.publish();
    return resolution;
  };

  private async commitConflictChoice(
    persistence: DraftPersistence<T>,
    key: string,
    choice: "keep" | "use_stored",
    latest: DraftRecovery<T>,
    revision: number,
  ) {
    if ((this.keyRevisions.get(key) ?? 0) !== revision) {
      return;
    }
    const latestToken = latest.tokens.get(key);
    if (latestToken === undefined) {
      this.recovery.tokens.delete(key);
    } else {
      this.recovery.tokens.set(key, latestToken);
    }
    this.recovery.failures.delete(key);
    this.recovery.incompatible.delete(key);
    if (choice === "use_stored") {
      if (latest.incompatible.has(key)) {
        this.recovery.incompatible.add(key);
        this.recovery.failures.set(key, "unavailable");
      } else {
        this.failedEdits.delete(key);
        this.failedRemovals.delete(key);
        this.failedClears.delete(key);
        this.publish({ ...this.snapshot.drafts, [key]: latest.drafts[key] });
      }
      return;
    }
    const currentValue = this.snapshot.drafts[key];
    const result = await persistence.write(this.recovery.epoch, [
      { key, value: currentValue, token: latestToken },
    ]);
    if (!this.isCleared()) {
      this.acceptWrite([{ key, value: currentValue }], result);
    }
  }

  private async applyConflictResolution(
    key: string,
    choice: "keep" | "use_stored",
    revision: number,
  ) {
    if (this.isCleared() || !this.persistence) {
      return;
    }
    try {
      const latest = await this.persistence.restore();
      if (this.isCleared()) {
        return;
      }
      if (this.recovery.epoch && latest.epoch !== this.recovery.epoch) {
        this.invalidate();
        return;
      }
      this.recovery.epoch ??= latest.epoch;
      await this.commitConflictChoice(this.persistence, key, choice, latest, revision);
    } catch {
      if (!this.isCleared()) {
        this.recovery.failures.set(key, "unavailable");
      }
    } finally {
      const remaining = (this.pendingResolutions.get(key) ?? 1) - 1;
      if (remaining > 0) {
        this.pendingResolutions.set(key, remaining);
      } else {
        this.pendingResolutions.delete(key);
      }
    }
  }

  invalidate = () => {
    this.lifecycle = "cleared";
    this.publish({});
  };

  noteScopeEpoch = (epoch: string | undefined) => {
    const recovered = this.observationFailed;
    this.observationFailed = false;
    if (this.lifecycle !== "ready" || !this.recovery.epoch) {
      return;
    }
    if (epoch !== this.recovery.epoch) {
      this.invalidate();
    } else if (recovered) {
      this.publish();
    }
  };
}
