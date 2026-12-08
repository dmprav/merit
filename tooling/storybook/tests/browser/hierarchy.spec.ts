import type { Locator, Page } from "@playwright/test";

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
  const entryTitle = await fontSize(page.locator("dt > *").first());
  expect(section).toBeGreaterThan(entryTitle);
  expect(entryTitle).toBe(await fontSize(page.locator("dd > *").first()));
  await open(page, "patterns-sections--nesting");
  const top = await fontSize(page.getByRole("heading", { level: 2 }));
  const middle = await fontSize(page.getByRole("heading", { level: 3 }));
  const minor = await fontSize(page.getByRole("heading", { level: 4 }));
  expect(top).toBeGreaterThan(middle);
  expect(middle).toBeGreaterThan(minor);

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
  const entries = page.getByRole("region", { name: "Assessment criteria" });
  expect(await entries.getByRole("heading").count()).toBe(1);
  const criterion = await fontSize(entries.locator("dt > *").first());
  const description = await fontSize(entries.locator("dd > *").first());
  const purposeText = await fontSize(
    page.getByRole("region", { name: "Purpose", exact: true }).getByRole("paragraph"),
  );
  expect(criteria).toBeGreaterThan(criterion);
  // Entries read at the size of the Purpose text, with a medium-weight title.
  expect(criterion).toBe(purposeText);
  expect(description).toBe(purposeText);
  const spacing = await entries.evaluate((region) => {
    const [firstTitle, secondTitle] = [...region.querySelectorAll("dt")] as [
      HTMLElement,
      HTMLElement,
    ];
    const first = firstTitle.getBoundingClientRect();
    const description = region.querySelector("dd")!.getBoundingClientRect();
    const second = secondTitle.getBoundingClientRect();
    const firstEntry = firstTitle.parentElement!.getBoundingClientRect();
    return {
      weight: Number.parseInt(
        getComputedStyle(firstTitle.firstElementChild!.firstElementChild!).fontWeight,
      ),
      titleToDescription: description.top - first.bottom,
      between: second.top - firstEntry.bottom,
    };
  });
  expect(spacing.weight).toBeGreaterThanOrEqual(500);
  expect(spacing.titleToDescription).toBe(4);
  expect(spacing.between).toBe(12);
});

test("quiet pane headings read in the foreground colour", async ({ page }) => {
  await open(page, "patterns-sections--work-pane");
  const colours = await page
    .locator("[data-section] [data-emphasis='quiet']")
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
    "features-applications-committee-decision--amend-decision",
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

test("a section nested down to h5 keeps its heading flush with its content", async ({ page }) => {
  await open(page, "features-applications-version-history--full-version-records");
  const record = page.getByRole("region", { name: "Version 1", exact: true });
  const answer = record.getByRole("heading", { level: 5, name: "Project overview" });
  await expect(answer).toHaveCSS("margin-block", "0px");
});

test("decision version history follows the Current decision heading", async ({ page }) => {
  await open(page, "features-applications-committee-decision--amend-decision");
  const current = page.getByRole("region", { name: "Current decision" });
  const history = current.getByRole("button", { name: "Version history 2" });
  await history.click();

  await expect(current.getByRole("heading", { name: "Current decision", level: 3 })).toBeVisible();
  await expect(current.getByRole("heading", { name: "Version history 2", level: 4 })).toBeVisible();
  const versions = current.getByRole("list", { name: "Version history" });
  const entries = versions.getByRole("heading", { level: 5 });
  await expect(entries).toHaveText(["Version 2", "Version 1"]);
  for (const entry of await entries.all()) {
    await expect(entry).toHaveCSS("margin-block", "0px");
  }
  await expect(
    page.getByRole("heading", { name: "Decision", exact: true, level: 3 }),
  ).toBeVisible();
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

test("headings in a reading body stay as large as the reading text under them", async ({
  page,
}) => {
  await open(page, "patterns-sections--reading-dialog");
  const sizes = await page.evaluate(() => {
    const size = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);

    const body = document.querySelector("[data-frame-body][data-reading]")!;
    return {
      text: size(body.querySelector("p")!),
      headings: [...body.querySelectorAll("h3, h4, h5")].map((heading) => ({
        name: `${heading.tagName} ${heading.textContent}`,
        size: size(heading),
      })),
    };
  });
  expect(sizes.headings.map(({ name }) => name.slice(0, 2))).toEqual(
    expect.arrayContaining(["H3", "H4"]),
  );
  for (const heading of sizes.headings) {
    expect(heading.size, heading.name).toBeGreaterThanOrEqual(sizes.text);
  }
});

test("no subsection heading or field group legend in a work pane or dialog body outsizes the frame title", async ({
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
      // Reference and reading bodies keep the scale of their material instead.
      const bodies = [
        ...document.querySelectorAll(
          "[data-frame-body]:not([data-reference-body], [data-reading]) :is(h3, h4, h5, legend)",
        ),
      ]
        .filter(
          (heading) =>
            !heading.closest("[data-frame-body]:is([data-reading], [data-reference-body])"),
        )
        .map((heading) => ({ name: heading.textContent, size: size(heading) }));
      return { title: Math.min(...titles), bodies };
    });
    for (const heading of sizes.bodies) {
      expect(heading.size, `${story}: ${heading.name}`).toBeLessThanOrEqual(sizes.title);
    }

    checked += sizes.bodies.length;
  }

  expect(checked).toBeGreaterThan(0);
});

/** The rendered length of a spacing token. */
const tokenLength = (page: Page, token: string) =>
  page.evaluate((name) => {
    const element = document.createElement("div");
    element.style.height = `var(${name})`;
    document.body.append(element);
    const height = element.getBoundingClientRect().height;
    element.remove();
    return height;
  }, token);

const headerRowHeight = (heading: Locator) =>
  heading.locator("..").evaluate((row) => row.getBoundingClientRect().height);

test.describe("quiet section header heights on a coarse pointer", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("only a lone section without actions uses the compact row height", async ({ page }) => {
    await open(page, "patterns-sections--work-pane");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const pane = page.getByRole("complementary", { name: "Application work" });
    const touchHeight = await tokenLength(page, "--target-touch");

    expect(await headerRowHeight(pane.getByRole("heading", { name: "Application details" }))).toBe(
      touchHeight,
    );
    expect(await headerRowHeight(pane.getByRole("heading", { name: "Staff summary" }))).toBe(
      touchHeight,
    );

    await open(page, "features-demo-guidance--open");
    const heading = page
      .getByRole("dialog", { name: "Demo guide" })
      .getByRole("heading", { name: "Before the committee meets" });

    expect(await headerRowHeight(heading)).toBe(await tokenLength(page, "--button-height"));

    await open(page, "features-applications-manage-intake--readiness-checks");
    const detailsRow = page.getByRole("heading", { name: "Application details" }).locator("..");
    await expect(
      detailsRow.getByRole("button", { name: "Edit application details" }),
    ).toBeVisible();
    // The button's own touch height can keep the row tall even if its minimum is reduced.
    await expect(detailsRow).toHaveCSS("min-height", `${touchHeight}px`);
  });
});

/** Each boundary between sibling sections in a Sections container, and the space above its footer. */
const boundaries = (container: Locator) =>
  container.evaluate((node) => {
    const children = [...node.children];
    const sections = children.filter((child) => child.matches("[data-section]"));
    const footer = children.find((child) => child.matches("[data-sections-footer]"));
    const last = sections[sections.length - 1]!;
    return {
      boundary: node.getAttribute("data-boundary"),
      separations: sections.slice(1).map((section, index) => {
        const style = getComputedStyle(section);
        return {
          above:
            section.getBoundingClientRect().top - sections[index]!.getBoundingClientRect().bottom,
          rule: Number.parseFloat(style.borderTopWidth),
          below: Number.parseFloat(style.paddingTop),
        };
      }),
      footer: footer
        ? {
            above: footer.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
            rule: Number.parseFloat(getComputedStyle(footer).borderTopWidth),
          }
        : null,
    };
  });

test("consecutive sections are separated by the section spacing", async ({ page }) => {
  const containers: Record<string, (page: Page) => Locator> = {
    "patterns-sections--page": (page) => page.locator("#storybook-root [data-sections]").first(),
    "patterns-sections--reference-pane": (page) =>
      page.getByRole("group", { name: "Submission" }).locator("[data-sections]").first(),
    "patterns-sections--reading-dialog": (page) =>
      page.getByRole("dialog").locator("[data-sections]").first(),
    "patterns-sections--work-pane": (page) =>
      page.getByRole("complementary", { name: "Application work" }).locator("[data-sections]"),
    "patterns-sections--dialog": (page) => page.getByRole("dialog").locator("[data-sections]"),
  };
  // One story per boundary kind carries a footer, so its spacing is always checked.
  const withFooter = new Set(["patterns-sections--work-pane", "patterns-sections--page"]);

  // Compact frames, whose quiet headings share the size of the entries inside a section, centre a
  // rule in the boundary, and the whole separation exceeds the section spacing.
  for (const story of ["patterns-sections--work-pane", "patterns-sections--dialog"]) {
    await open(page, story);
    const space = await tokenLength(page, "--space-section");
    const { boundary, separations, footer } = await boundaries(containers[story]!(page));
    expect(boundary, story).toBe("rule");
    expect(separations.length, story).toBeGreaterThan(1);
    for (const { above, rule, below } of separations) {
      expect(rule, story).toBeGreaterThan(0);
      expect(above, story).toBeCloseTo(below, 0);
      expect(above + rule + below, story).toBeGreaterThan(space);
    }

    expect(footer !== null, story).toBe(withFooter.has(story));
    if (footer) {
      // The footer is not a section: no rule, and the frame's spacing above it.
      expect(footer.rule, story).toBe(0);
      expect(footer.above, story).toBeCloseTo(await tokenLength(page, "--space-6"), 0);
    }
  }

  // Pages and reading bodies separate sections by the token alone: moving it moves them.
  for (const story of ["patterns-sections--page", "patterns-sections--reading-dialog"]) {
    await open(page, story);
    for (const length of [await tokenLength(page, "--space-section"), 40]) {
      if (length === 40) {
        await page.addStyleTag({ content: ":root { --space-section: 40px; }" });
      }

      const { boundary, separations, footer } = await boundaries(containers[story]!(page));
      expect(boundary, story).toBe("space");
      expect(separations.length, story).toBeGreaterThan(1);
      for (const { above, rule, below } of separations) {
        expect(rule, story).toBe(0);
        expect(below, story).toBe(0);
        expect(above, story).toBeCloseTo(length, 0);
      }

      expect(footer !== null, story).toBe(withFooter.has(story));
      if (footer) {
        expect(footer.rule, story).toBe(0);
        expect(footer.above, story).toBeCloseTo(length, 0);
      }
    }
  }
});

test("a reference pane separates sections by twice the pane gap, without a rule", async ({
  page,
}) => {
  const story = "patterns-sections--reference-pane";
  await open(page, story);
  const { boundary, separations } = await boundaries(
    page.getByRole("group", { name: "Submission" }).locator("[data-sections]").first(),
  );
  const wide = (await tokenLength(page, "--space-6")) * 2;

  expect(wide).toBe(48);
  expect(boundary, story).toBe("wide");
  expect(separations.length, story).toBeGreaterThan(0);
  for (const { above, rule, below } of separations) {
    expect(rule, story).toBe(0);
    expect(below, story).toBe(0);
    expect(above, story).toBeCloseTo(wide, 0);
  }
});

test("workspace settings and the team directory share the page section spacing", async ({
  page,
}) => {
  await open(page, "features-team-manage-team--owner");
  const sections = page.locator("[data-sections]").filter({
    has: page.getByRole("region", { name: "Workspace directory" }),
  });

  const assertGap = async () => {
    const { separations } = await boundaries(sections);
    expect(separations).toHaveLength(1);
    expect(separations[0]!.above).toBeCloseTo(await tokenLength(page, "--space-section"), 0);
  };

  await assertGap();
  await page.addStyleTag({ content: ":root { --space-section: 40px; }" });
  await assertGap();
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

test("a field group's legend is heavier than its first field label", async ({ page }) => {
  for (const [story, name] of [
    ["features-applications-intake-form--applicant-submission", "Section 1"],
    ["features-applications-review-an-assigned-application--writing", "Notes against criteria"],
    ["features-applications-manage-reviews--criterion-notes", "Notes by criterion"],
  ] as const) {
    await open(page, story);
    const group = page.getByRole("group", { name }).first();
    const weights = await group.evaluate((node) => {
      const weight = (element: Element) => Number(getComputedStyle(element).fontWeight);

      return {
        legend: weight(node.querySelector(":scope > legend")!),
        label: weight(node.querySelector("label")!),
        border: getComputedStyle(node).borderTopWidth,
      };
    });
    expect(weights.legend, story).toBeGreaterThan(weights.label);
    expect(weights.border, story).toBe("0px");
  }
});

test("a field group's actions share the legend's row, centred on its title", async ({ page }) => {
  await open(page, "features-applications-intake-form--applicant-submission");
  const group = page.getByRole("group", { name: "Section 1", exact: true });
  const title = await group.locator("legend > span").first().boundingBox();
  const actions = await group.getByRole("button", { name: "Section 1 actions" }).boundingBox();
  const label = await group.locator("label").first().boundingBox();

  expect(title && actions && label).toBeTruthy();
  expect(
    Math.abs(title!.y + title!.height / 2 - (actions!.y + actions!.height / 2)),
  ).toBeLessThanOrEqual(1);
  expect(actions!.y + actions!.height).toBeLessThanOrEqual(label!.y);
});
