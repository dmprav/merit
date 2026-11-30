import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { assert, expect } from "vite-plus/test";

import { databaseTest } from "@merit/test-support/database";
import { createWorkflowClient } from "@merit/workflows";
import { readTestTemporalConfig, uniqueName } from "@merit/workflows/testing";

const app = fileURLToPath(new URL("..", import.meta.url));
const vpx = fileURLToPath(new URL("../node_modules/.bin/vpx", import.meta.url));

const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  server.close();
  await once(server, "close");
  return address.port;
};

const test = databaseTest.extend("runtime", { scope: "file" }, async ({ database }) =>
  database.createRuntimeConnection(),
);

test(
  "a damaged pending invitation envelope does not keep the worker from reporting ready",
  { timeout: 120_000 },
  async ({ database, runtime, onTestFinished }) => {
    const port = await freePort();
    const env = {
      ...process.env,
      APP_ORIGIN: "https://merit.example",
      DATABASE_URL: runtime,
      MERIT_LOCAL_WORKER: "1",
      EMAIL_FROM: "invite@merit.local",
      TEMPORAL_PAYLOAD_KEY: randomBytes(32).toString("base64"),
      MERIT_TASK_QUEUE: uniqueName("readiness"),
      MERIT_TURN_TASK_QUEUE: uniqueName("readiness-turn"),
      MERIT_RECONCILE_SCHEDULE_ID: uniqueName("readiness-schedule"),
      MERIT_WORKER_READINESS_PORT: String(port),
    };
    await database.client.query(
      "INSERT INTO app_users(id, clerk_user_id, name) SELECT value, value, value FROM unnest($1::text[]) value",
      [["operator", "recipient"]],
    );
    const issued = spawnSync(vpx, ["tests/fixtures/invitation-restart-command.ts", "issue"], {
      cwd: app,
      env,
      encoding: "utf8",
      timeout: 15_000,
      killSignal: "SIGKILL",
    });
    expect(issued.status, issued.error?.message ?? issued.stderr).toBe(75);
    // One envelope that no longer opens, as after a damaged row or a payload key rotation.
    const damaged = await database.client.query(
      "UPDATE organization_invitations SET dispatch_ciphertext = 'damaged' WHERE dispatch_ciphertext IS NOT NULL",
    );
    expect(damaged.rowCount).toBe(1);

    const client = createWorkflowClient(readTestTemporalConfig(env));
    onTestFinished(async () => {
      await client.connection
        .withDeadline(Date.now() + 5000, () =>
          client.schedule.getHandle(env.MERIT_RECONCILE_SCHEDULE_ID).delete(),
        )
        .catch(() => undefined);
      await client.connection.close();
    });
    const worker = spawn(vpx, ["src/worker/main.ts"], { cwd: app, env });
    const closed = once(worker, "close");
    let output = "";
    worker.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    worker.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    onTestFinished(async () => {
      worker.kill("SIGTERM");
      const force = setTimeout(() => worker.kill("SIGKILL"), 4000);
      try {
        await closed;
      } finally {
        clearTimeout(force);
      }
    });

    // The worker polls and its Schedule exists; only the damaged invitation's recovery fails.
    await expect
      .poll(
        async () => {
          assert(worker.exitCode === null && worker.signalCode === null, output);
          return fetch(`http://127.0.0.1:${port}/_ready`).then(
            (response) => response.status,
            () => "refused",
          );
        },
        { timeout: 30_000, interval: 500 },
      )
      .toBe(204);
  },
);
