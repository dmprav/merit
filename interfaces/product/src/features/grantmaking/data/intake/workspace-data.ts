import type { QueryClient } from "@tanstack/react-query";

import type { IntakeState } from "@merit/applications-web/contracts";
import { createIntakeData } from "@merit/applications-web/data";
import { decodeApplicationDetail } from "@merit/grantmaking/api";
import { available } from "@merit/query";

import { grantWorkQueryKey } from "../../../../shared/grant-work-query-key";
import { applicationOptions } from "../queries";
import { selectContact } from "../server/applications/application-contact.functions";
import { readApplicationHistory } from "../server/history.functions";
import { editApplication } from "../server/intake/intake.functions";
import { applicationPdfUpload } from "./pdf-upload";

export const workspaceIntakeData = (
  client: QueryClient,
  workspaceSlug: string,
  publicId: string,
  state: IntakeState,
  kind?: "demo" | "standard",
) => {
  const application = applicationOptions(workspaceSlug, publicId);
  const data = createIntakeData(
    client,
    { workspaceSlug, publicId, state },
    {
      applicationScope: application.queryKey,
      grantWorkScope: grantWorkQueryKey(workspaceSlug),
      editApplication: (data) => editApplication({ data }),
      selectContact: (data) => selectContact({ data }),
    },
  );
  return {
    ...(kind
      ? { pdfUpload: applicationPdfUpload(workspaceSlug, kind, { applicationId: publicId }) }
      : {}),
    historySource: {
      queryKey: [...grantWorkQueryKey(workspaceSlug), publicId, "history", state.revision],
      read: async (after: string | undefined, signal: AbortSignal) => {
        const result = available(
          await readApplicationHistory({
            data: { workspaceSlug, applicationId: publicId, after },
            signal,
          }),
        );
        return result.status === "ok" ? result : null;
      },
    },
    ...data,
    refreshCurrent: async () => {
      await data.refreshCurrent();
      const latest = client.getQueryData(application.queryKey);
      return latest?.status === "ok"
        ? { application: decodeApplicationDetail(latest).application, state: latest.intake }
        : undefined;
    },
  };
};
