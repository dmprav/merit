import { PostHog as PostHogClient } from "posthog-js";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createPostHogAnalytics } from "./posthog";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

it("sends no raw page URL when the PostHog project switches on heatmaps, dead clicks, exceptions, or web vitals", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  window.history.replaceState(null, "", `/invitations/${token}`);
  const posthog = new PostHogClient();
  let configAnswered = false;
  // Answer posthog-js's own requests as a project with these features enabled in its settings would.
  vi.spyOn(posthog, "_send_request").mockImplementation((options) => {
    const isConfig = options.url.includes("/config");
    configAnswered ||= isConfig;
    options.callback?.({
      statusCode: 200,
      json: isConfig
        ? {
            heatmaps: true,
            captureDeadClicks: true,
            autocaptureExceptions: true,
            capturePerformance: true,
          }
        : {},
    });
  });
  createPostHogAnalytics({ apiKey: "phc_test_key", load: async () => posthog });
  await vi.waitFor(() => expect(configAnswered).toBe(true));
  const sent: unknown[] = [];
  posthog.on("eventCaptured", (event) => sent.push(event));

  document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
  document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));

  // Heatmaps flush their buffer on a five-second timer.
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect(posthog.heatmaps?.isEnabled).toBeFalsy();
  expect(JSON.stringify(sent)).not.toContain(token);
  expect(sent).toEqual([]);
}, 10_000);
