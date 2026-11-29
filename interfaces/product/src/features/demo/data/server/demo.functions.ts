import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { startDemoSession } from "./demo.server";

export const readDemo = createServerFn({ method: "GET" }).handler(({ context }) =>
  context.demo.read(),
);

export const startDemo = createServerFn({ method: "POST" })
  .validator(z.object({ fresh: z.boolean(), resetWorkspaceId: z.uuid().optional() }))
  .handler(({ context, data }) => startDemoSession(data, context));
