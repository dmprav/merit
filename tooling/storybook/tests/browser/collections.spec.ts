import { test, expect, checkPage } from "@merit/test-support/browser";

test(
  "application page recovery keeps the current page and moves to the next one after a retry",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await page.goto(
      "/iframe.html?id=features-applications-all-applications--paged-recovery&viewMode=story",
    );
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    const failure = page.getByRole("alertdialog", { name: /Applications could not be loaded/ });
    await expect(failure).toBeInViewport();
    const retry = failure.getByRole("button", { name: "Try again" });
    await expect(retry).toBeInViewport();
    await expect(
      page.getByRole("link", { name: "Community project 50", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("page-recovery.png") });
    // Retrying the page should still realign the table after visiting another control.
    await page.getByRole("link", { name: "Community project 50", exact: true }).focus();
    await retry.click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Applications" })).toBeFocused();
    await expect(
      page.getByRole("link", { name: "Community project 51", exact: true }),
    ).toBeInViewport();
    await checkPage(page);
  },
);

test("paging scrolls the first row to just below the sticky toolbar and table head", async ({
  page,
}, testInfo) => {
  test.skip(
    Boolean(testInfo.project.use.isMobile),
    "Compact screens stack rows with no table head.",
  );
  await page.goto("/iframe.html?id=features-applications-all-applications--paged&viewMode=story");
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
  // The last page is short; going back lands on a long page that must scroll to its first row.
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  const first = page.getByRole("link", { name: "Community project 01", exact: true });
  await expect(first).toBeInViewport();
  await expect(page.getByRole("group", { name: "Applications" })).toBeFocused();
  const head = (await page.getByRole("columnheader").first().boundingBox())!;
  const row = (await first.boundingBox())!;
  expect(row.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
  await checkPage(page);
});

test(
  "activity details expand in place and keep long evidence inside the page",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await page.goto(
      "/iframe.html?id=features-activity-workspace-activity--long-text&viewMode=story",
    );
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    const event = page.getByRole("listitem").first();
    const target = event.getByRole("link");
    await expect(target).toHaveAttribute("href", /\/applications\//);
    expect(await target.evaluate((el) => el.closest("button"))).toBeNull();
    const reason = event.getByText(/The applicant is revising the partnership/);
    await expect(reason).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath("activity-compact.png") });
    const trigger = event.getByRole("button", { name: /^Details: Application withdrawn/ });
    await trigger.focus();
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const panel = event.getByRole("group");
    await expect(panel.getByText(/The applicant is revising the partnership/)).toBeVisible();
    await expect(target).toBeVisible();
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.locator("body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({ path: testInfo.outputPath("activity-details-expanded.png") });
    await checkPage(page);
  },
);

test("a long activity record title wraps on a phone rather than clipping", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/iframe.html?id=features-activity-workspace-activity--long-text&viewMode=story");
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
  // The line is the only place the full record title appears, so every word must be visible.
  const target = page.getByRole("listitem").first().getByRole("link");
  await expect(target).toBeInViewport({ ratio: 1 });
  expect(await target.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.locator("body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test(
  "activity details stay expanded and in place as older events load",
  { tag: "@cross-browser" },
  async ({ page }) => {
    // One-line events are compact; a short viewport keeps the older page below the fold.
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(
      "/iframe.html?id=features-activity-workspace-activity--more-pages&viewMode=story",
    );
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    const trigger = page.getByRole("button", { name: /^Details: Application withdrawn/ });
    await trigger.focus();
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    // Reaching the end loads older events, whether or not the button had time to show.
    const before = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return window.scrollY;
    });
    expect(before).toBeGreaterThan(0);
    await expect(page.getByRole("heading", { name: /Round created/ })).toBeAttached();
    await expect(page.getByRole("button", { name: "Show older activity" })).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(trigger).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
    const times = await page
      .locator("ol time")
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute("datetime")));
    expect(times).not.toContain(null);
    expect(times).toEqual([...times].sort((a, b) => (b ?? "").localeCompare(a ?? "")));
    await checkPage(page);
  },
);

test(
  "application criteria combine, reset and preserve search on Escape",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await page.goto(
      "/iframe.html?id=features-applications-all-applications--across-rounds&viewMode=story",
    );
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    const trigger = page.getByRole("button", { name: "Filter", exact: true });
    await trigger.click();
    const panel = page.getByRole("dialog", { name: "Filter applications" });
    const search = page.getByRole("searchbox", { name: "Search applications" });
    await expect(search).toBeFocused();
    await search.fill("Repair");
    await search.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Clear application search: Search applications: Repair" }),
    ).toBeVisible();
    await trigger.click();
    await expect(search).toHaveValue("Repair");
    await page.getByRole("button", { name: "Clear application search", exact: true }).click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    for (const [criterion, value] of [
      ["Participation", "Active"],
      ["Reviews", "Awaiting reviews"],
      ["Evidence", "Changed evidence or criteria"],
    ]) {
      const field = page.getByRole("button", { name: `${criterion} Any`, exact: true });
      await field.click();
      await page.getByRole("option", { name: value, exact: true }).click();
      await expect(
        page.getByRole("button", { name: `${criterion} ${value}`, exact: true }),
      ).toBeFocused();
    }
    await expect(panel).toBeInViewport();
    await expect(page.getByRole("status")).toHaveText("1 of 2 applications");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("combined-criteria.png") });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.getByRole("button", { name: "Remove filter: Awaiting reviews" }).click();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(search).toBeFocused();
    await expect(page.getByRole("button", { name: "Participation Active" })).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText("2 of 2 applications");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await checkPage(page);
  },
);

test(
  "opening an application criterion rapidly preserves the narrow panel and page position",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      "/iframe.html?id=features-applications-all-applications--long-and-unknown&viewMode=story",
    );
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    const initialPosition = await page.evaluate(() => window.scrollY);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Filter applications" });
    // On touch screens React Aria keeps a panel that focuses a text field transparent until the
    // on-screen keyboard opens, or for 600ms when none does. Clicking through it makes Playwright
    // retry and scroll the locked page itself, so open the criterion as soon as the panel shows.
    await expect
      .poll(() => panel.evaluate((node) => node.checkVisibility({ opacityProperty: true })))
      .toBe(true);
    const participation = page.getByRole("button", { name: "Participation Any" });
    await participation.click();
    await page.keyboard.press("Escape");
    await expect(participation).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(initialPosition);
    const search = panel.getByRole("searchbox", { name: "Search applications" });
    await expect(search).toBeInViewport({ ratio: 1 });
    expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(0);
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Round All rounds" })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(initialPosition);
    await expect(search).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("rapid-open-criterion.png") });
    await checkPage(page);
  },
);
