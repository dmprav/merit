import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import type { EndedRoundClosure } from "@merit/grantmaking-web/contracts/pages";

import { roundClosureOptions } from "./queries";

/**
 * An ended round's closing summary, read once under the workspace's grant-work key. Refetches keep
 * the summary visible, so a rebuilt round view neither reloads nor reads again.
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

  return useMemo(
    () =>
      ended
        ? {
            summary: data?.status === "ok" ? data.summary : undefined,
            failed: isError || (data !== undefined && data.status !== "ok"),
            retry: () => void refetch(),
          }
        : undefined,
    [ended, data, isError, refetch],
  );
};
