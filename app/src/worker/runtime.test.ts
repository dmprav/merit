import { randomBytes } from "node:crypto";

import { afterEach, expect, it, vi } from "vite-plus/test";

import * as emailDelivery from "../server/email/email-delivery.server";
import { readWorkerDatabaseUrl } from "../server/runtime-config.server";
import { createWorkerRuntime } from "./runtime";

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["WORKER_DATABASE_URL", "", "WORKER_DATABASE_URL is required."],
  ["APP_ORIGIN", "invalid", "APP_ORIGIN must be the public HTTPS origin."],
])("validates %s from the worker environment", (name, value, message) => {
  vi.stubEnv("DATABASE_URL", "postgres://localhost/ambient");
  vi.stubEnv("APP_ORIGIN", "https://ambient.example");
  vi.stubEnv("MERIT_LOCAL_PREVIEW", undefined);
  expect(() =>
    createWorkerRuntime({
      MERIT_LOCAL_WORKER: "1",
      WORKER_DATABASE_URL: "postgres://localhost/worker",
      APP_ORIGIN: "https://worker.example",
      [name]: value,
    }),
  ).toThrow(message);
});

it("requires the worker database login outside local development", () => {
  expect(() =>
    createWorkerRuntime({
      DATABASE_URL: "postgres://localhost/web",
      APP_ORIGIN: "https://worker.example",
      TEMPORAL_ADDRESS: "temporal.example:7233",
      TEMPORAL_PAYLOAD_KEY: randomBytes(32).toString("base64"),
    }),
  ).toThrow("WORKER_DATABASE_URL is required.");
});

it("requires a worker credential for custom local databases", () => {
  expect(() =>
    readWorkerDatabaseUrl({ DATABASE_URL: "postgres://localhost/custom" }, true),
  ).toThrow("WORKER_DATABASE_URL is required.");
  expect(readWorkerDatabaseUrl({}, true)).toBe(
    "postgres://merit_worker:merit@127.0.0.1:55432/merit",
  );
});

it("uses the production sender even when the worker inherits a local Mailpit URL", async () => {
  using createEmailSender = vi.spyOn(emailDelivery, "createEmailSender");
  const runtime = createWorkerRuntime({
    WORKER_DATABASE_URL: "postgres://localhost/worker",
    APP_ORIGIN: "https://worker.example",
    TEMPORAL_ADDRESS: "temporal.example:7233",
    TEMPORAL_PAYLOAD_KEY: randomBytes(32).toString("base64"),
    INVITATION_TOKEN_KEY: randomBytes(32).toString("base64"),
    EMAIL_FROM: "invitations@merit.example",
    RESEND_API_KEY: "test-key",
    MAILPIT_URL: "http://127.0.0.1:8025",
  });
  try {
    expect(createEmailSender).toHaveBeenCalledExactlyOnceWith({
      from: "invitations@merit.example",
      resendKey: "test-key",
      mailpitUrl: undefined,
    });
  } finally {
    await runtime.close();
  }
});

it("refuses to start a deployed worker without INVITATION_TOKEN_KEY", () => {
  vi.stubEnv("MERIT_LOCAL_PREVIEW", undefined);
  expect(() =>
    createWorkerRuntime({
      TEMPORAL_ADDRESS: "temporal.example:7233",
      TEMPORAL_PAYLOAD_KEY: randomBytes(32).toString("base64"),
      WORKER_DATABASE_URL: "postgres://localhost/worker",
      APP_ORIGIN: "https://worker.example",
    }),
  ).toThrow("INVITATION_TOKEN_KEY is required.");
});
