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

const activityLocation = (workspaceSlug: string) => ({
  to: "/app/$workspaceSlug/activity" as const,
  params: { workspaceSlug },
});

/** The page a demo guide chapter opens. */
export const demoGuideLocation = (workspaceSlug: string, destination: DemoGuideDestination) => {
  switch (destination.kind) {
    case "application":
      return applicationLocation(workspaceSlug, destination);
    case "round":
      return roundLocation(workspaceSlug, destination);
    case "activity":
      return activityLocation(workspaceSlug);
  }
};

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
