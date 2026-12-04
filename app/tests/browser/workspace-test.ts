import { mkdir, writeFile } from "node:fs/promises";

import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";

import { seedExampleRounds } from "@merit/grantmaking/testing";
import { test as base } from "@merit/test-support/browser";
import { resetTestDatabase } from "@merit/test-support/test-database";

import {
  browserCoverageSample,
  browserCoverageSampleName,
} from "../../../tooling/verification/coverage-reporting/browser.ts";
import { workspaceOrigin } from "./ports.ts";

export { expect } from "@playwright/test";

export const test = base.extend<{ workspaceDatabase: Client }>({
  page: async ({ browserName, javaScriptEnabled, page }, use, info) => {
    if (
      !process.env.MERIT_BROWSER_COVERAGE_REPORT ||
      browserName !== "chromium" ||
      javaScriptEnabled === false
    ) {
      await use(page);
      return;
    }
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await use(page);
    const scripts = await page.coverage.stopJSCoverage();
    const samples = scripts.flatMap(
      (script) => browserCoverageSample(workspaceOrigin, script) ?? [],
    );
    await mkdir(info.outputDir, { recursive: true });
    await writeFile(info.outputPath(browserCoverageSampleName), JSON.stringify(samples));
  },
  workspaceDatabase: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructured fixture dependencies, even when there are none.
    async ({}, use) => {
      const connectionString = process.env.MERIT_WORKSPACE_TEST_DATABASE_URL;
      if (!connectionString || !/^\/test_[a-f0-9]{32}$/.test(new URL(connectionString).pathname)) {
        throw new Error("Run workspace browser tests through @merit/app#test:workspace.");
      }

      // The host and browser tests share this disposable database, with one worker.
      const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
      await client.connect();

      try {
        await resetWorkspaceDatabase(client);
        await seedExampleRounds(drizzle(client));
        await use(client);
      } finally {
        await client.end();
      }
    },
    { auto: true },
  ],
});

const resetWorkspaceDatabase = async (client: Client) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await resetTestDatabase(client);
      return;
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code !== "40P01" || attempt === 4) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
};
