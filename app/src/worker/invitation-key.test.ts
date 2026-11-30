import { randomBytes } from "node:crypto";

import { afterEach, expect, it, vi } from "vite-plus/test";

import { reconcileOrganizationInvitations } from "@merit/organizations/server";

import { readInvitationKey } from "../server/runtime-config.server";
import { createWorkerRuntime } from "./runtime";

afterEach(() => vi.unstubAllEnvs());

const deployed = {
  TEMPORAL_ADDRESS: "temporal.example:7233",
  TEMPORAL_PAYLOAD_KEY: randomBytes(32).toString("base64"),
  DATABASE_URL: "postgres://localhost/worker",
  APP_ORIGIN: "https://worker.example",
  EMAIL_FROM: "invitations@worker.example",
  RESEND_API_KEY: "re_test",
};

it("refuses to start a deployed worker without INVITATION_TOKEN_KEY", () => {
  vi.stubEnv("MERIT_LOCAL_PREVIEW", undefined);
  expect(() => createWorkerRuntime(deployed)).toThrow("INVITATION_TOKEN_KEY is required.");
});

it("reports a missing invitation key as configuration, not as undecryptable data", async () => {
  vi.stubEnv("MERIT_LOCAL_PREVIEW", undefined);
  const result = reconcileOrganizationInvitations({
    database: async () => [{ invitationId: "invitation-1", ciphertext: "AAAA" }] as never,
    invitationKey: () => readInvitationKey(deployed),
    start: async () => true,
  });
  await expect(result).rejects.toThrow("INVITATION_TOKEN_KEY is required.");
});
