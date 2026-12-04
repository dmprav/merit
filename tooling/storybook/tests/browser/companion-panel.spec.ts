import type { Locator, Page } from "@playwright/test";

import { test, expect } from "@merit/test-support/browser";

const open = async (page: Page, id: string) => {
  await page.goto(`/iframe.html?id=${id}&viewMode=story`);
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
};

const boundsOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(`No visible bounding box for ${locator.toString()}`);
  }
  return box;
};

const narrowOpenPanel = async (page: Page) => {
  const opener = page.getByRole("button", { name: "Open assistant" });
  await opener.click();
  await expect(page.getByRole("complementary", { name: "Assistant" })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });

  const sheet = page.getByRole("dialog", { name: "Assistant", includeHidden: true });
  await expect(sheet.getByRole("textbox", { name: "Message" })).toBeFocused();
  return { opener, sheet };
};

test.describe("companion panel layout", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "Sets its own viewport widths.");
    await page.setViewportSize({ width: 1440, height: 800 });
  });

  test("pushes the page aside and scrolls on its own from 1400 pixels", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 160 });
    await open(page, "patterns-application-shell--assistant-panel");

    const panel = page.getByRole("complementary", { name: "Assistant" });
    await expect(panel).toBeVisible();
    const bounds = await boundsOf(panel);
    const main = await boundsOf(page.locator("#main"));

    expect(bounds.width).toBe(448);
    expect(bounds.x + bounds.width).toBe(1440);
    expect(bounds.y).toBe(0);
    expect(bounds.height).toBe(160);
    expect(main.x + main.width).toBeLessThanOrEqual(bounds.x);

    const scrolls = await panel.evaluate((node) => {
      const area = [...node.children].find((child) => getComputedStyle(child).overflowY === "auto");
      return area ? area.scrollHeight > area.clientHeight : false;
    });
    expect(scrolls).toBe(true);
    // The panel stays on the right edge, full height, while the page scrolls beneath it.
    await page.evaluate(() => window.scrollTo(0, 50));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const scrolled = await boundsOf(panel);
    expect(scrolled.y).toBe(0);
    expect(scrolled.height).toBe(160);
  });

  test("centres a toast on the page area beside the open panel", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 });
    await open(page, "patterns-application-shell--assistant-panel-with-toast");

    const toast = page.getByRole("alertdialog", { name: "Recommendation saved" });
    await expect(toast).toBeInViewport();
    const bounds = await boundsOf(toast);
    const main = await boundsOf(page.locator("#main"));
    const panel = await boundsOf(page.getByRole("complementary", { name: "Assistant" }));

    expect(Math.abs(bounds.x + bounds.width / 2 - (main.x + main.width / 2))).toBeLessThan(1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(panel.x);
  });

  for (const [width, sheetWidth] of [
    [1280, 448],
    [390, 390],
  ] as const) {
    test(`opens a ${sheetWidth} pixel modal sheet at ${width} pixels`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page, "patterns-application-shell--assistant-panel");

      const sheet = page.getByRole("dialog", { name: "Assistant" });
      await expect(sheet).toBeVisible();
      await expect(page.getByRole("complementary", { name: "Assistant" })).toHaveCount(0);
      // The dialog sits inside the modal that carries the width and the edge border.
      const modal = sheet.locator("..");
      await expect.poll(async () => (await modal.boundingBox())?.width).toBe(sheetWidth);
      expect((await boundsOf(modal)).height).toBe(800);
    });
  }

  test("keeps the sheet's header and footer in view on a short viewport", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await open(page, "patterns-application-shell--assistant-panel-scrolling");

    const sheet = page.getByRole("dialog", { name: "Assistant" });
    const body = sheet.getByRole("region", { name: "Assistant" });
    const header = sheet.locator("[data-dialog-header]");
    const footer = sheet.locator("[data-frame-footer]");
    await expect(sheet).toBeVisible();
    // Only the body scrolls: the sheet itself does not, unlike a centered dialog or side panel.
    await expect(sheet).not.toHaveCSS("overflow-y", "auto");
    await expect(body).toHaveCSS("overflow-y", "auto");
    await body.evaluate((node) => {
      node.scrollTop = 0;
    });
    await body.evaluate((node) => {
      node.scrollTop = 200;
    });
    await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await expect(header).toBeInViewport({ ratio: 1 });
    await expect(footer).toBeInViewport({ ratio: 1 });
    expect(await sheet.evaluate((node) => node.scrollTop)).toBe(0);
  });

  for (const close of ["Escape", "Close"] as const) {
    test(`returns focus to the opener when the panel closes after narrowing (${close})`, async ({
      page,
    }) => {
      await open(page, "patterns-application-shell--assistant-panel-closed");
      const { opener, sheet } = await narrowOpenPanel(page);

      if (close === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        await sheet.getByRole("button", { name: "Close assistant" }).click();
      }

      await expect(sheet).toHaveCount(0);
      await expect(opener).toBeFocused();
    });
  }
});

for (const close of ["Escape", "Close"] as const) {
  test(
    `returns focus to the opener when the panel closes during its entrance after narrowing (${close})`,
    { tag: "@cross-browser" },
    async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.setViewportSize({ width: 1440, height: 800 });
      await open(page, "patterns-application-shell--assistant-panel-closed");
      // Keep the entrance running while Playwright sends the dismissal input.
      await page.addStyleTag({
        content: "[data-entering]:not([data-exiting]) { animation-duration: 4s !important; }",
      });

      const { opener, sheet } = await narrowOpenPanel(page);
      const modal = sheet.locator("..");
      // Touch emulation can delay the entrance until after the message field receives focus.
      await expect(modal).toHaveAttribute("data-entering", "true");
      await modal.evaluate((modal) => {
        const entrance = modal
          .getAnimations()
          .find((animation) => animation.playState === "running");
        if (!modal.hasAttribute("data-entering") || !entrance) {
          throw new Error("Expected the sheet's entrance to be running before dismissal");
        }

        // Make a late cancellation of the interrupted entrance deterministic across browsers.
        const observer = new MutationObserver(() => {
          if (modal.hasAttribute("data-exiting")) {
            observer.disconnect();
            entrance.cancel();
          }
        });
        observer.observe(modal, { attributeFilter: ["data-exiting"] });
      });

      if (close === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        // Keyboard activation reaches the moving button before pointer actionability would.
        await sheet.getByRole("button", { name: "Close assistant" }).press("Enter");
      }

      await expect(sheet).toHaveCount(0);
      await expect(opener).toBeFocused();
    },
  );
}
