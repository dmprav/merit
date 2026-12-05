import type { Page } from "@playwright/test";

import { test, expect } from "@merit/test-support/browser";

const open = async (page: Page, story: string) => {
  await page.goto(`/iframe.html?id=${story}&viewMode=story`);
  await expect(page.locator("#storybook-root")).toHaveAttribute("data-story-ready", "true");
};

const fontSize = (locator: ReturnType<Page["locator"]>) =>
  locator.first().evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));

test("headings step down by level and stay larger than the prose they introduce", async ({
  page,
}) => {
  await open(page, "patterns-page-composition--section-headers");
  const section = await fontSize(
    page.getByRole("heading", { level: 2, name: "Assessment criteria" }),
  );
  const subsection = await fontSize(
    page.getByRole("heading", { level: 3, name: "Community need" }),
  );
  const minor = await fontSize(page.getByRole("heading", { level: 4, name: "Evidence" }));
  expect(section).toBeGreaterThan(subsection);
  expect(subsection).toBeGreaterThan(minor);

  // A section heading outranks the reading prose it introduces.
  await open(page, "patterns-page-composition--standard");
  const purpose = page.getByRole("region", { name: "Purpose", exact: true });
  expect(await fontSize(purpose.getByRole("heading"))).toBeGreaterThan(
    await fontSize(purpose.getByRole("paragraph")),
  );

  await open(page, "features-funding-rounds-overview--example");
  const criteria = await fontSize(
    page.getByRole("heading", { level: 2, name: "Assessment criteria" }),
  );
  const criterion = await fontSize(page.locator("ul h3"));
  const reading = await page
    .locator("ul li p")
    .first()
    .evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
  expect(criteria).toBeGreaterThan(criterion);
  expect(criterion).toBeGreaterThanOrEqual(reading);
});

test("quiet pane headings read in the foreground colour", async ({ page }) => {
  await open(page, "patterns-panel-section--side-panel");
  const colours = await page
    .getByRole("heading")
    .evaluateAll((headings) => headings.map((heading) => getComputedStyle(heading).color));
  expect(colours.length).toBeGreaterThan(1);
  const probe = await page.evaluate(() => {
    const element = document.createElement("span");
    element.style.color = "var(--foreground)";
    document.body.append(element);
    const colour = getComputedStyle(element).color;
    element.remove();
    return colour;
  });
  for (const colour of colours) {
    expect(colour).toBe(probe);
  }
});

test("quiet pane headings are no lighter than the first text under them", async ({ page }) => {
  for (const story of [
    "features-applications-committee-decision--summary-with-history",
    "features-applications-recommendation--default",
  ]) {
    await open(page, story);
    const pairs = await page
      .locator("#storybook-root section[aria-labelledby]")
      .evaluateAll((sections) =>
        sections.flatMap((section) => {
          const heading = document.getElementById(section.getAttribute("aria-labelledby")!);
          const text = [...section.querySelectorAll<HTMLElement>("*")].find(
            (node) =>
              !heading?.contains(node) &&
              !node.closest("button") &&
              node.children.length === 0 &&
              node.textContent?.trim() &&
              !(heading!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING),
          );
          return heading && text
            ? [
                {
                  name: heading.textContent,
                  heading: Number(getComputedStyle(heading).fontWeight),
                  text: Number(getComputedStyle(text).fontWeight),
                },
              ]
            : [];
        }),
      );
    expect(pairs.length, story).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect(pair.heading, `${story}: ${pair.name}`).toBeGreaterThanOrEqual(pair.text);
    }
  }
});

test("subsection headings in a reference pane stay as large as the answers under them", async ({
  page,
}) => {
  for (const story of [
    "features-applications-review-an-assigned-application--writing",
    "features-applications-manage-intake--intake-correction",
  ]) {
    await open(page, story);
    const pairs = await page.evaluate(() => {
      const size = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);

      return [...document.querySelectorAll("[data-reference-body] :is(h3, h4, h5)")].flatMap(
        (heading) => {
          const text = heading.closest("section")?.querySelector("p");
          return text
            ? [{ name: heading.textContent, heading: size(heading), text: size(text) }]
            : [];
        },
      );
    });
    expect(pairs.length, story).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect(pair.heading, `${story}: ${pair.name}`).toBeGreaterThanOrEqual(pair.text);
    }
  }
});

test("no subsection heading in a work pane or dialog body outsizes the frame title", async ({
  page,
}) => {
  let checked = 0;
  for (const story of [
    "features-applications-review-an-assigned-application--writing",
    "features-applications-manage-reviews--criterion-notes",
  ]) {
    await open(page, story);
    const sizes = await page.evaluate(() => {
      const size = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);

      const titles = [...document.querySelectorAll("[data-dialog-header] h2")].map(size);
      const bodies = [
        ...document.querySelectorAll(
          "[data-frame-body]:not([data-reference-body]) :is(h3, h4, h5)",
        ),
      ].map((heading) => ({ name: heading.textContent, size: size(heading) }));
      return { title: Math.min(...titles), bodies };
    });
    for (const heading of sizes.bodies) {
      expect(heading.size, `${story}: ${heading.name}`).toBeLessThanOrEqual(sizes.title);
    }

    checked += sizes.bodies.length;
  }

  expect(checked).toBeGreaterThan(0);
});

test("consecutive sections are separated by the section spacing", async ({ page }) => {
  const sectionSpace = async () =>
    page.evaluate(() => {
      const element = document.createElement("div");
      element.style.height = "var(--space-section)";
      document.body.append(element);
      const height = element.getBoundingClientRect().height;
      element.remove();
      return height;
    });

  // A side panel's sections sit closer together than a page's, so a centred rule marks each
  // boundary and the whole separation still exceeds the section spacing.
  await open(page, "patterns-panel-section--side-panel");
  const regions = page.getByRole("region");
  const separations = await regions.evaluateAll((nodes) =>
    nodes.slice(1).map((node, index) => {
      const style = getComputedStyle(node);
      return {
        above: node.getBoundingClientRect().top - nodes[index]!.getBoundingClientRect().bottom,
        rule: Number.parseFloat(style.borderTopWidth),
        below: Number.parseFloat(style.paddingTop),
      };
    }),
  );
  const space = await sectionSpace();
  expect(separations.length).toBeGreaterThan(1);
  for (const { above, rule, below } of separations) {
    expect(rule).toBeGreaterThan(0);
    expect(above).toBeCloseTo(below, 0);
    expect(above + rule + below).toBeGreaterThan(space);
  }

  // The page's sections follow the token: moving it moves them.
  await open(page, "patterns-page-composition--standard");

  const pageGap = async () => {
    const [purpose, applications] = await Promise.all([
      page.getByRole("region", { name: "Purpose", exact: true }).boundingBox(),
      page.getByRole("region", { name: "Applications 3", exact: true }).boundingBox(),
    ]);
    return applications!.y - (purpose!.y + purpose!.height);
  };

  expect(await pageGap()).toBeCloseTo(space, 0);
  await page.addStyleTag({ content: ":root { --space-section: 40px; }" });
  expect(await pageGap()).toBeCloseTo(40, 0);
});

/** Centres of the title's first line and of the actions, and their gap below the description. */
const measure = async (page: Page) => {
  const header = page
    .locator("#storybook-root header")
    .filter({ has: page.getByRole("heading", { level: 1 }) });
  const title = await header.getByRole("heading", { level: 1 }).evaluate((node) => {
    const style = getComputedStyle(node);
    return (
      node.getBoundingClientRect().top +
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.lineHeight) / 2
    );
  });
  const actions = await header.locator("[data-page-actions]").evaluate((node) => {
    const { top, height } = node.getBoundingClientRect();
    return { top, centre: top + height / 2 };
  });
  const context = await header
    .getByText("Prepare the evidence and recommendations for committee.", { exact: true })
    .evaluate((node) => node.getBoundingClientRect().bottom);
  return { title, actions: actions.centre, below: actions.top - context };
};

test("page actions centre on the title, with and without a kicker", async ({ page }, testInfo) => {
  const narrow = testInfo.project.name !== "desktop";
  const cases = [
    { story: "patterns-page-composition--standard", width: undefined },
    { story: "patterns-page-composition--overview", width: undefined },
    { story: "patterns-page-composition--without-kicker", width: undefined },
    { story: "patterns-page-composition--long-title", width: 900 },
    { story: "patterns-page-composition--long-title", width: 1100 },
  ];
  for (const { story, width } of cases) {
    if (width && narrow) {
      continue;
    }
    if (width) {
      await page.setViewportSize({ width, height: 1000 });
    }

    await open(page, story);
    const centres = await measure(page);
    if (narrow) {
      // Wrapped actions sit one header gap below the context, with no dead space.
      const gap = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.height = "var(--space-4)";
        document.body.append(probe);
        const height = probe.getBoundingClientRect().height;
        probe.remove();
        return height;
      });
      expect(centres.below, story).toBeCloseTo(gap, 0);
    } else {
      expect(Math.abs(centres.actions - centres.title), story).toBeLessThanOrEqual(2);
    }
  }
});

test("a stacked description list keeps each label nearer its own value", async ({ page }) => {
  await open(page, "components-description-list--overview");
  const items = await page.locator("dl > div").evaluateAll((nodes) =>
    nodes.map((node) => ({
      label: node.querySelector("dt")!.getBoundingClientRect(),
      value: node.querySelector("dd")!.getBoundingClientRect(),
    })),
  );
  expect(items.length).toBeGreaterThan(2);
  items.forEach((item, index) => {
    const own = item.value.top - item.label.bottom;
    expect(own).toBeLessThan(8);
    if (index > 0) {
      expect(own).toBeLessThan(item.label.top - items[index - 1]!.value.bottom);
    }
  });
});

test("rows labels keep a fixed column and fit on one line in the properties pane", async ({
  page,
}) => {
  await open(page, "features-funding-rounds-overview--example");
  const label = page.getByText("Responsible manager", { exact: true });
  const height = await label.evaluate((node) => {
    const style = getComputedStyle(node);
    return node.getBoundingClientRect().height / Number.parseFloat(style.lineHeight);
  });
  expect(height).toBeLessThan(1.5);
});

test("an editable properties pane keeps one row pitch", async ({ page }) => {
  await open(page, "features-funding-rounds-manage-round--overview");
  const heights = await page
    .getByRole("complementary")
    .locator("dl > div")
    .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(3);
  for (const height of heights) {
    expect(height).toBeCloseTo(heights[0]!, 0);
  }
});

test("editing an organization's name does not move the rows below it", async ({ page }) => {
  const measure = async (story: string) => {
    await open(page, story);
    await expect(page.getByText("Workspace address", { exact: true })).toBeVisible();
    return page.evaluate(() => {
      const label = (text: string) =>
        [...document.querySelectorAll("dt")].find((node) => node.textContent?.includes(text))!;

      const row = label("Organization name").parentElement!.getBoundingClientRect();
      return { row: row.height, address: label("Workspace address").getBoundingClientRect().top };
    });
  };

  const reading = await measure("features-administration-organization-details--awaiting-owner");
  const editing = await measure("features-administration-organization-details--editing-name");
  expect(Math.abs(editing.address - reading.address)).toBeLessThanOrEqual(1);
  expect(Math.abs(editing.row - reading.row)).toBeLessThanOrEqual(1);
});

test("a page header in a narrow container stacks its actions inside its bounds", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The container is narrowed at desktop width.");
  await page.setViewportSize({ width: 1200, height: 900 });
  await open(page, "patterns-page-composition--long-action-label");
  // A wide viewport with a narrow container: the header must stack by its own width.
  const bounds = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("#storybook-root header")!;
    header.parentElement!.style.width = "20rem";

    const box = (node: Element) => node.getBoundingClientRect();

    const title = document.querySelector("#storybook-root h1")!;
    const actions = document.querySelector("#storybook-root [data-page-actions]")!;
    // The title's row spans the header once stacked; the title text itself may be shorter.
    return {
      header: box(header),
      title: box(title),
      titleRow: box(title.parentElement!),
      actions: box(actions),
    };
  });
  expect(bounds.actions.right).toBeLessThanOrEqual(bounds.header.right + 1);
  expect(bounds.actions.top).toBeGreaterThanOrEqual(bounds.title.bottom);
  expect(bounds.titleRow.width).toBeGreaterThanOrEqual(bounds.header.width - 1);
});

test("a long action label does not squeeze the page title", async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Narrow screens stack the actions below the title.",
  );
  await page.setViewportSize({ width: 700, height: 900 });
  await open(page, "patterns-page-composition--long-action-label");
  const title = await page.locator("#storybook-root h1").evaluate((node) => ({
    width: node.getBoundingClientRect().width,
    rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  expect(title.width).toBeGreaterThanOrEqual(title.rem * 12);
});
