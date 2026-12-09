import { useEffect, useState, type RefObject } from "react";

import type { useReview } from "../../../controllers/reviews/use-review";

type RequestFocus =
  | { requestId: string; kind: "saved" }
  | { requestId: string; kind: "conflict" | "refused"; trigger: HTMLButtonElement | null };

export const useRequestActionFocus = (
  { cancelRequest, pending, saving }: ReturnType<typeof useReview>,
  reviewHeading: RefObject<HTMLHeadingElement | null>,
) => {
  const [target, setTarget] = useState<RequestFocus | null>(null);
  const requestRemains = pending.some((request) => request.id === target?.requestId);

  // The refreshed list can unmount RequestActions before the command reports its outcome.
  useEffect(() => {
    if (!target || saving || (target.kind === "saved" && requestRemains)) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      setTarget(null);
      if (document.activeElement !== document.body) {
        return;
      }
      if (!requestRemains && target.kind !== "refused") {
        reviewHeading.current?.focus();
      } else if (
        target.kind !== "saved" &&
        target.trigger?.isConnected &&
        !target.trigger.disabled
      ) {
        target.trigger.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [target, saving, requestRemains, reviewHeading]);

  const saved = (requestId: string) => setTarget({ requestId, kind: "saved" });

  const cancel = async (requestId: string, trigger: HTMLButtonElement | null) => {
    const failure = await cancelRequest(requestId);
    if (failure) {
      setTarget({
        requestId,
        kind: failure.status === "conflict" ? "conflict" : "refused",
        trigger,
      });
    } else {
      saved(requestId);
    }
  };

  return { cancel, replaced: saved };
};
