import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  defineConfig,
  type PlaywrightTestProject,
  type ReporterDescription,
} from "@playwright/test";

export const desktopViewport = { width: 1440, height: 1000 };
export const mobileOptions = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
};

// Chromium runs the full suites; tagged journeys also run in the other engines.
const sharedBrowserProjects: PlaywrightTestProject[] = [
  { name: "desktop", use: { browserName: "chromium", viewport: desktopViewport } },
  { name: "mobile", use: { browserName: "chromium", ...mobileOptions } },
  {
    name: "firefox",
    grep: /@cross-browser/,
    use: { browserName: "firefox", viewport: desktopViewport },
  },
  {
    name: "webkit",
    grep: /@cross-browser/,
    use: { browserName: "webkit", viewport: desktopViewport },
  },
  {
    name: "webkit-mobile",
    grep: /@cross-browser/,
    use: { browserName: "webkit", ...mobileOptions },
  },
];

export const browserProjects = (additionalProjects: PlaywrightTestProject[] = []) => {
  const projects = [...sharedBrowserProjects, ...additionalProjects];
  return process.env.MERIT_CI_CROSS_BROWSER === "false"
    ? projects.filter((project) => project.use?.browserName === "chromium")
    : projects;
};

export const browserReporter = (
  options: { interleaveShards?: boolean } = {},
): ReporterDescription[] => {
  const reporters: ReporterDescription[] = [["list"]];
  if (options.interleaveShards) {
    reporters.push([fileURLToPath(new URL("./interleave-shards.ts", import.meta.url))]);
  }
  if (!process.env.CI) {
    return reporters;
  }

  reporters.push(["github"]);
  const reportDirectory = process.env.MERIT_CI_REPORT_DIR;
  if (reportDirectory) {
    reporters.push(
      ["json", { outputFile: join(reportDirectory, "playwright.json") }],
      ["junit", { outputFile: join(reportDirectory, "playwright-junit.xml") }],
    );
  }
  return reporters;
};

export const browserConfig = defineConfig({
  forbidOnly: true,
  // CI retries a failed test once so its report separates flaky tests, with the failed
  // attempt's trace, from consistent failures. A flaky test still fails the run.
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: Boolean(process.env.CI),
  testDir: ".",
  outputDir: join(tmpdir(), "merit-browser-results"),
  fullyParallel: true,
  workers: 2,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: browserReporter(),
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: browserProjects(),
});
