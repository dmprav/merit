import { ApplicationFailure } from "@temporalio/workflow";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { setErrorReporter } from "@merit/telemetry/errors";

import { emailDeliveryActivity } from "./delivery";

afterEach(() => setErrorReporter(null));

it("reports an unexpected activity failure once and only sends a safe failure to Temporal", async () => {
  const report = vi.fn();
  setErrorReporter(report);
  const send = emailDeliveryActivity("reviewerMessage.send", async (_id: string) => {
    throw new Error("private destination details");
  });

  const failure = await send("message-id").catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ApplicationFailure);
  expect(failure).toMatchObject({
    message: "Email delivery attempt failed.",
    type: "EmailDelivery.unexpected",
    nonRetryable: false,
  });
  expect(failure).toHaveProperty("cause", undefined);
  expect(report).toHaveBeenCalledExactlyOnceWith({
    surface: "email",
    operation: "reviewerMessage.send.unexpected",
    errorType: "Error",
  });
});
