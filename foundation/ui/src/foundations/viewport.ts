import { useCallback, useSyncExternalStore } from "react";

export const compactQuery = "(max-width: 600px)";
export const pushQuery = "(min-width: 1400px)";

export const matchesMedia = (query: string) => window.matchMedia(query).matches;

export const subscribeMediaQuery = (query: string, onChange: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

/** Whether the viewport matches a media query, re-rendering on change; false on the server. */
export const useMediaQuery = (query: string) => {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeMediaQuery(query, onChange),
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => matchesMedia(query),
    () => false,
  );
};
