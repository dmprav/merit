import { stripVTControlCharacters } from "node:util";

import type { APIRequestContext, Page } from "@playwright/test";

import { expect, type BrowserError } from "@merit/test-support/browser";

/**
 * Stories whose play functions assume a desktop viewport and throw at 390px (a Testing Library
 * assertion or a missing element). They fail the same way on the base commit, before the edge
 * alignment change, and test:stories owns them at their intended viewport.
 */
const KNOWN_MOBILE_PLAY_FAILURES = new Map([
  // Each fragment is what that story's failing assertion prints about the element it cannot see.
  ["features-workspace-search--results", 'data-key="round:k7m2p9x4n6rt"'],
  ["features-workspace-search--no-matches", "is not visible:\n  <p"],
  ["features-workspace-search--loading-keeps-results", 'data-key="application:b8q3w5j7c2df"'],
  ["features-workspace-search--failure", "is not visible:\n  <p"],
  ["features-workspace-request-access--submitting", 'aria-label="Request an invitation"'],
  ["features-team-manage-team--invite-reviewer", 'aria-haspopup="listbox"'],
  ["features-team-manage-team--resume-access", 'data-key="edit"'],
  [
    "features-merit-ai-conversation--closed",
    'Unable to find role="button" and name "Ask Merit AI"',
  ],
  ["features-contacts-edit-contact--saving", 'aria-label="Edit contact details"'],
  ["features-contacts-directory--no-search-results", 'aria-label="Clear search"'],
  [
    "features-applications-manage-reviewer-invitations--undelivered-invitation",
    'data-key="resend"',
  ],
  ["features-applications-manage-intake--ready-for-review", 'data-key="start_revision"'],
]);

/**
 * The sweep runs as a fixed number of parallel chunks, each taking its share of the feature and
 * pattern stories from the served Storybook's index at run time. No build has to exist when the
 * tests are collected, and every story is covered however many there are.
 */
export const SWEEP_CHUNKS = 18;

const sweptStories = async (request: APIRequestContext) => {
  const response = await request.get("/index.json");
  expect(response.ok(), "the served Storybook has an index").toBe(true);
  const index = (await response.json()) as {
    entries: Record<string, { id: string; type: string }>;
  };

  return Object.values(index.entries)
    .filter((entry) => entry.type === "story" && /^(features|patterns)-/.test(entry.id))
    .map((entry) => entry.id)
    .toSorted();
};

/** At 390px only the known play-function failures are allowed; every other error still fails. */
const dropKnownMobileFailures = (browserErrors: BrowserError[], width: number) => {
  if (width >= 500) {
    return;
  }

  const known = (error: BrowserError) => {
    const id = new URL(error.url).searchParams.get("id") ?? "";
    const fragment = KNOWN_MOBILE_PLAY_FAILURES.get(id);

    return fragment !== undefined && stripVTControlCharacters(error.message).includes(fragment);
  };

  browserErrors.splice(0, browserErrors.length, ...browserErrors.filter((error) => !known(error)));
};

/**
 * Visits this chunk's share of the feature and pattern stories once each, calling `inspect` on
 * every rendered story, then drops the known mobile play-function failures from `browserErrors`.
 * Every check that measures all stories shares this one visit.
 */
export const sweepStories = async (
  {
    page,
    request,
    browserErrors,
    chunk,
  }: { page: Page; request: APIRequestContext; browserErrors: BrowserError[]; chunk: number },
  inspect: (story: string) => Promise<void>,
) => {
  const all = await sweptStories(request);
  const size = Math.ceil(all.length / SWEEP_CHUNKS);
  for (const story of all.slice(chunk * size, chunk * size + size)) {
    await page.goto(`/iframe.html?id=${story}&viewMode=story`);
    // "error" marks a finding the story's own checks report, such as an accessibility rule;
    // the story is rendered and measurable either way.
    await expect(page.locator("#storybook-root"), story).toHaveAttribute(
      "data-story-ready",
      /^(true|error)$/,
    );
    await inspect(story);
  }

  dropKnownMobileFailures(browserErrors, page.viewportSize()!.width);
};

/**
 * Every action in a section header: one line tall, and the trailing quiet one ending on the
 * row's edge.
 */
export const headerActions = (page: Page) =>
  page.evaluate(() => {
    const textEnd = (node: Element) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let end = Number.NEGATIVE_INFINITY;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (text.textContent?.trim()) {
          const range = document.createRange();
          range.selectNodeContents(text);
          end = Math.max(end, ...[...range.getClientRects()].map((rect) => rect.right));
        }
      }

      return end;
    };

    // One line of text between the button's own padding and border, or its minimum height.
    const singleLine = (button: HTMLElement) => {
      const style = getComputedStyle(button);
      const lines =
        Number.parseFloat(style.lineHeight) +
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.borderBottomWidth);
      return Math.max(Number.parseFloat(style.minHeight), lines);
    };

    const asides = [...document.querySelectorAll("[data-header-actions]")];
    return asides.flatMap((aside) => {
      const buttons = [...aside.querySelectorAll<HTMLElement>("button, a")].filter(
        (button) => button.getClientRects().length > 0,
      );
      const edge = aside.parentElement!.getBoundingClientRect().right;
      return buttons.map((button) => {
        const box = button.getBoundingClientRect();
        const trailing = button === buttons[buttons.length - 1];
        const quiet = button.dataset.variant === "quiet";
        const glyph = button.dataset.iconOnly ? button.querySelector("svg") : null;
        return {
          name: button.textContent?.trim() || button.getAttribute("aria-label") || "",
          height: box.height,
          single: singleLine(button),
          // Only a trailing quiet action is outdented to the edge.
          end:
            trailing && quiet
              ? glyph
                ? glyph.getBoundingClientRect().right
                : textEnd(button)
              : null,
          edge,
        };
      });
    });
  });

/**
 * Where a boundary, ruled or spaced, must be clearly larger than the space inside the section
 * before it: at least this many times the largest gap between consecutive stacked boxes in that
 * section.
 */
const WEAK_BOUNDARY_RATIO = 2;

export type SectionFinding =
  /**
   * Two sibling sections that each start with a heading, separated outside `Sections`: stacked,
   * overlapping, or side by side anywhere but in a columns set.
   */
  | { kind: "unmanaged"; heading: string; gap: number; rule: boolean }
  /** A section whose first visible child is a rule. */
  | { kind: "leading-divider"; heading: string }
  /** A child of `Sections` that is neither a `Section` nor its footer. */
  | { kind: "stray-child"; element: string }
  /** Separations within one `Sections` that differ by more than 1px. */
  | { kind: "uneven"; heading: string; separations: number[] }
  /** A separation smaller than the ratio times the largest gap inside the earlier section. */
  | { kind: "weak"; heading: string; boundary: string; separation: number; largestGap: number }
  /** A painted border that disagrees with the container's `data-boundary`. */
  | { kind: "treatment-mismatch"; heading: string; boundary: string; painted: boolean }
  /** Sibling sections side by side in a set that stacks them: only a columns set may. */
  | { kind: "layout-mismatch"; heading: string; layout: string };

/**
 * How sibling sections are separated on the current story: the boundaries `Sections` owns, and
 * any sections still separated by hand.
 */
export const sectionFindings = (page: Page): Promise<SectionFinding[]> =>
  page.evaluate((ratio) => {
    const findings: SectionFinding[] = [];

    const visible = (node: Element) =>
      node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";

    const visibleChildren = (node: Element) => [...node.children].filter(visible);

    const name = (section: Element) =>
      section.querySelector("h2, h3, h4, h5")?.textContent?.trim().slice(0, 60) ?? "";

    const describe = (node: Element) =>
      `${node.tagName.toLowerCase()}${node.getAttribute("aria-label") ? ` "${node.getAttribute("aria-label")}"` : ""}: ${node.textContent?.trim().slice(0, 40) ?? ""}`;

    // The section's first visible text sits in an h2 to h5.
    const startsWithHeading = (section: Element) => {
      const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const parent = text.parentElement;
        if (text.textContent?.trim() && parent && visible(parent)) {
          return parent.closest("h2, h3, h4, h5") !== null && section.contains(parent);
        }
      }

      return false;
    };

    const painted = (style: CSSStyleDeclaration, side: "Top" | "Bottom") =>
      Number.parseFloat(style[`border${side}Width`]) > 0 &&
      style[`border${side}Style`] !== "none" &&
      style[`border${side}Color`] !== "rgba(0, 0, 0, 0)";

    // From the bottom of one section to where the next one's content starts.
    const separation = (before: Element, after: Element) => {
      const style = getComputedStyle(after);
      return (
        after.getBoundingClientRect().top +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.paddingTop) -
        before.getBoundingClientRect().bottom
      );
    };

    // The boxes share no horizontal extent, as sections set in columns do.
    const sideBySide = (first: Element, second: Element) => {
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      return a.right <= b.left || b.right <= a.left;
    };

    // The second box starts below the first and overlaps it horizontally.
    const stacked = (above: Element, below: Element) =>
      !sideBySide(above, below) &&
      below.getBoundingClientRect().top >= above.getBoundingClientRect().bottom - 0.5;

    // Only sections in a columns set may sit side by side without forming a vertical run.
    const inColumns = (node: Element) =>
      node.closest('[data-sections][data-layout="columns"]') !== null;

    // The largest gap between consecutive, horizontally overlapping boxes stacked inside the
    // section's content, not counting its header, the row of a form's own actions, or sections
    // nested in their own container.
    const largestInnerGap = (section: Element) => {
      let largest = 0;

      const measure = (boxes: Element[]) => {
        boxes.forEach((box, index) => {
          const next = boxes[index + 1];
          if (next && !next.matches("[data-form-actions]") && stacked(box, next)) {
            largest = Math.max(
              largest,
              next.getBoundingClientRect().top - box.getBoundingClientRect().bottom,
            );
          }

          if (!box.matches("[data-sections]")) {
            measure(visibleChildren(box));
          }
        });
      };

      measure(visibleChildren(section).slice(1));
      return largest;
    };

    for (const section of document.querySelectorAll("section")) {
      const first = visibleChildren(section)[0];
      if (visible(section) && first?.matches("hr, [role=separator]")) {
        findings.push({ kind: "leading-divider", heading: name(section) });
      }

      // Hand-built siblings: overlapping or side-by-side boxes count too, unless a columns set
      // holds both side by side.
      const next = section.nextElementSibling;
      if (
        next?.tagName === "SECTION" &&
        !section.parentElement?.matches("[data-sections]") &&
        visible(section) &&
        visible(next) &&
        !(sideBySide(section, next) && inColumns(section) && inColumns(next)) &&
        startsWithHeading(section) &&
        startsWithHeading(next)
      ) {
        findings.push({
          kind: "unmanaged",
          heading: name(next),
          gap: Math.round(
            next.getBoundingClientRect().top - section.getBoundingClientRect().bottom,
          ),
          rule:
            painted(getComputedStyle(next), "Top") || painted(getComputedStyle(section), "Bottom"),
        });
      }
    }

    for (const container of document.querySelectorAll("[data-sections]")) {
      if (!visible(container)) {
        continue;
      }

      const boundary = container.getAttribute("data-boundary") ?? "";
      const layout = container.getAttribute("data-layout") ?? "stack";
      const children = visibleChildren(container);
      for (const child of children) {
        if (!child.matches("[data-section], [data-sections-footer]")) {
          findings.push({ kind: "stray-child", element: describe(child) });
        }
      }

      const sections = children.filter((child) => child.matches("[data-section]"));
      const separations: number[] = [];
      sections.slice(1).forEach((section, index) => {
        const before = sections[index]!;
        // Columns set parallel sections side by side; a stacked set never should. Any other pair,
        // even one that overlaps, is measured: a negative separation is weak and uneven.
        if (sideBySide(before, section)) {
          if (layout !== "columns") {
            findings.push({ kind: "layout-mismatch", heading: name(section), layout });
          }
          return;
        }

        const space = separation(before, section);
        separations.push(Math.round(space * 10) / 10);
        const ruled = painted(getComputedStyle(section), "Top");
        if (ruled !== (boundary === "rule")) {
          findings.push({
            kind: "treatment-mismatch",
            heading: name(section),
            boundary,
            painted: ruled,
          });
        }

        const largestGap = largestInnerGap(before);
        if (space < ratio * largestGap) {
          findings.push({
            kind: "weak",
            heading: name(section),
            boundary,
            separation: Math.round(space),
            largestGap: Math.round(largestGap),
          });
        }
      });

      if (separations.length > 0 && Math.max(...separations) - Math.min(...separations) > 1) {
        findings.push({ kind: "uneven", heading: name(sections[0]!), separations });
      }
    }

    return findings;
  }, WEAK_BOUNDARY_RATIO);
