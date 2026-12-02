import type { ComponentProps } from "react";

import { WorkspaceState } from "../components/workspace-state";
import { AppPage } from "./app-page";

/** Shows a page's loading, denied, or failed read inside the workspace shell. */
export const WorkspaceStatusPage = (props: ComponentProps<typeof WorkspaceState>) => (
  <AppPage centered breadcrumb={null}>
    <WorkspaceState {...props} />
  </AppPage>
);
