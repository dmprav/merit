import { test, expect, checkPage } from "@merit/test-support/browser";

const reviewer = "features-applications-review-an-assigned-application";
const manager = "features-applications-manage-reviewer-invitations";

test("reviewer writing keeps the assessment readable and restores keyboard focus @cross-browser", async ({
  page,
}, testInfo) => {
  await page.goto(`/iframe.html?id=${reviewer}--writing&viewMode=story&globals=theme:product`);
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
  await checkPage(page);
  const material = (await page
    .getByRole("region", { name: "Application material", exact: true })
    .boundingBox())!;
  const assessment = (await page
    .getByRole("region", { name: "Your assessment", exact: true })
    .boundingBox())!;
  if (testInfo.project.use.isMobile) {
    expect(assessment.y).toBeGreaterThan(material.y + material.height);
  } else {
    // Panes sit side by side; the assessment pane's title bar aligns with the reference toolbar.
    expect(assessment.x).toBeGreaterThan(material.x + material.width);
    expect(assessment.y).toBeLessThan(material.y);
    await expect(
      page.getByRole("button", { name: "Submit assessment", exact: true }),
    ).toBeInViewport();
  }
  const position = page.getByRole("button", { name: "Funding position" });
  await position.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option", { name: "Fund", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(position).toContainText("Fund with conditions");
  await expect(position).toBeFocused();
});

for (const state of [
  "invitation",
  "long-evidence",
  "submitted",
  "amendment",
  "expired-invitation",
  "access-ended",
  "concurrent-changes",
  "revoked-while-writing",
]) {
  test(`reviewer ${state} fits the viewport @cross-browser`, async ({ page }) => {
    await page.goto(`/iframe.html?id=${reviewer}--${state}&viewMode=story`);
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    await checkPage(page);
  });
}

test("reviewer focus returns to the retained draft when Refresh disappears @cross-browser", async ({
  page,
}) => {
  await page.goto(`/iframe.html?id=${reviewer}--revocation-during-autosave&viewMode=story`);
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
  await page
    .getByRole("textbox", { name: "Overall reasoning", exact: true })
    .fill("Unsaved typing.");
  const notice = page.getByRole("region", { name: "Unsaved assessment", exact: true });
  await expect(notice).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Access ended", exact: true })).toBeVisible();
  await expect(notice).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(notice.getByRole("button", { name: "Copy draft", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(notice.getByRole("button", { name: "Discard draft", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(notice).toBeHidden();
  await expect(page.getByRole("heading", { name: "Access ended", exact: true })).toBeFocused();
  await checkPage(page);
});

// Occasional reviewer and manager commands reopen through their More actions menu.
for (const [id, title, trigger, menuItem] of [
  [
    `${reviewer}--report-conflict`,
    "Report a possible conflict",
    "More actions",
    "Report a possible conflict",
  ],
  [`${reviewer}--withdraw`, "Withdraw from this review?", "More actions", "Withdraw from review"],
  [`${manager}--invite`, "Invite reviewer", "Invite reviewer", null],
  [`${manager}--conflict-resolution`, "Clear conflict", "Clear conflict", null],
  [
    `${manager}--end-access`,
    "End Sam Morgan’s access?",
    "More actions for Sam Morgan",
    "End access",
  ],
] as const) {
  test(`reviewer dialog fits the screen and returns keyboard focus: ${title} @cross-browser`, async ({
    page,
  }, testInfo) => {
    await page.goto(`/iframe.html?id=${id}&viewMode=story`);
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeInViewport();
    await checkPage(page);
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    const opener = page.getByRole("button", { name: trigger, exact: true });
    await expect(opener).toBeFocused();
    if (testInfo.project.use.isMobile) {
      await opener.tap();
    } else {
      await opener.click();
    }
    if (menuItem) {
      await page.getByRole("menuitem", { name: menuItem, exact: true }).click();
    }
    await expect(dialog).toBeVisible();
  });
}

test("reviewer validation feedback stays with the writing task @cross-browser", async ({
  page,
}) => {
  await page.goto(`/iframe.html?id=${reviewer}--validation&viewMode=story`);
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
  const toAssessment = page.getByRole("link", { name: "Go to your assessment", exact: true });
  if (await toAssessment.isVisible()) {
    await toAssessment.click();
  }
  const reasoning = page.getByRole("textbox", { name: "Overall reasoning", exact: true });
  await page.getByRole("button", { name: "Submit assessment", exact: true }).click();
  await expect(reasoning).toBeFocused();
  await expect(reasoning).toHaveAttribute("aria-invalid", "true");
  await expect(reasoning).toBeInViewport();
  await expect(reasoning).toHaveAccessibleDescription(/Give the reasoning/);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await checkPage(page);
});

test("reviewer writing supports enlarged text and display preferences @cross-browser", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  for (const id of [
    `${reviewer}--saving`,
    `${manager}--sending`,
    `${manager}--expired-invitation`,
    `${manager}--notification-failure`,
  ]) {
    await page.goto(`/iframe.html?id=${id}&viewMode=story`);
    await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await checkPage(page);
    if (id.endsWith("--saving")) {
      await expect(
        page.getByRole("button", { name: "Submit assessment", exact: true }),
      ).toBeDisabled();
    }
    if (id.endsWith("--sending")) {
      await expect(
        page.getByRole("dialog").getByRole("button", { name: "Sending invitation…", exact: true }),
      ).toBeDisabled();
    }
  }
});
