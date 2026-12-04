import type { Locator, Page } from "@playwright/test";

import { test, expect } from "@merit/test-support/browser";

/** How close to the end counts as reading the latest text. */
const nearEnd = 24;

const open = async (page: Page, id: string) => {
  await page.goto(`/iframe.html?id=${id}&viewMode=story`);
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
};

const distanceFromEnd = (scroller: Locator) =>
  scroller.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);

const scrollTop = (scroller: Locator) => scroller.evaluate((node) => node.scrollTop);

const hasOverflow = (scroller: Locator, extra = 0) =>
  scroller.evaluate((node, margin) => node.scrollHeight > node.clientHeight + margin, extra);

const clientHeight = (scroller: Locator) => scroller.evaluate((node) => node.clientHeight);

/**
 * Waits until a resize has reached the scroller and been laid out: its height has dropped below
 * what it was before the resize, then two frames have passed so observers and scroll handlers ran.
 */
const settledAfterShrink = async (page: Page, scroller: Locator, heightBefore: number) => {
  await expect.poll(() => clientHeight(scroller)).toBeLessThan(heightBefore);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
};

/** Whether the element lies within the scrolling panel's visible area. */
const isInView = async (element: Locator, scroller: Locator) => {
  const inner = (await element.boundingBox())!;
  const outer = (await scroller.boundingBox())!;
  return inner.y >= outer.y - 1 && inner.y + inner.height <= outer.y + outer.height + 1;
};

test.describe("conversation pattern scrolling", () => {
  const scrollerOf = (page: Page) => page.getByTestId("scroller");

  const shorten = (scroller: Locator) =>
    scroller.evaluate((node) => {
      node.style.blockSize = "120px";
    });

  test("follows an answer as it streams, and when the panel body shrinks", async ({ page }) => {
    await open(page, "patterns-conversation--follows-streaming");
    const scroller = scrollerOf(page);

    await expect(page.getByText(/Paragraph 10\./)).toBeVisible();
    expect(await hasOverflow(scroller)).toBe(true);
    await expect.poll(() => distanceFromEnd(scroller)).toBeLessThan(nearEnd);

    // The body shrinks with no new content, as when the composer grows; the end stays in view.
    await shorten(scroller);
    await expect.poll(() => distanceFromEnd(scroller)).toBeLessThan(nearEnd);
  });

  test("leaves the scroll where the person put it, also when the panel body shrinks", async ({
    page,
  }) => {
    await open(page, "patterns-conversation--leaves-the-scroll-where-put");
    const scroller = scrollerOf(page);

    await expect.poll(() => hasOverflow(scroller, 100)).toBe(true);
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(page.getByText(/Paragraph 10\./)).toBeVisible();
    expect(await scrollTop(scroller)).toBeLessThan(nearEnd);
    expect(await distanceFromEnd(scroller)).toBeGreaterThan(100);

    const heightBefore = await clientHeight(scroller);
    await shorten(scroller);
    await settledAfterShrink(page, scroller, heightBefore);
    expect(await scrollTop(scroller)).toBeLessThan(nearEnd);

    // Asking again follows the end once more. The answer's action is reached from the keyboard
    // without scrolling to it, so pressing it cannot bring the thread near its end: only the new
    // question can.
    const askAgain = page.getByRole("button", { name: "Ask again" });
    await expect(askAgain).toBeVisible();
    await askAgain.evaluate((node) => node.focus({ preventScroll: true }));
    expect(await distanceFromEnd(scroller)).toBeGreaterThan(nearEnd);
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Paragraph 10\./)).toBeVisible();
    await expect.poll(() => distanceFromEnd(scroller)).toBeLessThan(nearEnd);
  });
});

test.describe("Merit AI conversation", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Sets its own viewport size.");
    await page.setViewportSize({ width: 1440, height: 800 });
  });

  const panelOf = (page: Page) => page.getByRole("region", { name: "Merit AI" });

  // The announcement region repeats the answer, so the text is looked up in the thread itself.
  const threadOf = (page: Page) => page.getByRole("log", { name: "Conversation with Merit AI" });

  test("moves keyboard focus to the first saved chat when recent chats open", async ({ page }) => {
    await open(page, "features-merit-ai-conversation--answer-with-evidence");
    await page.getByRole("button", { name: "Recent chats" }).focus();
    await page.keyboard.press("Enter");

    const savedChat = panelOf(page).getByRole("button", {
      name: "What changed on this application?",
    });
    await expect(savedChat).toBeFocused();
  });

  test("follows an answer as it streams, and when the viewport shortens", async ({ page }) => {
    await open(page, "features-merit-ai-conversation--long-streaming-answer");
    const scroller = panelOf(page);

    const last = threadOf(page).getByText(/Paragraph 12\./);
    await expect(last).toBeVisible();
    await expect.poll(() => isInView(last, scroller)).toBe(true);
    expect(await hasOverflow(scroller)).toBe(true);
    await expect.poll(() => distanceFromEnd(scroller)).toBeLessThan(nearEnd);

    await page.setViewportSize({ width: 1440, height: 360 });
    await expect.poll(() => distanceFromEnd(scroller)).toBeLessThan(nearEnd);
    await expect.poll(() => isInView(last, scroller)).toBe(true);
  });

  test("leaves the scroll where the person put it until they ask again", async ({ page }) => {
    await open(page, "features-merit-ai-conversation--long-streaming-answer");
    const scroller = panelOf(page);

    await expect.poll(() => hasOverflow(scroller, 100)).toBe(true);
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(threadOf(page).getByText(/Paragraph 12\./)).toBeVisible();
    expect(await scrollTop(scroller)).toBeLessThan(nearEnd);
    expect(await distanceFromEnd(scroller)).toBeGreaterThan(100);

    const heightBefore = await clientHeight(scroller);
    await page.setViewportSize({ width: 1440, height: 360 });
    await settledAfterShrink(page, scroller, heightBefore);
    expect(await scrollTop(scroller)).toBeLessThan(nearEnd);

    await page.getByRole("textbox", { name: "Message to Merit AI" }).fill("And the venue?");
    await page.keyboard.press("Enter");
    await expect.poll(() => distanceFromEnd(scroller)).toBeLessThan(nearEnd);
  });

  test("follows what appears when a run settles", async ({ page }) => {
    await open(page, "features-merit-ai-conversation--multi-turn-with-evidence");
    const scroller = panelOf(page);

    const citation = page.getByRole("button", { name: /E1 · Workshop Saturdays/ }).last();
    expect(await hasOverflow(scroller)).toBe(true);
    await expect.poll(() => isInView(citation, scroller)).toBe(true);
  });
});
