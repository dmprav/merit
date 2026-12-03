import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
  type Register,
} from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";

import { webRequestMiddleware } from "./server/http/middleware";

const privateServerFunction = createMiddleware({ type: "function" }).server(({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

export const startInstance = createStart(() => ({
  functionMiddleware: [privateServerFunction],
  requestMiddleware: [
    createCsrfMiddleware<Register, undefined>({
      filter: (context) => context.handlerType === "serverFn",
      origin: (candidate, { context }) => candidate === context.appOrigin,
    }),
    webRequestMiddleware,
  ],
}));
