import { PostHog as PostHogClient } from "posthog-js";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createPostHogAnalytics } from "./posthog";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

it("sends no invitation token when the PostHog project switches on heatmaps", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  window.history.replaceState(null, "", `/invitations/${token}`);
  const posthog = new PostHogClient();
  // Answer posthog-js's own requests as a project with heatmaps enabled in its settings would.
  vi.spyOn(posthog, "_send_request").mockImplementation((options) => {
    options.callback?.({
      statusCode: 200,
      json: options.url.includes("/config") ? { heatmaps: true } : {},
    });
  });
  createPostHogAnalytics({ apiKey: "phc_test_key", load: async () => posthog });
  await vi.waitFor(() => expect(posthog.heatmaps?.isEnabled).toBe(true));
  const sent: unknown[] = [];
  posthog.on("eventCaptured", (event) => sent.push(event));

  document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));

  // Heatmaps send their buffer on a five-second timer.
  await vi.waitFor(() => expect(sent).not.toHaveLength(0), { timeout: 8000 });
  expect(JSON.stringify(sent)).not.toContain(token);
}, 10_000);
