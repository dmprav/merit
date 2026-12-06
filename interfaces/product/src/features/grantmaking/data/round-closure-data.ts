import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import type { EndedRoundClosure } from "@merit/grantmaking-web/contracts/pages";

import { roundClosureOptions } from "./queries";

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
  const { data, isError, refetch } = useQuery({
    ...roundClosureOptions(workspaceSlug, publicId),
    enabled: ended,
  });

  return useMemo(() => {
    if (!ended) {
      return undefined;
    }
    if (data) {
      return data.status === "ok" ? { state: "ok", summary: data.summary } : undefined;
    }
    return isError ? { state: "failed", retry: () => void refetch() } : { state: "loading" };
  }, [ended, data, isError, refetch]);
};
