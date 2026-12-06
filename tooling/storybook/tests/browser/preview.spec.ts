import { test, expect, type BrowserError } from "@merit/test-support/browser";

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

for (const { story, shared } of [
  { story: "patterns-sections--page", shared: true },
  { story: "features-applications-application-detail--evidence", shared: false },
]) {
  test(`Storybook checks of a stray Sections child ${shared ? "fail" : "leave"} ${story}`, async ({
    page,
    browserErrors,
  }) => {
    // A feature that renders something other than a section beside its sections.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const sections = document.querySelector("#storybook-root [data-sections]");
        if (sections) {
          observer.disconnect();
          sections.append(Object.assign(document.createElement("p"), { textContent: "Stray" }));
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    });

    await page.goto(`/iframe.html?id=${story}&viewMode=story`);
    const root = page.locator("#storybook-root");
    await expect(root.getByText("Stray")).toBeAttached();
    await expect(root).toHaveAttribute("data-story-ready", shared ? "error" : "true");
    const reported = browserErrors.filter((error) =>
      error.message.includes("Give Sections only Section children"),
    );
    expect(reported.length > 0).toBe(shared);

    // The story check's own report, and Storybook's note that the story failed, are the expected
    // outcome rather than unexpected errors.
    const expected = (error: BrowserError) =>
      reported.includes(error) || error.message.startsWith(`Error rendering story '${story}'`);

    browserErrors.splice(
      0,
      browserErrors.length,
      ...browserErrors.filter((error) => !expected(error)),
    );
  });
}
