import { useHydrated, useRouter, type AnyRouter } from "@tanstack/react-router";
import { useCallback } from "react";

import type { DemoState } from "./contracts";
import { useDemoEntry } from "./controllers/use-demo-entry";
import { startDemoData } from "./data/demo";
import { demoEntryLocation } from "./demo-guide-location";
import { DemoEntryView } from "./views/demo-entry";

export const enterDemo = (
  router: Pick<AnyRouter, "buildLocation">,
  state: Extract<DemoState, { status: "ready" }>,
  guided = false,
) => {
  // A full navigation discards the anonymous/pre-reset query cache and mounted drafts.
  window.location.replace(router.buildLocation(demoEntryLocation(state, guided)).href);
};

export const DemoEntry = ({
  initial,
  guided = false,
}: {
  initial: DemoState;
  guided?: boolean;
}) => {
  const hydrated = useHydrated();
  const router = useRouter();
  const enter = useCallback(
    (state: Extract<DemoState, { status: "ready" }>, guidance: boolean) =>
      enterDemo(router, state, guidance),
    [router],
  );
  const state = useDemoEntry(initial, startDemoData, enter, guided);
  return <DemoEntryView {...state} hydrated={hydrated} />;
};
