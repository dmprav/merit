import { afterEach, expect, test, vi } from "vite-plus/test";

import { browserProjects } from "./config";

afterEach(() => vi.unstubAllEnvs());

test.each([
  ["false", ["desktop", "mobile", "extra-chromium"]],
  ["true", ["desktop", "mobile", "firefox", "webkit", "webkit-mobile", "extra-chromium"]],
  [undefined, ["desktop", "mobile", "firefox", "webkit", "webkit-mobile", "extra-chromium"]],
])("selects browser projects when CI cross-browser coverage is %s", (mode, expected) => {
  vi.stubEnv("MERIT_CI_CROSS_BROWSER", mode);
  const projects = browserProjects([{ name: "extra-chromium", use: { browserName: "chromium" } }]);

  expect(projects.map(({ name }) => name)).toEqual(expected);
});
