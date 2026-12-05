import type {
  ApplicationDestination,
  DemoGuideDestination,
  RoundDestination,
} from "@merit/grantmaking/api";

import type { DemoState } from "./contracts";

const applicationLocation = (workspaceSlug: string, destination: ApplicationDestination) => ({
  to: "/app/$workspaceSlug/applications/$applicationRef" as const,
  params: { workspaceSlug, applicationRef: destination.applicationRef },
  search: { tab: destination.tab },
});

const roundLocation = (workspaceSlug: string, destination: RoundDestination) => ({
  to: "/app/$workspaceSlug/rounds/$roundRef" as const,
  params: { workspaceSlug, roundRef: destination.roundRef },
  search: { section: destination.section },
});

/** The page a demo guide chapter opens. */
export const demoGuideLocation = (workspaceSlug: string, destination: DemoGuideDestination) =>
  destination.kind === "application"
    ? applicationLocation(workspaceSlug, destination)
    : roundLocation(workspaceSlug, destination);

/**
 * Where a ready demo opens: guided entry opens the first chapter with the guide showing, and
 * otherwise, or when that chapter's record is missing, the workspace's funding rounds.
 */
export const demoEntryLocation = (
  state: Extract<DemoState, { status: "ready" }>,
  guided: boolean,
) => {
  const destination = guided ? state.guide.chapters.whatChanged.destination : null;
  if (!destination) {
    return {
      to: "/app/$workspaceSlug/rounds" as const,
      params: { workspaceSlug: state.workspaceSlug },
    };
  }
  const location = applicationLocation(state.workspaceSlug, destination);
  return { ...location, search: { ...location.search, guide: "workshop" as const } };
};
