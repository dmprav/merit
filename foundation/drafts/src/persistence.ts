import type { DraftValues } from "./types";

export type DraftRecovery<T> = {
  epoch: string;
  drafts: DraftValues<T>;
  tokens: Map<string, string>;
  incompatible: Set<string>;
  cleanClosures?: Set<string>;
};

export type DraftWrite = {
  key: string;
  value: unknown;
  previous?: unknown;
  editedFields?: Set<string>;
  token?: string;
  cleanClose?: boolean;
};

export type DraftWriteResult =
  | { status: "cleared" }
  | {
      status: "saved";
      tokens: Map<string, string>;
      conflicts: Set<string>;
      incompatible?: Set<string>;
    };

/** Bound to one scope, workflow, and payload format by the persistence adapter. */
export type DraftPersistence<T> = {
  /** Present for stores that apply individual field changes and follow other open editors. */
  readCurrent?: () => Promise<DraftRecovery<T> | undefined>;
  restore: () => Promise<DraftRecovery<T>>;
  /** Compare the epoch and record tokens atomically with committing the changes. */
  write: (epoch: string | undefined, changes: DraftWrite[]) => Promise<DraftWriteResult>;
};

export const draftLifetime = (token?: string) => token?.split(":")[0] ?? "initial";
