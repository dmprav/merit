import { createServerFn } from "@tanstack/react-start";

import { loadAdminContext } from "./admin-context.server";

export const readAdminContext = createServerFn({ method: "GET" }).handler(({ context }) =>
  loadAdminContext(context),
);
