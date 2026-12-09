import type { Locator, Page, Request } from "@playwright/test";
import { Client } from "pg";

import { test, expect, checkPage } from "@merit/test-support/browser";
import { openNavigation, closeNavigation } from "@merit/test-support/browser/navigation";

import type { FileRouteTypes } from "../../src/routeTree.gen";
import {
  continueDemoEntry,
  exampleRoundTitle,
  openDemo,
  openDemoApplication,
  openDemoRound,
  openGuidedDemo,
} from "./demo-navigation.ts";
import { appOrigin } from "./ports.ts";

// Preview enforces the public per-address allowance. Independent cases share one loopback address.
test.beforeEach(async () => {
  if (process.env.MERIT_DEMO_PREBUILT !== "1") {
    return;
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || !/^\/test_[a-f0-9]{32}$/.test(new URL(connectionString).pathname)) {
    throw new Error("Run preview browser tests through @merit/app#test:demo-browser.");
  }
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("UPDATE demo_entry_limits SET attempts = 1 WHERE attempts > 1");
  } finally {
    await client.end();
  }
});

const expectBudgetPreview = async (preview: Locator, label: string, amount: string) => {
  await expect(preview.getByRole("term")).toHaveText(label);
  await expect(preview.getByRole("definition")).toHaveText(amount);
};

test("demo exposes the workspace applications overview", async ({ page }) => {
  const workspace = await openDemo(page);
  const navigation = await openNavigation(page);
  await navigation.getByRole("link", { name: "Applications", exact: true }).click();
  await expect(page).toHaveURL(`${workspace}/applications`);
  await expect(page.getByRole("heading", { name: "Applications", exact: true })).toBeVisible();
  // The workspace list includes last year's ended round beside this year's four applications.
  await expect(page.getByRole("status").filter({ hasText: "7 of 7 applications" })).toBeVisible();
  await page.getByRole("link", { name: "Workshop Saturdays", exact: true }).click();
  await page.reload();
  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Applications", exact: true })
    .click();
  await expect(page).toHaveURL(`${workspace}/applications`);
  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
});

const localDrafts = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Array<{ scope: string }>>((resolve, reject) => {
        const request = indexedDB.open("merit-drafts");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction("drafts", "readonly");
          const records = transaction.objectStore("drafts").getAll();
          records.onsuccess = () => resolve(records.result);
          records.onerror = () => reject(records.error);
          transaction.oncomplete = () => db.close();
        };
      }),
  );

const localRecovery = async (page: Page) => JSON.stringify(await localDrafts(page));

test(
  "local draft recovery survives a closed tab and synchronizes two open recommendation editors",
  { tag: "@cross-browser" },
  async ({ page }) => {
    const context = page.context();
    const pending = new Set<Request>();
    context.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/_serverFn/")) {
        pending.add(request);
      }
    });
    context.on("requestfinished", (request) => pending.delete(request));
    context.on("requestfailed", (request) => pending.delete(request));

    // Closing a tab can abort background reads after the draft UI has settled.
    const waitForServerFunctions = () =>
      expect.poll(() => pending.size, { message: "Pending server functions" }).toBe(0);

    await openDemoApplication(page, "Workshop Saturdays", true);
    const url = page.url();
    const editName = /^(Edit|Resume editing) recommendation for Workshop Saturdays$/;
    const writing = "Recover this writing after closing the tab.";
    await page.getByRole("button", { name: editName }).click();
    await page.getByRole("button", { name: /Recommendation$/ }).click();
    await page.getByRole("option", { name: "Fund", exact: true }).click();
    await page.getByRole("textbox", { name: "Reasoning", exact: true }).fill(writing);
    await expect.poll(() => localRecovery(page)).toContain(writing);

    await waitForServerFunctions();
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(url);
    await expect(reopened.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
    await reopened.getByRole("button", { name: editName }).click();
    await expect(reopened.getByRole("textbox", { name: "Reasoning", exact: true })).toHaveValue(
      writing,
    );

    const concurrent = await context.newPage();
    await concurrent.goto(url);
    await expect(concurrent.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
    await concurrent.getByRole("button", { name: editName }).click();
    await expect(concurrent.getByRole("textbox", { name: "Reasoning", exact: true })).toHaveValue(
      writing,
    );

    const otherReason = concurrent.getByRole("textbox", { name: "Reasoning", exact: true });
    const firstReason = reopened.getByRole("textbox", { name: "Reasoning", exact: true });

    const amount = (tab: Page) => tab.getByLabel("Proposed allocation");

    await Promise.all([
      firstReason.fill("Shared recommendation reasoning."),
      amount(concurrent).fill("12000"),
    ]);
    await expect(otherReason).toHaveValue("Shared recommendation reasoning.");
    await expect(amount(reopened)).toHaveValue(/^12000(?:\.00)?$/);
    await expect(concurrent.getByText(/Another tab changed a saved draft/)).toHaveCount(0);

    await otherReason.fill("Updated from the second tab.");
    await expect(firstReason).toHaveValue("Updated from the second tab.");
    await concurrent.getByRole("button", { name: "Save recommendation", exact: true }).click();
    await expect(
      concurrent.getByText("Updated from the second tab.", { exact: true }).first(),
    ).toBeVisible();
    await expect(firstReason).toHaveCount(0);
    await expect
      .poll(() => localRecovery(concurrent))
      .not.toContain("Updated from the second tab.");
    await checkPage(concurrent);
    await waitForServerFunctions();
    await concurrent.close();
    await waitForServerFunctions();
    await reopened.close();
  },
);

test(
  "central Docs opens guides without losing the recommendation draft",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await openDemoApplication(page, "Neighbour Table", true);

    await expect(
      page.getByRole("button", { name: /About review status|About this budget/ }),
    ).toHaveCount(0);

    await page.getByRole("button", { name: "Edit recommendation for Neighbour Table" }).click();
    const reasoning = page.getByRole("textbox", { name: "Reasoning", exact: true });
    await reasoning.fill("Keep this draft while consulting the guide.");
    await page.getByRole("button", { name: /Recommendation$/ }).click();
    await page.getByRole("option", { name: "Defer", exact: true }).click();

    await expect(page.getByLabel("Proposed allocation")).toHaveCount(0);
    await expectBudgetPreview(
      page.getByRole("status", { name: "Budget preview" }),
      "Remaining with draft",
      "€32,000",
    );

    await checkPage(page);
    await page.screenshot({
      path: testInfo.outputPath("recommendation-editor.png"),
      fullPage: true,
    });
    await openNavigation(page);
    const docs = page.getByRole("link", {
      name: "Documentation (opens in a new tab)",
      exact: true,
    });
    const newTab = page.waitForEvent("popup");
    if (testInfo.project.use.isMobile) {
      await docs.tap();
    } else {
      await docs.focus();
      await page.keyboard.press("Enter");
    }
    const guide = await newTab;

    await expect(guide).toHaveURL(/\/docs$/);
    await expect(guide).toHaveTitle("Docs · Merit");

    await guide
      .getByRole("article")
      .getByRole("link", { name: /Explore the demo/ })
      .click();

    await expect(guide).toHaveTitle("Explore the demo · Merit");

    await checkPage(guide);
    await guide.getByRole("link", { name: "Continue with Review and recommend" }).click();

    await expect(guide).toHaveTitle("Review and recommend · Merit");

    if (testInfo.project.use.isMobile) {
      await guide.locator("summary").filter({ hasText: "On this page" }).click();
    }
    await guide.getByRole("link", { name: "Check the budget effect", exact: true }).click();

    await expect(guide.locator("#budget")).toBeInViewport();

    await checkPage(guide);
    await guide.close();
    await closeNavigation(page);

    await expect(reasoning).toHaveValue("Keep this draft while consulting the guide.");
    await expect(
      page.getByRole("button", { name: "Save recommendation", exact: true }),
    ).toBeEnabled();
  },
);

test("the decision budget guide preserves an unfinished amendment", async ({ page }, testInfo) => {
  await openDemoApplication(page, "Neighbour Table", true);
  await page.getByRole("button", { name: "Change decision for Neighbour Table" }).click();
  const reason = page.getByRole("textbox", { name: "Reason", exact: true });
  await reason.fill("The committee is reconsidering the award.");
  const popup = page.waitForEvent("popup");
  const help = page.getByRole("link", {
    name: "How decisions commit funding (opens in a new tab)",
  });
  await help.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("decision-budget-help.png") });
  await help.click();
  const guide = await popup;
  await expect(guide).toHaveURL(/\/docs\/decisions#budget$/);
  await expect(guide.getByRole("heading", { name: "Read the round budget" })).toBeInViewport();
  await guide.close();
  await expect(reason).toHaveValue("The committee is reconsidering the award.");
});

test(
  "marketing introduces grant work and leads into the demo workspace",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Grant decisions you can trace back to the evidence.",
    );
    await expect(page).toHaveTitle("Merit · Grant decisions you can trace back to the evidence.");
    await expect(page.getByText("Fictional workspace, no account needed")).toBeVisible();

    const applications = page.getByRole("table", { name: "Applications", exact: true });

    await expect(applications.getByRole("row")).toHaveCount(5);
    await expect(applications.getByRole("row", { name: /Workshop Saturdays/ })).toContainText(
      "1 outdated review, 1 awaiting review",
    );
    await expect(applications.getByRole("row", { name: /Neighbour Table/ })).toContainText(
      "1 current review, 1 outdated review",
    );
    await expect(applications.getByRole("row", { name: /Harbour Choir/ })).toContainText(
      "2 current reviews",
    );
    await expect(applications.getByRole("row", { name: /Harbour Choir/ })).toContainText(
      "No recommendation yet",
    );
    await expect(page.getByText("Remaining if approved", { exact: true })).toBeVisible();

    const evidence = page.getByRole("region", { name: "Keep evidence and judgments connected." });

    await expect(evidence).toContainText("Current application v2");
    await expect(evidence).toContainText("Reviewed application v1");

    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("marketing-story.png"), fullPage: true });
    const invitation = page.getByRole("region", { name: "See how the pieces fit together." });
    const request = invitation.getByRole("button", { name: "Request an invitation", exact: true });

    await expect(request).toBeEnabled();
    await expect(
      invitation.getByText("Cover for a program manager on leave and take a fictional round"),
    ).toBeVisible();
    await expect(
      invitation.getByRole("link", { name: "Reviewers join by invitation", exact: true }),
    ).toHaveAttribute("href", "/docs/reviews");
    await expect(
      invitation.getByRole("link", { name: "through MCP", exact: true }),
    ).toHaveAttribute("href", "/docs/mcp");

    await invitation.screenshot({ path: testInfo.outputPath("marketing-invitation.png") });
    await request.click();
    const dialog = page.getByRole("dialog", { name: "Request an invitation", exact: true });

    await expect(dialog.getByRole("textbox", { name: "Email address" })).toBeFocused();

    await checkPage(page);

    await expect(dialog).toBeInViewport();

    await page.screenshot({ path: testInfo.outputPath("invitation-dialog.png") });
    const email = dialog.getByRole("textbox", { name: "Email address" });
    await email.fill("visitor@example.test");
    const privacyTab = page.waitForEvent("popup");
    await dialog.getByRole("link", { name: "Privacy notice (opens in a new tab)" }).click();
    const privacy = await privacyTab;

    await expect(privacy).toHaveURL(/\/privacy$/);
    await expect(privacy).toHaveTitle("Privacy notice · Merit");
    await expect(privacy.getByRole("heading", { level: 1 })).toHaveText("Privacy notice");

    await checkPage(privacy);
    await privacy.screenshot({ path: testInfo.outputPath("privacy-notice.png"), fullPage: true });
    await privacy.close();

    await expect(email).toHaveValue("visitor@example.test");

    await email.clear();
    await page.keyboard.press("Escape");

    await expect(dialog).toHaveCount(0);
    await expect(request).toBeFocused();

    await invitation.getByRole("link", { name: "Try the demo", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Step into a program manager’s workspace",
    );
    await expect(page.getByText(/You’re preparing funding recommendations/)).toBeVisible();
    await expect(page.getByText(/Dana Reed prepared this funding round/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Before the committee meets" })).toBeVisible();
    await expect(page.getByText(/it remains available for seven days/)).toBeVisible();
    const example = page.getByRole("button", { name: "Start with what changed", exact: true });
    const browse = page.getByRole("button", { name: "Browse the workspace", exact: true });
    await expect(example).toBeInViewport();
    await expect(browse).toBeInViewport();
    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("demo-introduction.png") });

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await browse.scrollIntoViewIfNeeded();
    await checkPage(page);
    await page.screenshot({
      path: testInfo.outputPath("demo-introduction-enlarged.png"),
      fullPage: true,
    });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await example.focus();
    await page.keyboard.press("Tab");
    await expect(browse).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");

    await expect(page).toHaveTitle("Workshop Saturdays · Merit");
    const guide = page.getByRole("dialog", { name: "Demo guide", exact: true });
    await expect(guide).toBeVisible();
    await expect(guide.getByText(/You’re preparing funding recommendations/)).toBeVisible();
    await expect(
      guide.getByText(/Dana Reed prepared this round and is now on leave/),
    ).toBeVisible();
    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("demo-introduction-guide.png") });
    const workspacePath = new URL(page.url()).pathname.split("/applications/")[0]!;
    await guide.getByRole("link", { name: "Exit demo" }).click();
    await page
      .getByRole("region", { name: "Grant decisions you can trace back to the evidence." })
      .getByRole("link", { name: "Try the demo", exact: true })
      .click();

    await expect(page).toHaveURL(`${workspacePath}/rounds`);
    await expect(page).toHaveTitle("Funding rounds · Merit");
    await expect(page.getByRole("dialog", { name: "Demo guide", exact: true })).toHaveCount(0);

    await checkPage(page);
  },
);

test(
  "marketing keeps evidence aligned and content readable with enlarged text",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await page.goto("/");
    const evidence = page.getByRole("region", { name: "Keep evidence and judgments connected." });
    const quotations = evidence.getByRole("blockquote");

    await expect(quotations).toHaveCount(2);

    if (!testInfo.project.use.isMobile) {
      const current = await quotations.nth(0).boundingBox();
      const earlier = await quotations.nth(1).boundingBox();

      expect(current).not.toBeNull();
      expect(earlier).not.toBeNull();
      expect(Math.abs(current!.y - earlier!.y)).toBeLessThan(1);
    }

    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("marketing-layout.png"), fullPage: true });
    const originalViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 768, height: 1024 });
    const amountLines = await page.getByText("€24,000", { exact: true }).evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    });

    expect(amountLines).toBe(1);
    await checkPage(page);
    await page.setViewportSize(originalViewport);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });

    await expect(page.getByText("Remaining if approved", { exact: true })).toBeVisible();
    await expect(evidence.getByText("Reviewed application v1", { exact: true })).toBeVisible();
    expect(
      await page.locator("html").evaluate((element) => element.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("marketing-enlarged.png"), fullPage: true });
  },
);

test("visitors can submit an invitation request from the landing page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Request an invitation", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Request an invitation" });
  await dialog.getByRole("textbox", { name: "Email address" }).fill("visitor@example.test");
  await dialog.getByRole("button", { name: "Submit request" }).click();

  await expect(page.getByRole("alertdialog", { name: /^Request saved\./ })).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test("marketing remains readable with reduced motion and without JavaScript", async ({
  page,
  newContext,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");

  await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");

  const action = page
    .getByRole("region", { name: "Grant decisions you can trace back to the evidence." })
    .getByRole("link", { name: "Try the demo", exact: true });
  await action.focus();

  await expect(action).toHaveCSS("transition-duration", "0s");
  await expect(action.locator("svg")).toHaveCSS("translate", "none");

  await checkPage(page);
  await page.keyboard.press("Enter");
  await continueDemoEntry(page);

  await expect(page).toHaveURL(/\/app\/demo-[^/]+\/rounds$/);

  const staticContext = await newContext({
    javaScriptEnabled: false,
    viewport: page.viewportSize()!,
  });

  const staticPage = await staticContext.newPage();

  try {
    await staticPage.goto(new URL("/", page.url()).href);

    await expect(staticPage.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(
      staticPage.getByRole("table", { name: "Applications", exact: true }),
    ).toBeVisible();
    await expect(
      staticPage.getByRole("region", { name: "Keep evidence and judgments connected." }),
    ).toContainText("Reviewed application v1");

    await staticPage.getByRole("banner").getByRole("link", { name: "Docs", exact: true }).click();

    await expect(staticPage).toHaveURL(/\/docs$/);
    await expect(staticPage).toHaveTitle("Docs · Merit");
  } finally {
    await staticContext.close();
  }
});

test("person identity identifies contacts, reviewers and managers", async ({ page }, testInfo) => {
  await openDemoApplication(page, "Workshop Saturdays");

  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
  await expect(page).toHaveTitle("Workshop Saturdays · Merit");

  const workspace = page.getByRole("complementary", { name: "Application workspace" });

  await expect(workspace.getByText("Maya Thompson", { exact: true })).toBeVisible();

  const decision = workspace.getByRole("region", { name: "Manager recommendation", exact: true });

  await expect(decision.getByText("Dana Reed", { exact: true })).toBeVisible();

  const panelAction = decision.getByRole("button", { name: /Edit recommendation for/ });

  await expect(panelAction).toBeVisible();

  const reviewChoice = workspace.getByRole("button", { name: /Sam Morgan/ });
  await reviewChoice.click();
  const review = page
    .getByRole("group", { name: "Reference", exact: true })
    .getByRole("article", { name: "Assessment by Sam Morgan" });

  await expect(review.getByText("Recommends funding", { exact: true })).toBeVisible();
  await expect(review.getByText("Sam Morgan", { exact: true })).toBeVisible();

  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("person-identity-reviews.png") });
  await page.getByRole("button", { name: "Back to assessments", exact: true }).click();

  await expect(reviewChoice).toBeFocused();

  const overviewBounds = (await workspace.boundingBox())!;
  await panelAction.click();

  await expect(workspace.getByRole("form")).toBeVisible();

  if (testInfo.project.name === "desktop") {
    const editingBounds = (await workspace.boundingBox())!;

    expect(editingBounds.x).toBe(overviewBounds.x);
    expect(editingBounds.width).toBe(overviewBounds.width);
    expect(editingBounds.y).toBe(overviewBounds.y);
  }
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();

  await expect(panelAction).toBeFocused();

  await page.getByRole("link", { name: exampleRoundTitle, exact: true }).click();
  await page.getByRole("tab", { name: "Overview" }).click();

  await expect(
    page
      .getByRole("complementary", { name: "Round properties" })
      .getByText("Dana Reed", { exact: true }),
  ).toBeVisible();

  await checkPage(page);
});

test("application reading keeps desktop navigation fixed and restores reference position", async ({
  page,
}, testInfo) => {
  await openDemoApplication(page, "Ride Together");

  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();

  const submission = page.getByRole("region", { name: "Applicant submission", exact: true });
  // The reference pane's scroll viewport; the submission is one section inside it.
  const viewport = page.getByRole("group", { name: "Reference", exact: true });
  const title = page.getByRole("heading", { name: "Ride Together", exact: true });
  const budgetAnswer = submission.getByText(/^Accessible transport:/);
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 1724, height: 700 });
    const bounds = (await viewport.boundingBox())!;
    const workspaceBounds = (await page
      .getByRole("complementary", { name: "Application workspace" })
      .boundingBox())!;

    expect(Math.abs(bounds.x + bounds.width - workspaceBounds.x)).toBeLessThanOrEqual(1);

    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100);
    await page.mouse.wheel(0, 300);

    await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

    const titleTop = (await title.boundingBox())!.y;
    await viewport.focus();
    await viewport.press("End");
    // End scrolls across frames; capture the position only after reaching the bottom.
    await expect
      .poll(() =>
        viewport.evaluate((node) =>
          Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop),
        ),
      )
      .toBe(0);

    await expect(budgetAnswer).toBeInViewport();
    expect((await title.boundingBox())!.y).toBe(titleTop);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toBeInViewport();
    await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeInViewport();

    const readingPosition = await viewport.evaluate((node) => node.scrollTop);
    await page.getByRole("button", { name: "All assessments", exact: true }).click();
    await page.getByRole("button", { name: /^Reference material:/ }).click();
    await page.getByRole("menuitem", { name: "Applicant submission", exact: true }).click();

    await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBe(readingPosition);

    await page.screenshot({ path: testInfo.outputPath("application-scrolled.png") });
    await checkPage(page);
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: exampleRoundTitle })
      .click();
    await page.getByRole("link", { name: "Workshop Saturdays" }).click();

    await expect(
      page.getByRole("heading", { name: "Workshop Saturdays", exact: true }),
    ).toBeVisible();
    expect(await viewport.evaluate((node) => node.scrollTop)).toBe(0);

    await page.setViewportSize({ width: 1280, height: 500 });
    await submission.getByText(/^Workshop facilitators/).scrollIntoViewIfNeeded();

    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  } else {
    await budgetAnswer.scrollIntoViewIfNeeded();

    await expect(budgetAnswer).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    expect(await viewport.evaluate((node) => node.scrollTop)).toBe(0);
  }
  await checkPage(page);
});

test(
  "recommendation editing resumes, saves, restores focus and persists after reload",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await openDemoApplication(page, "Workshop Saturdays", true);
    const edit = page.getByRole("button", { name: "Edit recommendation for Workshop Saturdays" });
    await edit.click();
    await page.getByRole("button", { name: /Recommendation$/ }).click();
    await page.getByRole("option", { name: "Fund", exact: true }).click();
    await page.getByLabel("Proposed allocation").fill("22000");
    const reasoning = page.getByRole("textbox", { name: "Reasoning", exact: true });
    await reasoning.fill("Wait for venue confirmation and the updated review.");
    await page.getByRole("button", { name: "Close recommendation", exact: true }).click();
    const resume = page.getByRole("button", {
      name: "Resume editing recommendation for Workshop Saturdays",
    });

    await expect(resume).toBeFocused();
    await expect(resume).toHaveAttribute("data-draft", "true");
    await resume.click();
    await expect(page.getByLabel("Proposed allocation")).toHaveValue("22000.00");
    await expect(reasoning).toHaveValue("Wait for venue confirmation and the updated review.");
    await page.getByRole("button", { name: "Save recommendation", exact: true }).click();

    await expect(edit).toBeFocused();
    await expect(
      page.getByText("Wait for venue confirmation and the updated review.", { exact: true }),
    ).toBeVisible();

    await page.reload();

    await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
    await expect(edit).toBeEnabled();
    await expect(
      page.getByText("Wait for venue confirmation and the updated review.", { exact: true }),
    ).toBeVisible();

    await edit.click();
    await expect(page.getByLabel("Proposed allocation")).toHaveValue("22000.00");
    await expect(reasoning).toHaveValue("Wait for venue confirmation and the updated review.");
    await page.screenshot({
      path: testInfo.outputPath("saved-recommendation.png"),
      fullPage: true,
    });

    await checkPage(page);
  },
);

test("recommendation amount rejects invalid native clipboard content without replacing the draft", async ({
  page,
}) => {
  await openDemoApplication(page, "Neighbour Table", true);
  await page.getByRole("button", { name: "Edit recommendation for Neighbour Table" }).click();
  const allocation = page.getByLabel("Proposed allocation");
  await allocation.fill("22000.00");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("1.005"));
  await allocation.selectText();
  await allocation.press("ControlOrMeta+V");

  await expect(allocation).toHaveValue("22000.00");
  await expect(page.getByText("Amount unchanged. Use up to two decimal places.")).toBeVisible();
});

test("demo keeps prepared AI reviews readable when the provider is unconfigured", async ({
  page,
}, testInfo) => {
  await openDemoApplication(page, "Neighbour Table", true);
  const section = page.getByRole("region", { name: "AI review", exact: true });

  await expect(section.getByText("Merit AI isn't set up on this server.")).toBeVisible();
  await expect(section.getByRole("button", { name: /^Run/ })).toHaveCount(0);

  await section.getByRole("button", { name: /Merit AI/ }).click();
  const review = page.getByRole("region", { name: "AI review details" });

  await expect(review.getByRole("heading", { name: "AI review", exact: true })).toBeFocused();
  await expect(review.getByText("Prepared example", { exact: true })).toBeVisible();
  await expect(
    review.getByText(
      "AI review. Merit AI interpreted the entered application fields. The review excludes attached PDFs and their filenames. Reviewer assessments appear separately.",
    ),
  ).toBeVisible();
  await expect(review.getByRole("heading", { name: "Questions for the applicant" })).toBeVisible();
  await expect(review.locator("blockquote").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("ai-review.png") });
  await checkPage(page);

  await review.getByRole("button", { name: "Back to assessments" }).click();
  await expect(section.getByRole("button", { name: /Merit AI/ })).toBeFocused();
});

test("saving announces success with a compact, centred confirmation and restores focus", async ({
  page,
}, testInfo) => {
  await openDemoApplication(page, "Neighbour Table", true);
  const edit = page.getByRole("button", { name: "Edit recommendation for Neighbour Table" });

  await expect(edit).toBeEnabled();

  await edit.click();
  await page.getByRole("button", { name: "Save recommendation", exact: true }).click();

  await expect(edit).toBeFocused();
  const toast = page.getByRole("alertdialog", { name: "Recommendation saved" });

  await expect(toast).toHaveCount(1);
  await expect(toast).toBeInViewport();

  const bounds = (await toast.boundingBox())!;
  const workspace = (await page.getByRole("main").boundingBox())!;

  expect(Math.abs(bounds.x + bounds.width / 2 - (workspace.x + workspace.width / 2))).toBeLessThan(
    1,
  );
  expect(bounds.height).toBeLessThan(50);

  await page.screenshot({ path: testInfo.outputPath("save-confirmation.png") });
  await checkPage(page);
});

test("split editor keeps the draft and reference available without moving save actions", async ({
  page,
}, testInfo) => {
  await openDemoApplication(page, "Ride Together");

  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();

  const edit = page.getByRole("button", { name: "Edit recommendation for Ride Together" });
  const workspace = page.getByRole("complementary", { name: "Application workspace", exact: true });
  const editor = workspace.getByRole("form");
  const reasoning = page.getByRole("textbox", { name: "Reasoning", exact: true });
  const save = page.getByRole("button", { name: "Save recommendation", exact: true });
  const submission = page.getByRole("region", { name: "Applicant submission", exact: true });
  // The reference pane's scroll viewport; the submission is one section inside it.
  const viewport = page.getByRole("group", { name: "Reference", exact: true });
  const mobile = testInfo.project.name === "mobile";

  const chooseReference = async (name: string) => {
    await page.getByRole("button", { name: /^Reference material:/ }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };

  // Short enough that the submission scrolls now that its column no longer gives up width to a scrollbar track.
  if (!mobile) {
    await page.setViewportSize({ width: 1724, height: 900 });
  }
  const overviewBounds = (await workspace.boundingBox())!;
  await edit.click();

  await expect(edit).toBeHidden();

  await reasoning.fill("Keep provider confirmation as a condition.");
  await save.scrollIntoViewIfNeeded();

  await expect(save).toBeInViewport();

  const saveTop = (await save.boundingBox())!.y;
  if (!mobile) {
    const editingBounds = (await workspace.boundingBox())!;

    expect(editingBounds.x).toBe(overviewBounds.x);
    expect(editingBounds.width).toBe(overviewBounds.width);
  } else {
    await page.getByRole("link", { name: "Browse reference material" }).click();
  }
  await submission.getByText(/^Accessible transport:/).scrollIntoViewIfNeeded();

  await expect(submission.getByText(/^Accessible transport:/)).toBeInViewport();
  if (!mobile) {
    await viewport.focus();
    await viewport.press("End");
    // End scrolls across frames; capture the position only after reaching the bottom.
    await expect
      .poll(() =>
        viewport.evaluate((node) =>
          Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop),
        ),
      )
      .toBe(0);
  }

  const position = await viewport.evaluate((node) => node.scrollTop);

  if (!mobile) {
    expect(position).toBeGreaterThan(0);
  }

  await chooseReference("Reviewer assessments");

  await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();

  await chooseReference("Application details");

  await expect(
    page.getByRole("region", { name: "Application details", exact: true }),
  ).toBeVisible();

  await chooseReference("Version history");

  await expect(page.getByRole("button", { name: "Back to application", exact: true })).toHaveCount(
    0,
  );

  await chooseReference("Applicant submission");

  await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBe(position);

  if (mobile) {
    await page.getByRole("link", { name: "Go to recommendation", exact: true }).click();
    await expect(page).toHaveURL(/#.*-work$/);
  }

  await expect(reasoning).toHaveValue("Keep provider confirmation as a condition.");

  await expect(async () => {
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport({ timeout: 500 });
  }).toPass();
  if (!mobile) {
    expect((await save.boundingBox())!.y).toBe(saveTop);
  }

  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("split-editor.png") });
  await save.click();

  await expect(editor).toHaveCount(0);
  await expect(edit).toBeFocused();
  await expect(
    page.getByText("Keep provider confirmation as a condition.", { exact: true }),
  ).toBeVisible();

  await edit.click();
  await reasoning.fill("Discard this change.");
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();

  await expect(edit).toBeFocused();
  await expect(page.getByText("Discard this change.", { exact: true })).toHaveCount(0);
  if (!mobile) {
    await page.setViewportSize({ width: 1000, height: 700 });
    await edit.click();

    await expect(save).toBeInViewport();

    await chooseReference("Reviewer assessments");

    await expect(reasoning).toHaveValue("Keep provider confirmation as a condition.");

    await page.setViewportSize({ width: 1280, height: 500 });
    await page.getByRole("link", { name: "Go to recommendation", exact: true }).click();
    await expect(page).toHaveURL(/#.*-work$/);
    await expect(async () => {
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport({ timeout: 500 });
    }).toPass();

    await checkPage(page);
  }
});

test(
  "application sorting works with desktop headers and mobile controls",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await openDemoRound(page, true);

    await expect(page).toHaveTitle(`${exampleRoundTitle} · Merit`);
    await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();

    const applications = page.getByRole("table", { name: "Applications" });
    const names = applications.locator("tbody tr td:first-child a");
    const mobile = testInfo.project.use.isMobile;
    if (mobile) {
      const select = page.getByRole("button", { name: /Sort applications/ });
      await select.click();
      await page.getByRole("option", { name: "Proposed (ascending)", exact: true }).click();

      await expect(select).toBeFocused();
      await expect(page.getByRole("button", { name: "Proposed", exact: true })).toBeHidden();
    } else {
      const proposed = page.getByRole("button", { name: "Proposed", exact: true });
      await proposed.focus();
      await page.keyboard.press("Enter");

      await expect(proposed).toBeFocused();
      await expect(proposed).toHaveCSS("outline-style", "none");
      await expect(proposed).toHaveCSS("text-decoration-line", "underline");
    }

    await expect(names).toHaveText([
      "Workshop Saturdays",
      "Neighbour Table",
      "Ride Together",
      "Harbour Choir",
    ]);
    await expect(
      applications.getByRole("columnheader", { name: "Proposed", exact: true }),
    ).toHaveAttribute("aria-sort", "ascending");

    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("applications-sorted.png"), fullPage: true });
    if (mobile) {
      await page.getByRole("button", { name: /Sort applications/ }).click();
      await page.getByRole("option", { name: "Proposed (descending)", exact: true }).click();
    } else {
      await page.keyboard.press("Space");
    }

    await expect(names).toHaveText([
      "Ride Together",
      "Neighbour Table",
      "Workshop Saturdays",
      "Harbour Choir",
    ]);

    await page.getByRole("tab", { name: "Overview" }).click();
    await page.getByRole("tab", { name: /Applications/ }).click();

    await expect(names).toHaveText([
      "Ride Together",
      "Neighbour Table",
      "Workshop Saturdays",
      "Harbour Choir",
    ]);

    if (mobile) {
      await page.getByRole("button", { name: /Sort applications/ }).click();
      await page.getByRole("option", { name: "Original order", exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Proposed", exact: true }).click();
    }

    await expect(names).toHaveText([
      "Neighbour Table",
      "Ride Together",
      "Workshop Saturdays",
      "Harbour Choir",
    ]);

    await applications
      .getByRole("row", { name: /Workshop Saturdays/ })
      .getByRole("link", { name: /outdated/ })
      .click();

    await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Workshop Saturdays", exact: true }),
    ).toBeVisible();
  },
);

test("round overview keeps context visible and links to the right application section", async ({
  page,
}, testInfo) => {
  await openDemoRound(page);

  await expect(page).toHaveTitle(`${exampleRoundTitle} · Merit`);
  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
  await expect(page.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await page.getByRole("tab", { name: /Applications/ }).click();

  await expect(page).toHaveURL(/section=applications/);

  const workshop = page.getByRole("row", { name: /Workshop Saturdays/ });
  const review = workshop.getByRole("link", { name: "1 outdated review, 1 awaiting review" });

  await expect(review).toBeVisible();
  await expect(workshop.getByText("€0", { exact: true })).toBeVisible();
  await expect(page.getByText("Written provider confirmation missing")).toHaveCount(0);

  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("round-overview.png"), fullPage: true });
  const properties = page.getByRole("complementary", { name: "Round properties", exact: true });

  await expect(properties).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Review status" })).toHaveCount(1);

  await page.getByRole("tab", { name: "Overview", exact: true }).click();

  await expect(page).toHaveURL(/\/app\/demo-[^/]+\/rounds\/local-connections-\d{4}-[^/?]+$/);

  await page.reload();

  await expect(page.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("heading", { name: "Assessment criteria", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("€60,000", { exact: true })).toBeVisible();
  // The prepared example moves with its seed day, so the committee meets as the copy expires.
  const meeting = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(Date.now() + 7 * 86_400_000);

  await expect(page.getByText(meeting, { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Assessment criteria" })
      .getByRole("term")
      .filter({ hasText: /^Community connection$/ }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: exampleRoundTitle, exact: true })).toBeVisible();
  await expect(page.getByText("Decisions pending", { exact: true })).toBeVisible();

  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("round-details.png"), fullPage: true });

  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();

  await page.getByRole("tab", { name: "Overview", exact: true }).focus();

  await expect(page.getByRole("tab", { name: "Overview", exact: true })).toBeFocused();

  await page.keyboard.press("ArrowRight");

  await expect(page.getByRole("tab", { name: /Applications/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await review.focus();

  await expect(review).toHaveCSS("outline-style", "solid");
  await expect(review).toHaveCSS("outline-width", "2px");
  await expect(review).toHaveCSS("text-decoration-line", "underline");

  await page.keyboard.press("Enter");

  await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Workshop Saturdays", exact: true }),
  ).toBeVisible();

  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: exampleRoundTitle })
    .click();

  await expect(page).toHaveURL(/section=applications/);
  await expect(page.getByRole("tab", { name: /Applications/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await page.getByRole("link", { name: "Workshop Saturdays", exact: true }).click();

  await expect(
    page.getByRole("region", { name: "Applicant submission", exact: true }),
  ).toBeVisible();
});

test("round list restores its position and keeps application drafts independent", async ({
  page,
}, testInfo) => {
  await page.setViewportSize(
    testInfo.project.name === "desktop"
      ? { width: 1280, height: 440 }
      : { width: 390, height: 640 },
  );
  await openDemoRound(page, true);

  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();

  const backToRound = () =>
    page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: exampleRoundTitle })
      .click();

  await page.getByRole("link", { name: "Workshop Saturdays" }).scrollIntoViewIfNeeded();
  const listPosition = await page.evaluate(() => window.scrollY);

  expect(listPosition).toBeGreaterThan(0);

  await page.getByRole("link", { name: "Workshop Saturdays" }).click();

  await page.getByRole("button", { name: "All assessments", exact: true }).click();
  await page.getByRole("button", { name: "Edit recommendation for Workshop Saturdays" }).click();
  const reasoning = page.getByRole("textbox", { name: "Reasoning", exact: true });
  await reasoning.fill("A draft for Workshop Saturdays.");
  await backToRound();

  await expect(page).toHaveURL(/section=applications/);
  await expect(page.getByRole("tab", { name: /Applications/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(listPosition);

  await page.getByRole("link", { name: "Ride Together" }).click();

  await expect(page.getByRole("form")).toHaveCount(0);

  await page.getByRole("button", { name: "All assessments", exact: true }).click();
  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("application-navigation.png") });
  await page.getByRole("button", { name: "Edit recommendation for Ride Together" }).click();
  await reasoning.fill("A separate draft for Ride Together.");
  await backToRound();
  await page.getByRole("link", { name: "Workshop Saturdays" }).click();

  await expect(page.getByRole("form")).toHaveCount(0);

  await page.getByRole("button", { name: "All assessments", exact: true }).click();

  await expect(
    page.getByRole("button", { name: /Resume editing recommendation for/ }),
  ).toBeVisible();

  await page.screenshot({ path: testInfo.outputPath("resume-editing.png") });
  await page.getByRole("button", { name: /Resume editing recommendation for/ }).click();

  await expect(reasoning).toHaveValue("A draft for Workshop Saturdays.");

  await backToRound();
  await page.getByRole("link", { name: "Ride Together" }).click();

  await expect(page.getByRole("form")).toHaveCount(0);

  await page.getByRole("button", { name: "All assessments", exact: true }).click();
  await page.getByRole("button", { name: /Resume editing recommendation for/ }).click();

  await expect(reasoning).toHaveValue("A separate draft for Ride Together.");

  await checkPage(page);
});

test(
  "demo guidance stays optional and reset confirmation uses the product theme",
  { tag: "@cross-browser" },
  async ({ page }, testInfo) => {
    await openGuidedDemo(page);
    const guide = page.getByRole("dialog", { name: "Demo guide", exact: true });
    const launcher = page.getByRole("button", { name: "Demo guide", exact: true });

    await expect(guide).toBeVisible();
    // Guided entry opens the first chapter: Workshop Saturdays' reviews.
    await expect(page).toHaveURL(/\/applications\/[^/?]+\?tab=reviews&guide=workshop$/);
    await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();
    await expect(guide.getByRole("heading", { name: "Before the committee meets" })).toBeVisible();
    const chapters = guide.getByRole("list").getByRole("link");
    await expect(chapters).toHaveText([
      "What changed",
      "A cited AI reading",
      "Commit within budget",
      "See the trail",
      "How last round closed",
    ]);
    await expect(guide.getByRole("link", { name: "What changed" })).toHaveAttribute(
      "href",
      /\/applications\/[^/?]+\?tab=reviews$/,
    );
    await expect(guide.getByRole("link", { name: "Exit demo" })).toBeVisible();
    await expect(guide.getByRole("button", { name: "Reset demo", exact: true })).toBeVisible();
    await expect(page.getByText("Demo with fictional data", { exact: true })).toHaveCount(0);

    if (testInfo.project.use.isMobile) {
      for (const link of await guide.getByRole("link").all()) {
        // Layout size excludes fractional transforms during the popover's entrance.
        expect(
          await link.evaluate((node) => (node as HTMLElement).offsetHeight),
        ).toBeGreaterThanOrEqual(44);
      }
    }

    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("demo-guide.png") });
    await page.keyboard.press("Escape");

    await expect(guide).toHaveCount(0);

    await launcher.focus();
    await page.keyboard.press("Enter");

    await expect(guide).toBeVisible();

    await page.keyboard.press("Escape");

    await expect(launcher).toBeFocused();

    await page.getByRole("button", { name: "All assessments", exact: true }).click();

    await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();
    await expect(guide).toHaveCount(0);

    await launcher.click();
    await guide.getByRole("button", { name: "Reset demo", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Reset the demo?" });

    await expect(dialog).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-product-theme", "");
    expect(
      await dialog.evaluate((node) =>
        getComputedStyle(node).getPropertyValue("--background").trim(),
      ),
    ).toMatch(/^#(?:fff|ffffff)$/i);

    await checkPage(page);
    await dialog.getByRole("button", { name: "Keep my changes", exact: true }).click();

    await expect(dialog).toHaveCount(0);

    await launcher.click();
    await guide.getByRole("link", { name: "Exit demo" }).click();

    await expect(page).toHaveURL(`${appOrigin}/`);
    await expect(page.locator("html")).not.toHaveAttribute("data-product-theme");

    await checkPage(page);
  },
);

test("demo guidance returns to its named scenario from another application", async ({ page }) => {
  await openDemoApplication(page, "Ride Together");
  const workspacePath = new URL(page.url()).pathname.split("/applications/")[0]!;
  const documentRequests: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      documentRequests.push(request.url());
    }
  });
  await page.getByRole("button", { name: "Demo guide", exact: true }).click();
  const guide = page.getByRole("dialog", { name: "Demo guide", exact: true });

  await expect(guide).toContainText("Dana Reed prepared this round and is now on leave");
  await guide.getByRole("link", { name: "What changed" }).click();

  await expect(page).toHaveTitle("Workshop Saturdays · Merit");
  expect(new URL(page.url()).pathname.split("/applications/")[0]).toBe(workspacePath);
  await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();
  await expect(guide).toHaveCount(0);

  await page.getByRole("button", { name: "Demo guide", exact: true }).click();
  await guide.getByRole("link", { name: "What changed" }).click();

  await expect(guide).toHaveCount(0);
  await expect(page).toHaveURL(/\/applications\/workshop-saturdays-[^/?]+\?tab=reviews$/);

  await page.getByRole("button", { name: "Demo guide", exact: true }).click();
  await guide.getByRole("link", { name: "Commit within budget" }).click();

  await expect(page).toHaveTitle("Harbour Choir · Merit");
  await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();
  await expect(guide).toHaveCount(0);
  expect(new URL(page.url()).pathname.split("/applications/")[0]).toBe(workspacePath);
  expect(documentRequests).toEqual([]);
  await checkPage(page);

  await page.getByRole("button", { name: "Demo guide", exact: true }).click();
  await guide.getByRole("link", { name: "See the trail" }).click();

  await expect(page).toHaveURL(`${workspacePath}/activity`);
  await expect(page.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
  await expect(page.getByText("Decision amended").first()).toBeVisible();
  await expect(guide).toHaveCount(0);
  expect(documentRequests).toEqual([]);
  await checkPage(page);

  await page.getByRole("button", { name: "Demo guide", exact: true }).click();
  await guide.getByRole("link", { name: "How last round closed" }).click();

  await expect(page).toHaveTitle(/^Local Connections \d{4} · Merit$/);
  expect(new URL(page.url()).pathname.split("/rounds/")[0]).toBe(workspacePath);
  const closed = page.getByRole("region", { name: "How the round closed", exact: true });
  await expect(closed).toContainText("€26,000 of €40,000");
  await expect(closed).toContainText("Recorded by Dana Reed");
  await expect(closed.getByRole("link", { name: "Walking Football" })).toBeVisible();
  await expect(guide).toHaveCount(0);
  expect(documentRequests).toEqual([]);
  await checkPage(page);
});

test("product theme is present in server-rendered HTML", async ({ request }) => {
  const response = await request.get("/demo/workshop-saturdays");

  expect(response.ok()).toBe(true);
  expect(await response.text()).toMatch(/<html[^>]*data-product-theme/);
});

test(
  "page recovery preserves the active demo workspace navigation",
  { tag: "@cross-browser" },
  async ({ page, browserErrors }, testInfo) => {
    await page.goto("/app");

    await expect(page.getByRole("heading", { name: "Sign in to your workspace" })).toBeVisible();
    await expect(page.getByRole("main")).toBeFocused();

    const root = await openDemo(page);
    await expect(page.getByRole("main")).toBeFocused();
    await page.goto(`${root}/applications/missing`);

    await expect(page.getByRole("heading", { name: "Application not available" })).toBeVisible();
    // AppPage focuses main after hydration; navigation links must be interactive.
    await expect(page.getByRole("main")).toBeFocused();

    await openNavigation(page);

    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();

    await page.getByRole("link", { name: "Funding rounds", exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`${root}/rounds$`));
    await expect(page.getByRole("heading", { name: "Funding rounds", exact: true })).toBeVisible();

    browserErrors.splice(0).forEach((error) =>
      expect(error).toMatchObject({
        type: "console",
        message: expect.stringMatching(/Failed to load resource.*404/),
      }),
    );
    await checkPage(page);
    await page.screenshot({ path: testInfo.outputPath("demo-recovery.png") });
  },
);

test("workspace URLs preserve review state and canonicalize stale titles", async ({
  page,
}, testInfo) => {
  await openDemoApplication(page, "Workshop Saturdays", true);
  const canonical = new URL(page.url());
  const publicId = canonical.pathname.split("-").at(-1)!;
  const prefix = canonical.pathname.slice(0, canonical.pathname.lastIndexOf("/") + 1);
  await page.goto(`${prefix}previous-name-${publicId}?tab=reviews`);

  await expect(page).toHaveURL(canonical.href);
  await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();
  await expect(page.getByRole("region", { name: /^Reviewer assessments/ })).toBeVisible();

  await page.getByRole("button", { name: /^Reference material:/ }).click();
  await page.getByRole("menuitem", { name: "Applicant submission", exact: true }).click();

  await expect(
    page.getByRole("region", { name: "Applicant submission", exact: true }),
  ).toBeVisible();

  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("workspace-application.png") });
  await page.getByRole("link", { name: exampleRoundTitle, exact: true }).click();

  await expect(page).toHaveURL(
    /\/app\/demo-[^/]+\/rounds\/local-connections-\d{4}-[^/?]+\?section=applications$/,
  );
});

const guideTitles = {
  "/docs/quickstart": "Explore the demo",
  "/docs/workspaces": "Join a workspace",
  "/docs/rounds": "Prepare a funding round",
  "/docs/applications": "Record and revise applications",
  "/docs/contacts": "Manage contacts",
  "/docs/decisions": "Record committee decisions",
  "/docs/recommendations": "Review and recommend",
  "/docs/reviews": "Complete a review",
  "/docs/team": "Manage your team",
  "/docs/mcp": "Connect through MCP",
} satisfies Record<Extract<FileRouteTypes["to"], `/docs/${string}`>, string>;

const readDocsPage = (page: Page) =>
  page.evaluate(() => {
    const { origin, pathname } = window.location;
    const links = Array.from(document.links, (anchor) => new URL(anchor.href))
      .filter(
        (url) =>
          url.origin === origin && (url.pathname === "/docs" || url.pathname.startsWith("/docs/")),
      )
      .map((url) => url.pathname.replace(/\/$/, "") + decodeURIComponent(url.hash));
    const targets = Array.from(
      document.querySelectorAll("[id]"),
      (element) => `${pathname}#${element.id}`,
    );
    return { pathname, links, targets: [pathname, ...targets] };
  });

test("docs topics, section links, and examples work across screen sizes @cross-browser", async ({
  page,
}, testInfo) => {
  const checkContents = async () => {
    const headings = page.getByRole("article").getByRole("heading", { level: 2 });
    const ids = await headings.evaluateAll((elements) => elements.map((element) => element.id));

    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);

    for (const id of ids) {
      await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
    }

    const contents = page.getByRole("navigation", { name: "On this page", includeHidden: true });

    await expect(contents).toHaveCount(2);

    for (const navigation of await contents.all()) {
      const targets = await navigation
        .getByRole("link", { includeHidden: true })
        .evaluateAll((links) => links.map((link) => link.getAttribute("href")));

      expect(targets).toEqual(ids.map((id) => `#${id}`));
    }
  };

  await page.goto("/docs");

  await expect(page).toHaveTitle("Docs · Merit");
  await expect(page.locator('a[href="/docs/administration"]')).toHaveCount(0);
  expect((await page.request.get("/docs/administration")).status()).toBe(404);

  const directoryLinks = await page
    .getByRole("article")
    .getByRole("link")
    .evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")));
  expect(directoryLinks).toEqual(expect.arrayContaining(Object.keys(guideTitles)));
  const docs = [await readDocsPage(page)];

  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("docs-overview.png") });
  await page.getByRole("link", { name: "Read the demo walkthrough", exact: true }).click();

  const { "/docs/quickstart": walkthroughTitle, ...otherGuides } = guideTitles;
  await expect(page).toHaveTitle(`${walkthroughTitle} · Merit`);
  await expect(page.getByRole("link", { name: "Try Workshop Saturdays" })).toHaveAttribute(
    "href",
    "/demo/workshop-saturdays",
  );

  await checkContents();
  docs.push(await readDocsPage(page));
  await checkPage(page);

  for (const [path, title] of Object.entries(otherGuides)) {
    if (testInfo.project.use.isMobile) {
      await page.locator("summary").filter({ hasText: "Browse docs" }).click();
    }
    const navigation = page
      .getByRole("navigation", { name: "Documentation topics" })
      .filter({ visible: true });
    await navigation.getByRole("link", { name: title, exact: true }).click();

    await expect(page).toHaveURL(path);

    const activeLinks = page
      .getByRole("navigation", { name: "Documentation topics" })
      .filter({ visible: true })
      .locator('a[aria-current="page"]');

    if (!testInfo.project.use.isMobile) {
      await expect(activeLinks).toHaveCount(1);
    }
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page).toHaveTitle(`${title} · Merit`);

    await checkContents();
    docs.push(await readDocsPage(page));
    await checkPage(page);

    if (testInfo.project.use.isMobile) {
      await expect(page.locator("details").first()).not.toHaveAttribute("open");
    }
  }

  const targets = new Set(docs.flatMap((doc) => doc.targets));
  for (const { pathname, links } of docs) {
    for (const href of new Set(links)) {
      expect(targets, `Broken documentation link from ${pathname} to ${href}`).toContain(href);
    }
  }

  await page.goto("/docs/reviews");
  await page.getByRole("link", { name: "Complete your review through an MCP client" }).click();

  await expect(page).toHaveURL(/\/docs\/mcp#first-request$/);
  await expect(page.locator("#first-request")).toBeInViewport();

  await page.goto("/docs/rounds#applications");
  await page.getByRole("link", { name: "Learn how to record and prepare an application" }).click();

  await expect(page).toHaveURL(/\/docs\/applications$/);

  const contactGuide = page.getByRole("link", { name: "Understand shared contact details" });
  await contactGuide.focus();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(/\/docs\/contacts#details$/);
  await expect(page.locator("#details")).toBeInViewport();
  await page.getByRole("link", { name: "Record or update an application’s contact" }).click();

  await expect(page).toHaveURL(/\/docs\/applications#prepare$/);
  await expect(page.locator("#prepare")).toBeInViewport();

  await page.goto("/docs/rounds#revisions");
  await page.getByRole("link", { name: "Follow the correction and revision steps" }).click();

  await expect(page).toHaveURL(/\/docs\/applications#revisions$/);
  await expect(
    page.getByRole("heading", { level: 2, name: /^Correct or revise recorded material/ }),
  ).toBeInViewport();

  await page.goto("/docs/recommendations#budget");

  await expect(page.locator("#budget")).toBeInViewport();

  const budgetExample = page.locator('section[aria-labelledby="budget"]').getByRole("table");

  await expect(budgetExample.getByRole("row", { name: "Fund €24,000", exact: true })).toBeVisible();
  await expect(
    budgetExample.getByRole("row", { name: "Remaining if approved €8,000", exact: true }),
  ).toBeVisible();

  await page.screenshot({ path: testInfo.outputPath("docs-budget.png"), fullPage: true });
});

test("docs recommendation example previews, saves, and resets without changing stored work", async ({
  page,
}, testInfo) => {
  await openDemoApplication(page, "Neighbour Table");
  await page.getByRole("button", { name: "Edit recommendation for Neighbour Table" }).click();
  await page
    .getByRole("textbox", { name: "Reasoning", exact: true })
    .fill("Keep the saved workspace recommendation.");
  await page.getByRole("button", { name: "Save recommendation", exact: true }).click();

  await expect(
    page.getByText("Keep the saved workspace recommendation.", { exact: true }),
  ).toBeVisible();

  const workspaceApplication = page.url();
  await page.goto("/docs/recommendations#budget");
  const example = page.getByRole("group", { name: "Try a different recommendation", exact: true });
  const edit = example.getByRole("button", { name: "Edit recommendation for Neighbour Table" });
  await expect(edit).toHaveText("Edit recommendation");
  await edit.click();
  const position = example.getByRole("button", { name: /Recommendation$/ });
  const amount = example.getByRole("textbox", { name: "Proposed allocation" });
  const preview = example.getByRole("status", { name: "Budget preview" });

  await expectBudgetPreview(preview, "Remaining with draft", "€8,000");

  await amount.fill("40000");

  await expectBudgetPreview(preview, "Over budget with draft", "€8,000");

  await checkPage(page);
  await example.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("docs-recommendation-example.png") });

  await position.click();
  await page.getByRole("option", { name: "Defer", exact: true }).click();

  await expect(amount).toHaveCount(0);
  await expectBudgetPreview(preview, "Remaining with draft", "€32,000");

  await example.getByRole("textbox", { name: "Reasoning" }).fill("Wait for the next round.");
  await example.getByRole("button", { name: "Save recommendation" }).click();

  await expect(example.getByRole("form")).toHaveCount(0);
  await expect(example.getByText("Wait for the next round.", { exact: true })).toBeVisible();
  await expect(edit).toBeFocused();

  await page.keyboard.press("Enter");

  await expectBudgetPreview(preview, "Remaining with draft", "€32,000");

  await example.getByRole("textbox", { name: "Reasoning" }).fill("Discard this change.");
  await example.getByRole("button", { name: "Discard changes", exact: true }).click();

  await expect(example.getByText("Wait for the next round.", { exact: true })).toBeVisible();

  await page.reload();
  await edit.click();

  await expect(amount).toHaveValue("24000.00");
  await expectBudgetPreview(preview, "Remaining with draft", "€8,000");

  await page.goto(workspaceApplication);

  await expect(
    page.getByText("Keep the saved workspace recommendation.", { exact: true }),
  ).toBeVisible();
});

test("docs contents follow reading position and close after section selection @cross-browser", async ({
  page,
}, testInfo) => {
  const contents = page.getByRole("navigation", { name: "On this page", includeHidden: true });
  const currentLinks = contents.locator('a[aria-current="location"]');

  const expectCurrent = async (id: string) => {
    await expect(currentLinks).toHaveCount(2);

    for (const link of await currentLinks.all()) {
      await expect(link).toHaveAttribute("href", `#${id}`);
    }
  };

  const chooseSection = async (name: string) => {
    if (testInfo.project.use.isMobile) {
      await page.getByText("On this page", { exact: true }).filter({ visible: true }).click();
    }
    const link = contents.filter({ visible: true }).getByRole("link", { name, exact: true });
    await link.focus();
    await page.keyboard.press("Enter");
  };

  await page.goto("/docs/recommendations#budget");
  await expectCurrent("budget");
  const historyLength = await page.evaluate(() => history.length);
  await page.locator("#reviews").evaluate((heading) => heading.scrollIntoView());
  await expectCurrent("reviews");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expectCurrent("saving");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectCurrent("application");

  await expect(page).toHaveURL(/\/docs\/recommendations#budget$/);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);

  await chooseSection("Understand review status");

  await expect(page).toHaveURL(/#reviews$/);
  await expect(page.locator("#reviews")).toBeFocused();
  await expect(page.locator("#reviews")).toBeInViewport();

  await expectCurrent("reviews");

  if (testInfo.project.use.isMobile) {
    await expect(page.getByRole("article").locator("details")).not.toHaveAttribute("open");
  }

  await chooseSection("Check the budget effect");

  await expect(page.locator("#budget")).toBeFocused();

  await expectCurrent("budget");
  await page.goBack();

  await expect(page).toHaveURL(/#reviews$/);

  await expectCurrent("reviews");
  await checkPage(page);
  await page.screenshot({ path: testInfo.outputPath("docs-current-section.png") });

  await page.goto("/docs/workspaces");
  await expectCurrent("joining");
  await chooseSection("Find and switch workspaces");

  await expect(page.locator("#switching")).toBeFocused();
  await expect(page.locator("#switching")).toBeInViewport();

  await expectCurrent("switching");
});

test("MCP URL copy confirms success and explains clipboard failure", async ({ page }, testInfo) => {
  await page.goto("/docs/mcp");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          (window as Window & { copiedDocsUrl?: string }).copiedDocsUrl = value;
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Copy URL", exact: true }).click();

  await expect(page.getByRole("status")).toHaveText("URL copied");
  expect(
    await page.evaluate(() => (window as Window & { copiedDocsUrl?: string }).copiedDocsUrl),
  ).toBe(`${appOrigin}/mcp/workspace`);
  await expect(page).toHaveTitle("Connect through MCP · Merit");

  await page.screenshot({ path: testInfo.outputPath("mcp-guide.png"), fullPage: true });
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("Clipboard unavailable");
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Copy URL", exact: true }).click();

  await expect(page.getByRole("status")).toHaveText("Copy failed. Select and copy the URL above.");
});

test("demo visitors have independent saved work and reset replaces only the current workspace", async ({
  page,
  newContext,
  browserErrors,
}) => {
  test.setTimeout(90_000);
  await openDemoApplication(page, "Neighbour Table");
  const firstApplication = page.url();
  await page.getByRole("button", { name: "Edit recommendation for Neighbour Table" }).click();
  await page
    .getByRole("textbox", { name: "Reasoning", exact: true })
    .fill("A recommendation saved by this visitor.");
  await page.getByRole("button", { name: "Save recommendation", exact: true }).click();

  await expect(
    page.getByText("A recommendation saved by this visitor.", { exact: true }),
  ).toBeVisible();

  const otherContext = await newContext();

  try {
    const other = await otherContext.newPage();
    await openDemoApplication(other, "Neighbour Table");
    const otherApplication = other.url();

    expect(otherApplication).not.toBe(firstApplication);
    await expect(
      other.getByText("A recommendation saved by this visitor.", { exact: true }),
    ).toHaveCount(0);

    await page.goto("/demo");

    await expect(page).toHaveURL(/\/app\/demo-[^/]+\/rounds$/);

    await page.goto(firstApplication);
    await expect(page.getByRole("button", { name: "Demo guide", exact: true })).toBeEnabled();

    await expect(
      page.getByText("A recommendation saved by this visitor.", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Edit recommendation for Neighbour Table" }).click();
    await page
      .getByRole("textbox", { name: "Reasoning", exact: true })
      .fill("Unfinished before demo reset.");
    await expect.poll(() => localRecovery(page)).toContain("Unfinished before demo reset.");
    const [draft] = await localDrafts(page);
    const accountScope = draft?.scope.split(":demo:")[0];
    if (
      !accountScope ||
      draft?.scope !== `${accountScope}:demo:${new URL(firstApplication).pathname.split("/")[2]}`
    ) {
      throw new Error("Expected the current visitor's demo draft.");
    }
    await page.evaluate(
      (scope) =>
        new Promise<void>((resolve, reject) => {
          sessionStorage.setItem(`merit:drafts:v1:${scope}:recommendations`, "preserved");
          const request = indexedDB.open("merit-drafts");
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction("drafts", "readwrite");
            transaction.objectStore("drafts").put({
              scope,
              kind: "recommendations",
              key: "real-workspace/application",
              token: crypto.randomUUID(),
              version: 1,
              value: { reasoning: "Preserve real-account writing." },
            });
            transaction.onerror = () => reject(transaction.error);
            transaction.oncomplete = () => {
              db.close();
              resolve();
            };
          };
        }),
      accountScope,
    );

    await page.getByRole("button", { name: "Demo guide", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Demo guide", exact: true })
      .getByRole("button", { name: "Reset demo", exact: true })
      .click();
    const confirm = page
      .getByRole("dialog", { name: "Reset the demo?" })
      .getByRole("button", { name: "Reset demo", exact: true });
    await confirm.click();

    await expect(page).toHaveURL(/\/app\/demo-[^/]+\/rounds$/);

    const replacementRoot = new URL(page.url()).pathname.replace(/\/rounds$/, "");

    expect(new URL(firstApplication).pathname.startsWith(`${replacementRoot}/`)).toBe(false);
    await expect.poll(() => localRecovery(page)).not.toContain("Unfinished before demo reset.");
    await expect.poll(() => localRecovery(page)).toContain("Preserve real-account writing.");
    expect(
      await page.evaluate(
        (scope) => sessionStorage.getItem(`merit:drafts:v1:${scope}:recommendations`),
        accountScope,
      ),
    ).toBe("preserved");

    await page.goto(firstApplication);

    // The replaced demo workspace is gone, so its frame recovers to the replacement.
    await expect(page.getByRole("heading", { name: "Workspace not available" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to Merit" })).toHaveAttribute(
      "href",
      `${replacementRoot}/rounds`,
    );

    await other.reload();

    await expect(other).toHaveURL(otherApplication);
    await expect(
      other.getByRole("heading", { name: "Neighbour Table", exact: true }),
    ).toBeVisible();

    browserErrors.splice(0).forEach((error) =>
      expect(error).toMatchObject({
        type: "console",
        message: expect.stringMatching(/Failed to load resource.*404/),
      }),
    );
  } finally {
    await otherContext.close();
  }
});

for (const action of ["Save recommendation", "Discard changes"] as const) {
  test(`retains both recommendation copies when recovery fails and the user chooses ${action}`, async ({
    page,
  }) => {
    await openDemoApplication(page, "Workshop Saturdays", true);
    const edit = /^(Edit|Resume editing) recommendation for Workshop Saturdays$/;
    const peerWriting = "Writing from the first tab.";
    const localWriting = "Writing entered during the outage.";
    await page.getByRole("button", { name: edit }).click();
    await page.getByRole("textbox", { name: "Reasoning" }).fill(peerWriting);
    await expect.poll(() => localRecovery(page)).toContain(peerWriting);

    const local = await page.context().newPage();
    await local.addInitScript(() => {
      // oxlint-disable-next-line typescript/unbound-method -- The wrapper forwards the original store receiver with call.
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === "scopes" && !sessionStorage.getItem("restore-storage")) {
          throw new DOMException("Simulated unavailable storage", "UnknownError");
        }
        return get.call(this, key);
      };
    });
    await local.goto(page.url());
    await expect(local.getByRole("main")).toBeFocused();
    await local.getByRole("button", { name: edit }).click();
    const text = local.getByRole("textbox", { name: "Reasoning" });
    const storageWarning = local.getByText(/Draft recovery is unavailable in this browser/).first();
    await expect(storageWarning).toBeHidden();
    await text.fill("Editing");
    await expect(storageWarning).toBeVisible();
    await local.evaluate(() => sessionStorage.setItem("restore-storage", "yes"));
    await text.fill(localWriting);
    await expect(local.getByText(/Your edits remain here. Save or discard/)).toBeVisible();
    await expect(text).toHaveValue(localWriting);
    await expect(page.getByRole("textbox", { name: "Reasoning" })).toHaveValue(peerWriting);

    await local.getByRole("button", { name: action, exact: true }).click();
    if (action === "Save recommendation") {
      await expect(local.getByText(localWriting, { exact: true }).first()).toBeVisible();
    }
    await local.getByRole("button", { name: /Resume editing recommendation/ }).click();
    await expect(text).toHaveValue(peerWriting);
    await expect.poll(() => localRecovery(page)).toContain(peerWriting);
    await local.close();
  });
}
