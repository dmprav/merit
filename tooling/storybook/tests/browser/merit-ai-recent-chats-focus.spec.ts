import { test, expect } from "@merit/test-support/browser";

test("moves focus into the recent chats list when Recent chats opens it from the keyboard", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Uses the side panel at desktop width.");
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(
    "/iframe.html?id=features-merit-ai-conversation--answer-with-evidence&viewMode=story",
  );
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");

  await page.getByRole("button", { name: "Recent chats" }).focus();
  await page.keyboard.press("Enter");
  const content = page.getByRole("region", { name: "Merit AI" });
  await expect(content.getByRole("button", { name: "Back to conversation" })).toBeVisible();

  // The button disables while the list loads, so the browser drops focus to the page body.
  await expect
    .poll(() => content.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
});
