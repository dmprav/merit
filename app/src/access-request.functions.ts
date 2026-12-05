import { createServerFn } from "@tanstack/react-start";

import { accessRequestInput } from "@merit/organizations/api";
import { reportError } from "@merit/telemetry/errors";

export const requestAccess = createServerFn({ method: "POST" })
  .validator(accessRequestInput)
  .handler(async ({ context, data }) => {
    try {
      return await context.accessRequests.requestAccess(data);
    } catch (error) {
      reportError(error, { surface: "server", operation: "accessRequest.save" });
      return { status: "unavailable" } as const;
    }
  });
