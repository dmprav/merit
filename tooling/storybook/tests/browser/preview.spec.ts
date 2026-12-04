import { test, expect } from "@merit/test-support/browser";

test("Storybook removes stale live announcements before checking accessibility", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector("#storybook-root button")) {
        return;
      }

      observer.disconnect();
      const announcer = document.createElement("div");
      announcer.dataset.liveAnnouncer = "true";
      announcer.innerHTML = `
        <div role="log" aria-live="assertive" aria-relevant="additions"></div>
        <span id="current-title">Current dialog</span>
      `;
      document.body.prepend(announcer);
      const log = announcer.querySelector("[role=log]");
      if (log) {
        // React Aria creates the live region before inserting its first announcement.
        setTimeout(() => {
          log.innerHTML = `
            <div role="img" aria-labelledby="closed-dialog-title"></div>
            <div role="img" aria-labelledby="current-title"></div>
          `;
        }, 100);
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });

  await page.goto("/iframe.html?id=components-button--overview&viewMode=story");
  const root = page.locator("#storybook-root");
  await expect(root).toHaveAttribute("data-story-ready", /^(true|error)$/);
  expect(await root.getAttribute("data-story-ready")).toBe("true");
  await expect(page.getByRole("img", { name: "Current dialog" })).toHaveCount(1);
  await expect(
    page.getByRole("log").locator("[aria-labelledby='closed-dialog-title']"),
  ).toHaveCount(0);
});
