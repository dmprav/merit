import { useCallback, useSyncExternalStore } from "react";

export const compactQuery = "(max-width: 600px)";
export const pushQuery = "(min-width: 1400px)";

/** Whether the viewport matches a media query, re-rendering on change; false on the server. */
export const useMediaQuery = (query: string) => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
};
