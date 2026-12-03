import { createContext, useContext, useMemo, type SetStateAction } from "react";

import type { DraftFormat, DraftValues } from "../types";
import { useDrafts } from "./use-drafts";

type RecordDrafts<T> = {
  ready: boolean;
  drafts: DraftValues<T>;
  setDraft: (key: string, draft: SetStateAction<T | undefined>, pristine?: boolean) => void;
};

/** Expose each workflow's persisted draft records without reshaping them. */
export const createRecordDrafts = <T extends Record<string, unknown>>(
  kind: string,
  format: DraftFormat<T>,
) => {
  const DraftContext = createContext<RecordDrafts<T> | null>(null);

  const useDraftStore = (scope?: string) => {
    const { drafts, update, ready, status, storageUnavailable } = useDrafts(scope, kind, format);
    const value = useMemo<RecordDrafts<T>>(
      () => ({
        ready,
        drafts,
        setDraft: (key, draft, pristine) =>
          update(
            (current) => ({
              ...current,
              [key]: typeof draft === "function" ? draft(current[key]) : draft,
            }),
            pristine,
          ),
      }),
      [ready, drafts, update],
    );
    return { ready, status, unavailable: storageUnavailable, value };
  };

  const useRecordDrafts = () => {
    const value = useContext(DraftContext);
    if (!value) {
      throw new Error(`The ${kind} drafts provider is required`);
    }
    return value;
  };

  return { DraftContext, useDraftStore, useRecordDrafts };
};
