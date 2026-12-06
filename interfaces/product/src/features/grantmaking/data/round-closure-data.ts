import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import type { EndedRoundClosure } from "@merit/grantmaking-web/contracts/pages";

import { roundClosureOptions } from "./queries";

const useClosureQuery = (workspaceSlug: string, publicId: string, ended: boolean) =>
  useQuery({ ...roundClosureOptions(workspaceSlug, publicId), enabled: ended });

type ClosureRead = ReturnType<typeof useClosureQuery>;

// A plain function, not a memo callback, so coverage can measure it once the hook is compiled.
const endedRoundClosure = (
  ended: boolean,
  data: ClosureRead["data"],
  isError: boolean,
  refetch: ClosureRead["refetch"],
): EndedRoundClosure | undefined => {
  if (!ended) {
    return undefined;
  }
  if (data) {
    return data.status === "ok" ? { state: "ok", summary: data.summary } : undefined;
  }
  return isError ? { state: "failed", retry: () => void refetch() } : { state: "loading" };
};

/**
 * An ended round's closing summary, kept under the workspace's grant-work key. Refreshes keep the
 * last summary visible, so a rebuilt round view neither reloads nor flashes. A denied read shows
 * no section.
 */
export const useEndedRoundClosure = (
  workspaceSlug: string,
  publicId: string,
  ended: boolean,
): EndedRoundClosure | undefined => {
  const { data, isError, refetch } = useClosureQuery(workspaceSlug, publicId, ended);
  return useMemo(
    () => endedRoundClosure(ended, data, isError, refetch),
    [ended, data, isError, refetch],
  );
};
