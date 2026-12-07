import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

import { createFundingApplication } from "@merit/applications/server";
import { createNavigationService } from "@merit/grantmaking/server";
import { createFundingRound } from "@merit/rounds/server";
import { settleAnimations } from "@merit/test-support/browser";
import { openNavigation, closeNavigation } from "@merit/test-support/browser/navigation";

import { exampleRoundTitle } from "./demo-navigation.ts";
import { workspaceOrigin } from "./ports.ts";
import { test, expect } from "./workspace-test.ts";

/**
 * The position of the element that scrolls the page at this viewport: the first named region that
 * overflows on a wide screen, the window when the layout is compact.
 */
const scrollPosition = (page: Page, regions: readonly string[]) =>
  page.evaluate((selectors) => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (
        element &&
        element.scrollHeight > element.clientHeight &&
        /auto|scroll/.test(getComputedStyle(element).overflowY)
      ) {
        return element.scrollTop;
      }
    }
    return window.scrollY;
  }, regions);

const scrollBy = (page: Page, regions: readonly string[], top: number) =>
  page.evaluate(
    ({ selectors, top }) => {
      for (const selector of selectors) {
        const element = document.querySelector(selector);
        if (
          element &&
          element.scrollHeight > element.clientHeight &&
          /auto|scroll/.test(getComputedStyle(element).overflowY)
        ) {
          element.scrollTop = top;
          return;
        }
      }
      window.scrollTo(0, top);
    },
    { selectors: regions, top },
  );

const mainRegion = ['[data-scroll-restoration-id="main"]'];
const roundRegions = [
  '[data-scroll-restoration-id="properties-layout"]',
  '[data-scroll-restoration-id="properties"]',
  '#main [role="tabpanel"]',
];

/** Enough applications that a list overflows a desktop viewport, sorted ahead of the others. */
const addPrecedingApplications = async (
  db: Parameters<typeof createFundingApplication>[0],
  roundTitle: string,
  count: number,
) => {
  const [round] = await db
    .execute<{ id: string }>(sql`select id from funding_rounds where title = ${roundTitle}`)
    .then((result) => result.rows);
  for (let index = 0; index < count; index += 1) {
    const created = await createFundingApplication(
      db,
      { userId: "dana" },
      {
        workspaceSlug: "alder",
        publicId: round!.id,
        requestId: randomUUID(),
        title: `Zinnia ${String(index + 1).padStart(2, "0")}`,
      },
    );
    expect(created.status).toBe("ok");
  }
};

test("the landing invitation leads to the reviewer and MCP guides", async ({ page }) => {
  await page.goto("/");
  const invitation = page.getByRole("region", { name: "See how the pieces fit together." });
  // The request button enables on hydration, so the links below navigate on the client.
  await expect(
    invitation.getByRole("button", { name: "Request an invitation", exact: true }),
  ).toBeEnabled();

  await invitation.getByRole("link", { name: "Reviewers join by invitation", exact: true }).click();
  await expect(page).toHaveURL(/\/docs\/reviews$/);

  await page.goBack();
  await invitation.getByRole("link", { name: "through MCP", exact: true }).click();
  await expect(page).toHaveURL(/\/docs\/mcp$/);
});

test("deleting preparation returns to the workspace applications list", async ({
  page,
  workspaceDatabase,
}) => {
  const db = drizzle(workspaceDatabase);
  const actor = { userId: "dana" };
  const round = await createFundingRound(db, actor, {
    workspaceSlug: "alder",
    requestId: randomUUID(),
    title: "Intake",
  });
  if (round.status !== "ok") {
    throw new Error("Could not create the round fixture");
  }
  const application = await createFundingApplication(db, actor, {
    workspaceSlug: "alder",
    publicId: round.publicId,
    requestId: randomUUID(),
    title: "Unused preparation",
  });
  if (application.status !== "ok") {
    throw new Error("Could not create the application fixture");
  }
  await page.goto(
    `/app/alder/applications/unused-preparation-${application.publicId}?from=applications&round=${round.publicId}&sort=application&direction=descending`,
  );
  await expect(page.getByRole("main")).toBeFocused();
  await page.getByRole("button", { name: "Application actions" }).click();
  await page.getByRole("menuitem", { name: "Delete application", exact: true }).click();
  const [deletion] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.request().headers()["x-tsr-serverfn"] === "true",
    ),
    page
      .getByRole("dialog", { name: "Delete application" })
      .getByRole("button", { name: "Delete application", exact: true })
      .click(),
  ]);
  expect(await deletion.headerValue("cache-control")).toBe("private, no-store");
  await expect(page).toHaveURL(
    `/app/alder/applications?round=${round.publicId}&sort=application&direction=descending`,
  );
  await expect(page.getByText("No applications in this round yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Unused preparation", exact: true })).toHaveCount(0);
});

test(
  "workspace applications preserve round filtering, sorting, and return position",
  { tag: "@cross-browser" },
  async ({ page, workspaceDatabase }, testInfo) => {
    const db = drizzle(workspaceDatabase);
    const actor = { userId: "dana" };
    const round = await createFundingRound(db, actor, {
      workspaceSlug: "alder",
      requestId: randomUUID(),
      title: "Community grants 2028",
    });
    expect(round.status).toBe("ok");
    if (round.status !== "ok") {
      throw new Error("Could not create the round fixture");
    }
    await createFundingApplication(db, actor, {
      workspaceSlug: "alder",
      publicId: round.publicId,
      requestId: randomUUID(),
      title: "Next year's meals",
    });
    const preceding = 25;
    // This year's four applications, last year's three in its ended round, and the new one.
    const total = 4 + 3 + 1 + preceding;
    await addPrecedingApplications(db, exampleRoundTitle, preceding);
    await page.goto("/app/alder/rounds");
    await expect(page.getByRole("main")).toBeFocused();
    const navigation = await openNavigation(page);
    await navigation.getByRole("link", { name: "Applications", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Applications", exact: true })).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: `${total} of ${total} applications` }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Next year's meals", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add application", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("button", { name: "Round All rounds", exact: true }).click();
    await page.getByRole("option", { name: exampleRoundTitle, exact: true }).click();
    await expect(page.getByRole("button", { name: `Round ${exampleRoundTitle}` })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("status").filter({ hasText: `${4 + preceding} of ${total} applications` }),
    ).toBeVisible();
    if (testInfo.project.use.isMobile) {
      await page.getByRole("button", { name: /Sort applications/ }).click();
      await page.getByRole("option", { name: "Application (descending)", exact: true }).click();
      // Closing the select restores focus and scrolls the trigger into view.
      await expect(page.getByRole("button", { name: /Sort applications/ })).toBeFocused();
    } else {
      const sort = page.getByRole("button", { name: "Application", exact: true });
      const column = page.getByRole("columnheader", { name: "Application", exact: true });
      await sort.click();
      await expect(column).toHaveAttribute("aria-sort", "ascending");
      await sort.click();
      await expect(column).toHaveAttribute("aria-sort", "descending");
    }
    await expect(page).toHaveURL(/[?&]direction=descending(?:&|$)/);
    const listUrl = page.url();
    await page.getByRole("link", { name: "Neighbour Table", exact: true }).scrollIntoViewIfNeeded();
    const position = await scrollPosition(page, mainRegion);
    expect(position).toBeGreaterThan(0);
    await page.getByRole("link", { name: "Neighbour Table", exact: true }).click();
    await expect(page.getByRole("main")).toBeFocused();
    await page.getByRole("button", { name: "Manage reviews", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Applications", exact: true })
      .click();
    await expect(page).toHaveURL(listUrl);
    await expect.poll(() => scrollPosition(page, mainRegion)).toBe(position);
    await expect(page.getByRole("main")).toBeFocused();
    await expect(
      page.getByRole("status").filter({ hasText: `${4 + preceding} of ${total} applications` }),
    ).toBeVisible();
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelector('[data-scroll-restoration-id="main"]')?.scrollTo(0, 0);
    });
    await page.screenshot({
      path: testInfo.outputPath("workspace-applications.png"),
      fullPage: true,
    });
    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
        .violations,
    ).toEqual([]);

    await page.getByRole("button", { name: /New application in/ }).click();
    await page.getByRole("option", { name: "Community grants 2028", exact: true }).click();
    await page.getByRole("button", { name: "Add application", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: /Project title/ }).fill("New community project");
    await dialog.getByRole("button", { name: "Add application", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "New community project", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("link", { name: "Applications", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Applications", exact: true })
      .click();
    await expect(page).toHaveURL(listUrl);
    await expect(
      page.getByRole("status").filter({ hasText: `${4 + preceding} of ${total + 1} applications` }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  },
);

test("workspace contacts return to the filtered directory and its scroll position", async ({
  page,
  workspaceDatabase,
}) => {
  const [organization] = (
    await workspaceDatabase.query<{ id: string }>(
      "SELECT id FROM organizations WHERE slug = 'alder'",
    )
  ).rows;
  for (let index = 1; index <= 40; index += 1) {
    await workspaceDatabase.query(
      "INSERT INTO contacts (id, organization_id, name, email, affiliation) VALUES ($1,$2,$3,$4,'')",
      [
        randomUUID(),
        organization!.id,
        `Scroll Contact ${String(index).padStart(2, "0")}`,
        `scroll-${index}@example.test`,
      ],
    );
  }
  await page.goto("/app/alder/contacts?q=scroll");
  await expect(page.getByRole("main")).toBeFocused();
  const last = page.getByRole("link", { name: "Scroll Contact 40", exact: true });
  await last.scrollIntoViewIfNeeded();
  const position = await scrollPosition(page, mainRegion);
  expect(position).toBeGreaterThan(0);
  const listUrl = page.url();

  await last.click();
  await expect(page.getByRole("heading", { level: 1, name: "Scroll Contact 40" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Contacts", exact: true })
    .click();
  await expect(page).toHaveURL(listUrl);
  await expect.poll(() => scrollPosition(page, mainRegion)).toBe(position);

  await page.getByRole("link", { name: "Scroll Contact 40", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Scroll Contact 40" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(listUrl);
  await expect.poll(() => scrollPosition(page, mainRegion)).toBe(position);
});

test(
  "workspace and administration share accessible desktop and compact navigation",
  { tag: "@cross-browser" },
  async ({ page, context }, testInfo) => {
    await context.addCookies([{ name: "merit-local-person", value: "dana", url: workspaceOrigin }]);
    await page.goto("/app/alder/rounds");

    await expect(page.getByRole("main")).toBeFocused();

    await page.screenshot({ path: testInfo.outputPath("workspace.png"), fullPage: true });
    let navigation = await openNavigation(page);

    await expect(
      navigation.getByRole("link", { name: "Documentation (opens in a new tab)" }),
    ).toHaveAttribute("href", "/docs");
    await expect(navigation.getByText("Dana Reed", { exact: true })).toBeVisible();
    await expect(
      navigation.getByRole("link", { name: "Funding rounds", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("button", { name: /Account menu/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Administration", exact: true })).toHaveCount(0);

    // Finish the drawer's opening animation before measuring its text contrast.
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath("navigation.png") });

    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
        .violations,
    ).toEqual([]);

    if (testInfo.project.use.isMobile) {
      for (let index = 0; index < 8; index++) {
        await page.keyboard.press("Tab");

        await expect(navigation).toContainText("Dana Reed");
        expect(
          await navigation.evaluate((element) => element.contains(document.activeElement)),
        ).toBe(true);
      }

      await page.keyboard.press("Escape");

      await expect(
        page.getByRole("button", { name: "Open navigation", exact: true }),
      ).toBeFocused();

      navigation = await openNavigation(page);
    }
    await navigation.getByRole("link", { name: "Workspace settings", exact: true }).click();

    await expect(page).toHaveURL(/\/app\/alder\/settings\/members$/);
    await expect(page.getByRole("table", { name: "Members", exact: true })).toBeVisible();
    await expect(page.getByRole("main")).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The drawer's focus scope has unmounted; it must not have restored its trigger.
    await expect(page.getByRole("main")).toBeFocused();

    await context.addCookies([
      { name: "merit-local-person", value: "operator", url: workspaceOrigin },
    ]);
    await page.goto("/app");

    await expect(page.getByRole("main")).toBeFocused();
    await expect(page.getByRole("link", { name: "Administration", exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Administration", exact: true }).click();

    await expect(page).toHaveURL(/\/admin\/organizations$/);
    await expect(page.getByRole("main")).toBeFocused();

    await openNavigation(page);

    const documentation = page.getByRole("link", { name: "Documentation (opens in a new tab)" });
    await expect(documentation).toHaveAttribute("target", "_blank");
    await expect(documentation).toHaveAttribute("href", "/docs");
    await expect(page.getByRole("button", { name: /Switch workspace/ })).toHaveCount(0);

    await closeNavigation(page);

    const create = page.getByRole("button", { name: "Create organization", exact: true });

    if (!testInfo.project.use.isMobile) {
      expect((await create.boundingBox())!.height).toBeLessThan(40);
    }

    await page.screenshot({ path: testInfo.outputPath("organizations.png"), fullPage: true });

    if (testInfo.project.use.isMobile) {
      await openNavigation(page);
      await page.setViewportSize({ width: 1000, height: 844 });

      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("complementary")).toBeVisible();
      await expect(page.getByRole("main")).not.toHaveAttribute("aria-hidden", "true");

      await page.setViewportSize({ width: 390, height: 844 });

      await expect(
        page.getByRole("button", { name: "Open navigation", exact: true }),
      ).toBeVisible();
    }

    await closeNavigation(page);

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  },
);

test(
  "recovery keeps workspace navigation for missing pages and uses full-screen states for denied contexts",
  { tag: "@cross-browser" },
  async ({ page, context }, testInfo) => {
    await page.goto("/app/alder/applications/missing");
    await expect(page.getByRole("main")).toBeFocused();

    await expect(
      page.getByRole("heading", { name: "Application not available", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("Workspace · Merit");
    await expect(page.getByRole("main").getByRole("link")).toHaveCount(0);

    const navigation = await openNavigation(page);

    await expect(navigation.getByText("Alder Foundation", { exact: true })).toBeVisible();
    await expect(navigation.getByText("Dana Reed", { exact: true })).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath("missing-application-navigation.png") });
    await navigation.getByRole("link", { name: "Funding rounds", exact: true }).click();

    await expect(page.getByRole("heading", { name: "Funding rounds", exact: true })).toBeVisible();

    await expect(page.getByRole("main")).toBeFocused();
    await context.addCookies([
      { name: "merit-local-person", value: "operator", url: workspaceOrigin },
    ]);
    await page.reload();

    await expect(
      page.getByRole("heading", { name: "Workspace not available", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("complementary")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("banner").getByText("Merit operator", { exact: true }),
    ).toBeVisible();

    await expect(page.getByRole("main")).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath("operator-workspace-denied.png") });

    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
        .violations,
    ).toEqual([]);

    await page.getByRole("link", { name: "Back to Merit", exact: true }).click();

    await expect(page.getByRole("heading", { name: "Organizations", exact: true })).toBeVisible();

    await expect(page.getByRole("main")).toBeFocused();
    await context.addCookies([
      { name: "merit-local-person", value: "manager", url: workspaceOrigin },
    ]);
    await page.reload();

    await expect(
      page.getByRole("heading", {
        name: "Administration access required",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByRole("main").getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("complementary")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toHaveCount(0);
    await expect(page.getByRole("banner").getByText("Dana Reed", { exact: true })).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath("manager-administration-denied.png") });

    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
        .violations,
    ).toEqual([]);

    await page.getByRole("link", { name: "Back to Merit", exact: true }).click();

    await expect(page).toHaveURL(/\/app\/alder\/rounds$/);
    await expect(page.getByRole("heading", { name: "Funding rounds", exact: true })).toBeVisible();
    await expect(page.getByRole("main")).toBeFocused();
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  },
);

test("application list preserves search, filter, sort, and position when returning from an application", async ({
  page,
}, testInfo) => {
  // At this height and width the round scrolls as one region beneath its header, as on a laptop.
  if (!testInfo.project.use.isMobile) {
    await page.setViewportSize({ width: 1280, height: 600 });
  }
  await page.goto("/app/alder/rounds");

  await expect(page.getByRole("main")).toBeFocused();

  await page.getByRole("link", { name: exampleRoundTitle, exact: true }).click();
  await page.getByRole("tab", { name: /Applications/ }).click();
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search applications" }).fill("repair");
  await page.getByRole("button", { name: "Reviews Any", exact: true }).click();
  await page.getByRole("option", { name: "Awaiting reviews", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reviews Awaiting reviews" })).toBeFocused();
  await page.keyboard.press("Escape");
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: /Sort applications/ }).click();
    await page.getByRole("option", { name: "Requested (descending)", exact: true }).click();
    // The select returns focus to its button only after its popover has closed; until then focus
    // sits on the option or the page body, and Tab would start from there.
    await expect(page.getByRole("button", { name: /Sort applications/ })).toBeFocused();
  } else {
    await page.getByRole("button", { name: "Requested", exact: true }).click();
    await page.getByRole("button", { name: "Requested", exact: true }).click();
  }

  await expect(page.getByRole("status").filter({ hasText: "1 of 4 applications" })).toBeVisible();

  await scrollBy(page, roundRegions, 80);
  // Keyboard focus brings a row partly beneath the sticky toolbar and table head fully into view.
  const row = page.getByRole("link", { name: "Workshop Saturdays", exact: true });
  // Tab on from the sort control the person just used until the row's link takes focus.
  for (let presses = 0; presses < 8; presses++) {
    if (await row.evaluate((link) => link === document.activeElement)) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(row).toBeFocused();
  if (!testInfo.project.use.isMobile) {
    const head = (await page.getByRole("columnheader", { name: "Requested" }).boundingBox())!;
    expect((await row.boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
  }
  const listPosition = await scrollPosition(page, roundRegions);
  expect(listPosition).toBeGreaterThan(0);
  await page.keyboard.press("Enter");

  await expect(page.getByRole("main")).toBeFocused();

  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: exampleRoundTitle, exact: true })
    .click();

  await expect(page).toHaveURL(/section=applications/);
  await expect.poll(() => scrollPosition(page, roundRegions)).toBe(listPosition);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("repair");
  await expect(page.getByRole("button", { name: "Reviews Awaiting reviews" })).toBeVisible();
  await page.keyboard.press("Escape");

  if (testInfo.project.name === "mobile") {
    await expect(page.getByRole("button", { name: /Sort applications/ })).toContainText(
      "Requested (descending)",
    );
  } else {
    await expect(page.getByRole("columnheader", { name: "Requested" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
  }

  await expect(
    page.getByRole("table", { name: "Applications", exact: true }).getByRole("row"),
  ).toHaveCount(2);

  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.keyboard.press("Escape");

  await expect(
    page.getByRole("table", { name: "Applications", exact: true }).getByRole("row"),
  ).toHaveCount(5);

  await page.screenshot({ path: testInfo.outputPath("application-list.png"), fullPage: true });

  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
      .violations,
  ).toEqual([]);
});

test("opening another round starts at its top instead of carrying the scroll position over", async ({
  page,
  workspaceDatabase,
}, testInfo) => {
  // Compact screens scroll the window, which the router resets on its own.
  test.skip(Boolean(testInfo.project.use.isMobile), "The window scrolls on compact screens.");
  const created = await createFundingRound(
    drizzle(workspaceDatabase),
    { userId: "dana" },
    { workspaceSlug: "alder", requestId: randomUUID(), title: "Community grants 2028" },
  );
  expect(created.status).toBe("ok");
  // At this width the round scrolls as one region beneath its fixed header.
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/app/alder/rounds");
  await expect(page.getByRole("main")).toBeFocused();

  // A pin reaches the second round directly, so the page keeps the first round's scrolling regions.
  await page.getByRole("link", { name: "Community grants 2028", exact: true }).click();
  await page
    .getByRole("button", { name: "Pin Community grants 2028 to sidebar", exact: true })
    .click();
  const pinned = (await openNavigation(page))
    .getByRole("list", { name: "Pinned funding rounds", exact: true })
    .getByRole("link", { name: "Community grants 2028", exact: true });
  await expect(pinned).toBeVisible();

  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Funding rounds", exact: true })
    .click();
  await page.getByRole("link", { name: exampleRoundTitle, exact: true }).click();
  await expect(page.getByRole("heading", { name: exampleRoundTitle })).toBeVisible();
  await scrollBy(page, roundRegions, 15);
  expect(await scrollPosition(page, roundRegions)).toBeGreaterThan(0);

  await pinned.click();
  await expect(page.getByRole("heading", { name: "Community grants 2028" })).toBeVisible();

  // The second round could scroll that far, so landing at its top is the router's doing.
  const room = await page.evaluate(
    (selectors) =>
      Math.max(
        0,
        ...selectors.map((selector) => {
          const element = document.querySelector(selector);
          return element ? element.scrollHeight - element.clientHeight : 0;
        }),
      ),
    roundRegions,
  );
  expect(room).toBeGreaterThanOrEqual(15);
  await expect.poll(() => scrollPosition(page, roundRegions)).toBe(0);
});

test("personal pins stay under their object type and survive reloads @cross-browser", async ({
  page,
  newContext,
  context,
  workspaceDatabase,
}, testInfo) => {
  if (testInfo.project.use.isMobile) {
    // Keep the iOS long-press path coherent on both macOS and Linux test hosts.
    await context.addInitScript(() => {
      Object.defineProperties(navigator, {
        platform: { get: () => "iPhone" },
        userAgent: {
          get: () =>
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
        },
        userAgentData: { get: () => undefined },
        maxTouchPoints: { get: () => 5 },
      });
    });
  }
  const round = await createFundingRound(
    drizzle(workspaceDatabase),
    { userId: "dana" },
    {
      workspaceSlug: "alder",
      requestId: randomUUID(),
      title: "Community grants 2028",
    },
  );
  if (round.status !== "ok") {
    throw new Error("Could not create the round fixture");
  }
  await page.goto("/app/alder/rounds");
  // Wait for hydration before a link can interrupt the initial module loading.
  await expect(page.getByRole("main")).toBeFocused();
  await page.getByRole("main").getByRole("link", { name: exampleRoundTitle, exact: true }).click();
  await page
    .getByRole("button", { name: `Pin ${exampleRoundTitle} to sidebar`, exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: `Pin ${exampleRoundTitle} to sidebar`, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.goto(`/app/alder/rounds/${round.publicId}`);
  await expect(page.getByRole("main")).toBeFocused();
  await page
    .getByRole("button", { name: "Pin Community grants 2028 to sidebar", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Pin Community grants 2028 to sidebar", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  let navigation = await openNavigation(page);
  const rounds = navigation.getByRole("list", { name: "Pinned funding rounds", exact: true });
  const pinActions = rounds.getByRole("link", { name: "Community grants 2028", exact: true });
  const unpin = rounds.getByRole("button", { name: "Unpin Community grants 2028 from sidebar" });
  await expect(rounds.getByRole("button", { name: /Reorder/ })).toHaveCount(0);
  if (testInfo.project.use.isMobile) {
    await expect(unpin.locator("..")).toHaveCSS("opacity", "1");
  } else {
    await page.mouse.move(900, 500);
    await expect(unpin.locator("..")).toHaveCSS("opacity", "0");
    const bounds = (await pinActions.boundingBox())!;
    expect(bounds.width).toBeCloseTo((await pinActions.locator("..").boundingBox())!.width, 0);
    await pinActions.hover();
    expect(await pinActions.boundingBox()).toEqual(bounds);
    await expect(unpin.locator("..")).toHaveCSS("opacity", "1");
  }
  const contextShortcut = await page.evaluate(() =>
    navigator.platform.includes("Mac") ? "Control+Enter" : "Shift+F10",
  );
  const originalUrl = page.url();
  await pinActions.focus();
  if (testInfo.project.use.isMobile) {
    await settleAnimations(page);
    const bounds = (await pinActions.boundingBox())!;
    const point = {
      clientX: bounds.x + 20,
      clientY: bounds.y + 20,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    };
    if (testInfo.project.use.browserName === "chromium") {
      const touch = await context.newCDPSession(page);
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: point.clientX, y: point.clientY }],
      });
      await expect(page.getByRole("menuitem", { name: "Move up", exact: true })).toBeVisible();
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await touch.detach();
    } else {
      await pinActions.dispatchEvent("pointerdown", { ...point, buttons: 1 });
      await expect(page.getByRole("menuitem", { name: "Move up", exact: true })).toBeVisible();
      await pinActions.dispatchEvent("pointerup", { ...point, buttons: 0 });
    }
  } else if (contextShortcut === "Shift+F10" && testInfo.project.use.browserName !== "chromium") {
    // Linux Firefox/WebKit automation does not emit the native keyboard contextmenu event.
    // Exercise that event directly; Chromium and macOS cover the real keyboard shortcut.
    await pinActions.evaluate((link) => {
      const bounds = link.getBoundingClientRect();
      link.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: bounds.x + bounds.width / 2,
          clientY: bounds.y + bounds.height / 2,
        }),
      );
    });
    await expect(page.getByRole("menuitem", { name: "Move up", exact: true })).toBeVisible();
  } else {
    await page.keyboard.press(contextShortcut);
    await expect(page.getByRole("menuitem", { name: "Move up", exact: true })).toBeVisible();
  }
  expect(page.url()).toBe(originalUrl);
  await expect
    .poll(() =>
      page
        .getByRole("menu")
        .evaluate((menu) =>
          (menu.closest('[role="dialog"]') ?? menu).contains(document.activeElement),
        ),
    )
    .toBe(true);
  if (!testInfo.project.use.isMobile) {
    await page.keyboard.press("Home");
    await expect(page.getByRole("menuitem", { name: "Move up", exact: true })).toBeFocused();
  }
  await page.keyboard.press("Escape");
  await expect(pinActions).toBeFocused();
  await pinActions.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move up", exact: true }).click();
  await expect(rounds.getByRole("link")).toHaveText(["Community grants 2028", exampleRoundTitle]);
  await expect(pinActions).toBeFocused();
  if (!testInfo.project.use.isMobile) {
    const currentUrl = page.url();
    const source = rounds.getByRole("link", { name: exampleRoundTitle, exact: true });
    const target = rounds.getByRole("link", { name: "Community grants 2028", exact: true });
    await source.dragTo(target, { targetPosition: { x: 10, y: 3 } });
    await expect(rounds.getByRole("link")).toHaveText([exampleRoundTitle, "Community grants 2028"]);
    expect(page.url()).toBe(currentUrl);
    await expect(
      rounds.getByRole("button", { name: "Unpin Community grants 2028 from sidebar" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    // Release WebKit's native drag pointer before starting the next drag.
    await page.mouse.move(700, 500);
    await page.mouse.up();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await target.dragTo(source, {
      sourcePosition: { x: 10, y: 16 },
      targetPosition: { x: 10, y: 3 },
    });
    await expect(rounds.getByRole("link")).toHaveText(["Community grants 2028", exampleRoundTitle]);
    expect(page.url()).toBe(currentUrl);
    await page.mouse.move(700, 500);
    await page.mouse.up();
  }
  await navigation.getByRole("link", { name: "Applications", exact: true }).click();
  await page
    .getByRole("main")
    .getByRole("link", { name: "Workshop Saturdays", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Pin Workshop Saturdays to sidebar", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Pin Workshop Saturdays to sidebar", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByRole("main")).toBeFocused();
  const serverContext = await newContext({
    javaScriptEnabled: false,
    viewport: { width: 1425, height: 984 },
    isMobile: false,
    hasTouch: false,
    storageState: { cookies: await context.cookies(), origins: [] },
  });
  const serverPage = await serverContext.newPage();
  try {
    await serverPage.goto(page.url());
    await expect(
      serverPage.getByRole("button", { name: "Pin Workshop Saturdays to sidebar", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(serverPage.getByText("Loading account…", { exact: true })).toHaveCount(0);
    await expect(
      serverPage
        .getByRole("complementary", { name: "", exact: true })
        .getByText("Dana Reed", { exact: true }),
    ).toBeVisible();
    await expect(
      serverPage.getByRole("link", {
        name: `Workshop Saturdays ${exampleRoundTitle}`,
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    await serverContext.close();
  }
  navigation = await openNavigation(page);
  const applications = navigation.getByRole("list", { name: "Pinned applications", exact: true });
  await expect(
    applications.getByRole("link", {
      name: `Workshop Saturdays ${exampleRoundTitle}`,
      exact: true,
    }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    navigation.getByRole("list", { name: "Pinned funding rounds", exact: true }).getByRole("link"),
  ).toHaveText(["Community grants 2028", exampleRoundTitle]);
  // Measure the drawer after its entrance animation has reached its final contrast.
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath("personal-pins.png"), animations: "disabled" });
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
      .violations,
  ).toEqual([]);
  await applications
    .getByRole("link", { name: `Workshop Saturdays ${exampleRoundTitle}`, exact: true })
    .focus();
  await applications
    .getByRole("button", { name: "Unpin Workshop Saturdays from sidebar", exact: true })
    .click();
  await expect(
    applications.getByRole("link", {
      name: `Workshop Saturdays ${exampleRoundTitle}`,
      exact: true,
    }),
  ).toHaveCount(0);
  // The last pin of its kind returns focus to its collection.
  await expect(navigation.getByRole("link", { name: "Applications", exact: true })).toBeFocused();
  await navigation.getByRole("link", { name: "Workspace settings", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/alder\/settings\/members$/);
  await expect(page.getByRole("heading", { name: "Members & access", exact: true })).toBeVisible();
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  navigation = await openNavigation(page);
  await navigation.getByRole("link", { name: "Contacts", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/alder\/contacts$/);
  await expect(page.getByRole("heading", { name: "Contacts", exact: true })).toBeVisible();
  await context.addCookies([
    { name: "merit-local-person", value: "operator", url: workspaceOrigin },
  ]);
  await page.goto("/admin/organizations");
  await expect(page.getByRole("main")).toBeFocused();
  navigation = await openNavigation(page);
  await expect(navigation.getByRole("button", { name: /Reorder/ })).toHaveCount(0);
});

test("personal pins list every saved pin and collapse under their heading @cross-browser", async ({
  page,
  workspaceDatabase,
}, testInfo) => {
  const db = drizzle(workspaceDatabase);
  const actor = { userId: "dana" };
  const pins = createNavigationService({
    database: (operation) => operation(db),
  });
  const ids: string[] = [];
  for (let index = 1; index <= 7; index++) {
    const round = await createFundingRound(db, actor, {
      workspaceSlug: "alder",
      requestId: randomUUID(),
      title: `Pinned round ${index}`,
    });
    if (round.status !== "ok") {
      throw new Error("Could not prepare pinned round");
    }
    ids.push(round.publicId);
  }
  await page.goto("/app/alder/rounds");
  await expect(page.getByRole("main")).toBeFocused();
  for (const id of ids) {
    expect(
      (
        await pins.change(
          { userId: "local-workspace-manager" },
          { action: "pin", target: { kind: "round", id } },
        )
      ).status,
    ).toBe("ok");
  }
  await page.goto(`/app/alder/rounds/${ids[6]}`);
  await expect(page.getByRole("main")).toBeFocused();
  const navigation = await openNavigation(page);
  const rounds = navigation.getByRole("list", { name: "Pinned funding rounds", exact: true });
  // Every saved pin is listed; the sidebar scrolls instead of hiding pins behind an overflow.
  await expect(rounds.getByRole("link")).toHaveCount(7);
  await expect(navigation.getByRole("button", { name: /more…/ })).toHaveCount(0);
  await expect(rounds.getByRole("link", { name: "Pinned round 7", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    navigation.getByRole("link", { name: "Funding rounds", exact: true }),
  ).not.toHaveAttribute("aria-current");
  if (!testInfo.project.use.isMobile) {
    await rounds
      .getByRole("link", { name: "Pinned round 1", exact: true })
      .dragTo(rounds.getByRole("link", { name: "Pinned round 5", exact: true }), {
        targetPosition: { x: 10, y: 29 },
      });
    await expect(rounds.getByRole("link")).toHaveText([
      "Pinned round 2",
      "Pinned round 3",
      "Pinned round 4",
      "Pinned round 5",
      "Pinned round 1",
      "Pinned round 6",
      "Pinned round 7",
    ]);
    await page.mouse.move(700, 500);
    await page.mouse.up();
  }
  const reorder = rounds.getByRole("link", { name: "Pinned round 7", exact: true });
  await reorder.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move up", exact: true }).click();
  await expect(rounds.getByRole("link").nth(5)).toHaveText("Pinned round 7");
  await expect(reorder).toBeFocused();
  const toggle = navigation.getByRole("button", { name: /^Pinned\s?7$/ });
  await toggle.click();
  await expect(rounds).toHaveCount(0);
  await toggle.click();
  await expect(rounds.getByRole("link")).toHaveCount(7);
  await page.reload();
  await expect(page.getByRole("main")).toBeFocused();
  const reloaded = (await openNavigation(page)).getByRole("list", {
    name: "Pinned funding rounds",
    exact: true,
  });
  await expect(reloaded.getByRole("link").nth(5)).toHaveText("Pinned round 7");
  await reloaded.getByRole("link", { name: "Pinned round 7", exact: true }).focus();
  await reloaded.getByRole("button", { name: "Unpin Pinned round 7 from sidebar" }).click();
  await expect(reloaded.getByRole("link").nth(5)).toBeFocused();
  await expect(reloaded.getByRole("link")).toHaveCount(6);
});
