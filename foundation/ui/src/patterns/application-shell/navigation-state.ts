import { createContext, useEffect, useEffectEvent } from "react";

const compactQuery = "(max-width: 600px)";

export const subscribeViewport = (onChange: () => void) => {
  const media = window.matchMedia(compactQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

export const isCompactViewport = () => window.matchMedia(compactQuery).matches;

export const LocationKeyContext = createContext<string | undefined>(undefined);

/** Navigation owns focus once a closing popup's focus scope has restored its trigger. */
export const focusMainAfterRestore = () =>
  requestAnimationFrame(() => document.getElementById("main")?.focus({ preventScroll: true }));

/** Closes an open popup when the location changes, such as on browser Back or Forward. */
export const useCloseOnLocationChange = (
  locationKey: string | undefined,
  open: boolean,
  setOpen: (open: boolean) => void,
) => {
  const closeIfOpen = useEffectEvent(() => {
    if (open) {
      setOpen(false);
      focusMainAfterRestore();
    }
  });
  useEffect(() => closeIfOpen(), [locationKey]);
};
