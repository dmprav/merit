import { render as renderBase, screen, within } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import { Button } from "../../components/button/button";
import {
  DialogContent,
  ModalDialog,
  PickerPopover,
  PopoverDialog,
} from "../../components/dialog/dialog";
import { Disclosure } from "../../components/disclosure/disclosure";
import { CompanionPanel } from "../application-shell/companion-panel";
import {
  ReferencePane,
  ReferenceWorkspace,
  WorkPane,
} from "../reference-workspace/reference-workspace";
import { Timeline, TimelineEntry } from "../timeline/timeline";
import { OutlineStep, Section, Sections, type SectionProps } from "./sections";

const render = (ui: ReactElement) =>
  renderBase(ui, {
    wrapper: ({ children }) => <MessagesProvider messages={{}}>{children}</MessagesProvider>,
  });

let pushed = false;

beforeEach(() => {
  pushed = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: pushed && query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Two sibling sections, as a feature composes them. */
const Pair = () => (
  <Sections>
    <Section title="Application details">
      <p>Saturday Repair Collective</p>
    </Section>
    <Section title="Staff summary">
      <p>12 group repair workshops.</p>
    </Section>
  </Sections>
);

const workspace = (children: ReactNode) => (
  <ReferenceWorkspace>
    <ReferencePane label="Submission">
      <p>Answers</p>
    </ReferencePane>
    <WorkPane label="Application work">{children}</WorkPane>
  </ReferenceWorkspace>
);

const modal = (children: ReactNode) => (
  <ModalDialog title="Current submission" trigger={null} isOpen>
    {children}
  </ModalDialog>
);

const popover = (children: ReactNode) => (
  <PopoverDialog title="Demo guide" trigger={<Button>Guide</Button>} isOpen>
    {children}
  </PopoverDialog>
);

const companion = () => (
  <CompanionPanel
    label="Merit AI"
    isOpen
    onClose={() => {}}
    closeLabel="Close Merit AI"
    resizeLabel="Resize Merit AI"
  >
    <Pair />
  </CompanionPanel>
);

const nested = (children: ReactNode) => (
  <Section title="Outer">
    <Section title="Inner">{children}</Section>
  </Section>
);

type Frame = {
  heading: 2 | 3 | 4 | 5;
  emphasis: "default" | "quiet";
  named: boolean;
  boundary: "rule" | "space" | "wide" | null;
  capped: boolean;
  reading: boolean;
};

const page: Frame = {
  heading: 2,
  emphasis: "default",
  named: true,
  boundary: "space",
  capped: false,
  reading: false,
};
const pane: Frame = { ...page, heading: 3, emphasis: "quiet", boundary: "rule", capped: true };
const dialog: Frame = { ...pane, named: false };
const reference: Frame = { ...page, heading: 3, boundary: "wide" };
const toolbarReference: Frame = { ...reference, heading: 2 };
const readingDialog: Frame = { ...page, heading: 3, named: false, reading: true };

/** The section holding `title`, read from the heading the person finds. */
const sectionOf = (title: string) =>
  screen.getByRole("heading", { name: title }).closest("section")!;

/** What a person and the section's styles get from the frame, for the section headed `title`. */
const frameOf = (title: string): Frame & { level: string | null; section: boolean } => {
  const heading = screen.getByRole("heading", { name: title });
  const section = heading.closest("section")!;
  const header = heading.closest("[data-level]")!;
  const region = screen.queryByRole("region", { name: heading.textContent! });

  return {
    heading: Number(heading.tagName.slice(1)) as Frame["heading"],
    level: header.getAttribute("data-level"),
    section: section.hasAttribute("data-section"),
    emphasis: header.getAttribute("data-emphasis") as Frame["emphasis"],
    named: region === section && section.hasAttribute("aria-labelledby"),
    boundary: (section.closest("[data-sections]")?.getAttribute("data-boundary") ??
      null) as Frame["boundary"],
    capped: header.hasAttribute("data-capped"),
    reading: header.getAttribute("data-scale") === "reading",
  };
};

const expected = (frame: Frame) => ({ ...frame, level: String(frame.heading), section: true });

/**
 * The cap and boundary the section's outline gave it, beside what the frame body's own
 * attributes say they should be.
 */
const agreementOf = (title: string) => {
  const header = screen.getByRole("heading", { name: title }).closest("[data-level]")!;
  const body = header.closest("[data-frame-body]");
  const sections = header.closest("[data-sections]");
  const reading = body?.hasAttribute("data-reading") ?? false;
  const referenceBody = body?.hasAttribute("data-reference-body") ?? false;
  // Content in a frame or overlay but outside a body, such as a picker's options, is compact.
  const compact = body
    ? !reading && !referenceBody
    : Boolean(header.closest("[data-frame], [role=dialog]"));

  return {
    outline: {
      reading: header.getAttribute("data-scale") === "reading",
      capped: header.hasAttribute("data-capped"),
      boundary: sections?.getAttribute("data-boundary"),
    },
    body: {
      reading,
      capped: compact,
      boundary: sections ? (compact ? "rule" : referenceBody ? "wide" : "space") : undefined,
    },
  };
};

describe("the frame decides each section's heading, emphasis, naming and boundary", () => {
  it.each<{ name: string; ui: () => ReactElement; frame: Frame; pushPanel?: boolean }>([
    { name: "a page", ui: () => <Pair />, frame: page },
    {
      name: "a work pane inside a nested section",
      ui: () => nested(workspace(<Pair />)),
      frame: pane,
    },
    {
      name: "a task form filling the work pane",
      ui: () => (
        <ReferenceWorkspace>
          <WorkPane label="Application work" fill>
            <DialogContent footer={<button>Save</button>}>
              <Pair />
            </DialogContent>
          </WorkPane>
        </ReferenceWorkspace>
      ),
      frame: pane,
    },
    {
      name: "a reference pane",
      ui: () => (
        <ReferenceWorkspace>
          <ReferencePane label="Submission">
            <Pair />
          </ReferencePane>
          <WorkPane label="Application work">
            <p>Notes</p>
          </WorkPane>
        </ReferenceWorkspace>
      ),
      frame: reference,
    },
    {
      name: "a reference pane with a toolbar, whose bar holds no heading",
      ui: () => (
        <ReferenceWorkspace>
          <ReferencePane label="Submission" toolbar={<span>Reference</span>}>
            <Pair />
          </ReferencePane>
          <WorkPane label="Application work">
            <p>Notes</p>
          </WorkPane>
        </ReferenceWorkspace>
      ),
      frame: toolbarReference,
    },
    // Opened from deep in a page's outline, so only the companion's own reset gives it h3.
    {
      name: "a companion panel beside the page, opened from a nested section",
      pushPanel: true,
      ui: () => nested(companion()),
      frame: pane,
    },
    {
      name: "a companion sheet below 1400 pixels, opened from a nested section",
      ui: () => nested(companion()),
      frame: pane,
    },
    {
      name: "a modal dialog",
      ui: () =>
        modal(
          <DialogContent>
            <Pair />
          </DialogContent>,
        ),
      frame: dialog,
    },
    { name: "a popover dialog", ui: () => popover(<Pair />), frame: dialog },
    {
      name: "a modal whose children are not wrapped in DialogContent",
      ui: () => modal(<Pair />),
      frame: dialog,
    },
    {
      name: "a picker popover",
      ui: () => (
        <PickerPopover title="Choose reviewers" trigger={<Button>Reviewers</Button>} isOpen>
          <Pair />
        </PickerPopover>
      ),
      frame: dialog,
    },
    {
      name: "a reading dialog",
      ui: () =>
        modal(
          <DialogContent reading>
            <Pair />
          </DialogContent>,
        ),
      frame: readingDialog,
    },
    {
      name: "a reading body in the work pane",
      ui: () => (
        <ReferenceWorkspace>
          <WorkPane label="Application work" fill>
            <DialogContent reading>
              <Pair />
            </DialogContent>
          </WorkPane>
        </ReferenceWorkspace>
      ),
      frame: { ...readingDialog, named: true },
    },
  ])("in $name", ({ ui, frame, pushPanel }) => {
    pushed = pushPanel ?? false;
    render(ui());

    for (const title of ["Application details", "Staff summary"]) {
      expect(frameOf(title), title).toEqual(expected(frame));
      const { outline, body } = agreementOf(title);
      expect(outline, title).toEqual(body);
    }
  });

  const overlays = [
    {
      overlay: "a modal dialog",
      ui: () =>
        modal(
          <DialogContent>
            <Sections>
              <Section title="In the overlay">
                <p>Overlay content</p>
              </Section>
            </Sections>
          </DialogContent>,
        ),
    },
    {
      overlay: "a popover dialog",
      ui: () =>
        popover(
          <Sections>
            <Section title="In the overlay">
              <p>Overlay content</p>
            </Section>
          </Sections>,
        ),
    },
  ];
  const triggers = [
    { from: "a page", wrap: (children: ReactNode) => children },
    { from: "a section nested in a page", wrap: nested },
    { from: "a work pane", wrap: workspace },
  ];

  it.each(triggers.flatMap((trigger) => overlays.map((overlay) => ({ ...trigger, ...overlay }))))(
    "in $overlay opened from $from, never inheriting the trigger's frame",
    ({ wrap, ui }) => {
      render(<>{wrap(ui())}</>);

      expect(frameOf("In the overlay")).toEqual(expected(dialog));
      const { outline, body } = agreementOf("In the overlay");
      expect(outline).toEqual(body);
    },
  );
});

describe("OutlineStep", () => {
  it("heads the view at the frame's level and its sections one level below, keeping the boundary", () => {
    render(
      <ReferenceWorkspace>
        <ReferencePane label="Submission" toolbar={<span>Reference</span>}>
          <OutlineStep title="View title">
            <Sections>
              <Section title="First">
                <p>One</p>
              </Section>
              <Section title="Second">
                <p>Two</p>
              </Section>
            </Sections>
          </OutlineStep>
        </ReferencePane>
        <WorkPane label="Application work">
          <p>Notes</p>
        </WorkPane>
      </ReferenceWorkspace>,
    );

    expect(screen.getByRole("heading", { name: "View title" }).tagName).toBe("H2");
    const first = screen.getByRole("heading", { name: "First" });
    expect(first.tagName).toBe("H3");
    expect(first.closest("[data-sections]")).toHaveAttribute("data-boundary", "wide");
  });

  it("starts one level lower in a pane titled in its bar", () => {
    render(
      <ReferenceWorkspace>
        <ReferencePane label="Submission">
          <OutlineStep title="View title">
            <p>Body</p>
          </OutlineStep>
        </ReferencePane>
        <WorkPane label="Application work">
          <p>Notes</p>
        </WorkPane>
      </ReferenceWorkspace>,
    );

    expect(screen.getByRole("heading", { name: "View title" }).tagName).toBe("H3");
  });
});

describe("nesting", () => {
  it("keeps the section spacing between sections nested in a reference pane's section", () => {
    render(
      <ReferenceWorkspace>
        <ReferencePane label="Submission" toolbar={<span>Reference</span>}>
          <Sections>
            <Section title="Outer">
              <Sections>
                <Section title="First inner">
                  <p>One</p>
                </Section>
                <Section title="Second inner">
                  <p>Two</p>
                </Section>
              </Sections>
            </Section>
          </Sections>
        </ReferencePane>
        <WorkPane label="Application work">
          <p>Notes</p>
        </WorkPane>
      </ReferenceWorkspace>,
    );

    const boundary = (title: string) =>
      screen.getByRole("heading", { name: title }).closest("[data-sections]");

    expect(boundary("Outer")).toHaveAttribute("data-boundary", "wide");
    expect(boundary("First inner")).toHaveAttribute("data-boundary", "space");
  });

  it("keeps the pane's wide boundary between parallel records nested in a reference section", () => {
    render(
      <ReferenceWorkspace>
        <ReferencePane label="Submission">
          <Sections>
            <Section title="Version history">
              <Sections layout="columns">
                <Section title="Version 1">
                  <p>Neighbour Table</p>
                </Section>
                <Section title="Version 2 (current)">
                  <p>Neighbour Table</p>
                </Section>
              </Sections>
            </Section>
          </Sections>
        </ReferencePane>
        <WorkPane label="Application work">
          <p>Notes</p>
        </WorkPane>
      </ReferenceWorkspace>,
    );

    expect(
      screen.getByRole("heading", { name: "Version 1" }).closest("[data-sections]"),
    ).toHaveAttribute("data-boundary", "wide");
  });

  it("steps a nested section's heading down one level, to h5 at most, with the frame's rules", () => {
    render(
      <Section title="Assessment criteria">
        <Section title="Community need">
          <Section title="Evidence">
            <Section title="Survey">
              <Section title="Responses">
                <p>42 responses.</p>
              </Section>
            </Section>
          </Section>
        </Section>
      </Section>,
    );

    expect(
      ["Assessment criteria", "Community need", "Evidence", "Survey", "Responses"].map(
        (title) => screen.getByRole("heading", { name: title }).tagName,
      ),
    ).toEqual(["H2", "H3", "H4", "H5", "H5"]);
    expect(frameOf("Evidence")).toEqual(expected({ ...page, boundary: null, heading: 4 }));
  });

  it("keeps quiet emphasis and unnamed groups for sections nested in a dialog", () => {
    render(
      modal(
        <DialogContent>
          <Section title="Answers">
            <Section title="Community need">
              <p>Answer</p>
            </Section>
          </Section>
        </DialogContent>,
      ),
    );

    expect(frameOf("Community need")).toEqual(expected({ ...dialog, boundary: null, heading: 4 }));
  });

  it("starts a frame body inside a section below the section, never at a duplicate level", () => {
    render(
      <Section title="Application">
        <DialogContent label="Answers">
          <Section title="Community need">
            <p>Answer</p>
          </Section>
        </DialogContent>
        <Section title="Budget">
          <DialogContent label="Lines">
            <Section title="Venue hire">
              <p>€4,000</p>
            </Section>
          </DialogContent>
        </Section>
      </Section>,
    );

    expect(frameOf("Community need")).toEqual(expected({ ...pane, boundary: null, heading: 3 }));
    expect(frameOf("Venue hire")).toEqual(expected({ ...pane, boundary: null, heading: 4 }));
    const { outline, body } = agreementOf("Venue hire");
    expect(outline).toEqual(body);
  });
});

describe("Sections", () => {
  it("renders a footer after the last section, outside every section", () => {
    render(
      <Sections footer={<Button variant="secondary">Start recommendation</Button>}>
        <Section title="Application details">
          <p>Details</p>
        </Section>
        <Section title="Review">
          <p>Reviews</p>
        </Section>
      </Sections>,
    );
    const action = screen.getByRole("button", { name: "Start recommendation" });
    const footer = action.closest("[data-sections-footer]")!;
    const sections = footer.parentElement!;

    expect(sections).toHaveAttribute("data-sections");
    expect(sections.lastElementChild).toBe(footer);
    expect(footer).not.toHaveAttribute("data-section");
    expect(action.closest("section")).toBeNull();
    expect(footer.previousElementSibling).toBe(sectionOf("Review"));
  });

  it("leaves out conditional children and the footer when there is none", () => {
    const hidden = false as boolean;
    const { rerender } = render(
      <Sections>
        <Section title="Application details">
          <p>Details</p>
        </Section>
        {hidden && <Section title="Review" />}
      </Sections>,
    );
    rerender(
      <Sections footer={hidden && <Button>Start recommendation</Button>}>
        <Section title="Application details">
          <p>Details</p>
        </Section>
        {hidden && <Section title="Review" />}
      </Sections>,
    );
    const sections = sectionOf("Application details").parentElement!;

    expect(sections.children).toHaveLength(1);
    expect(sections.querySelector("[data-sections-footer]")).toBeNull();
  });

  it("sets parallel sections in columns within a container sized by the set, keeping the boundary", () => {
    render(
      workspace(
        <Sections layout="columns">
          <Section title="Version 1">
            <p>Neighbour Table</p>
          </Section>
          <Section title="Version 2 (current)">
            <p>Neighbour Table</p>
          </Section>
        </Sections>,
      ),
    );
    const sections = sectionOf("Version 1").parentElement!;

    expect(sections).toHaveAttribute("data-layout", "columns");
    // Columns keep the frame's boundary for when they stack, and the naming of their sections.
    expect(sections).toHaveAttribute("data-boundary", "rule");
    expect(sections.parentElement).not.toHaveAttribute("data-sections");
    expect(sections.parentElement?.children).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Version 2 (current)" })).toBeVisible();
  });

  it("keeps the sections repeated inside parallel sections from naming the same region twice", () => {
    const record = (version: string) => (
      <Section key={version} title={version}>
        <Sections>
          <Section title={`Community need in ${version}`}>
            <p>Weekly shared meals.</p>
          </Section>
        </Sections>
      </Section>
    );

    render(
      workspace(
        <>
          <Sections layout="columns">{["Version 1", "Version 2"].map(record)}</Sections>
          <Sections>{record("Version 3")}</Sections>
        </>,
      ),
    );

    expect(screen.getByRole("region", { name: "Version 1" })).toBeVisible();
    expect(
      screen.queryByRole("region", { name: /^Community need in Version [12]$/ }),
    ).not.toBeInTheDocument();
    // Still a section under its version, one heading level down.
    const need = screen.getByRole("heading", { name: "Community need in Version 1" });
    expect(need.closest("[data-section]")).not.toBeNull();
    // The contrasting stacked record: its nested section stays a region. This fails if a section
    // inside any Section loses its name, rather than only one inside a parallel column.
    expect(screen.getByRole("region", { name: "Community need in Version 3" })).toBeVisible();
  });

  it("takes no footer in a columns set", () => {
    const columns = (
      // @ts-expect-error A columns set's footer would become a column of its own.
      <Sections layout="columns" footer={<button type="button">Compare</button>}>
        <Section title="Version 1">
          <p>Neighbour Table</p>
        </Section>
      </Sections>
    );

    expect(columns.props).toHaveProperty("layout", "columns");
  });

  it("stacks sections by default", () => {
    render(<Pair />);

    expect(sectionOf("Application details").parentElement).toHaveAttribute("data-layout", "stack");
  });

  it("accepts a lone section outside Sections, with no boundary of its own", () => {
    render(
      <Section
        title="Merit AI"
        count={2}
        meta="On for this workspace"
        actions={<Button variant="quiet">Change</Button>}
      >
        <p>Merit AI can read applications.</p>
      </Section>,
    );
    const section = screen.getByRole("region", { name: "Merit AI 2" });

    expect(section.closest("[data-sections]")).toBeNull();
    expect(within(section).getByText("On for this workspace")).toBeVisible();
    expect(
      within(section).getByRole("button", { name: "Change" }).closest("[data-header-actions]"),
    ).not.toBeNull();
  });

  it("lets a feature return focus to a section's heading", () => {
    const headingRef = { current: null as HTMLHeadingElement | null };
    render(
      <Section title="Review" headingRef={headingRef}>
        <p>Reviews</p>
      </Section>,
    );

    expect(headingRef.current).toBe(screen.getByRole("heading", { name: "Review" }));
    expect(headingRef.current).toHaveAttribute("tabindex", "-1");
  });
});

const VersionHistory = () => (
  <Disclosure title="Version history" defaultExpanded>
    <Timeline>
      <TimelineEntry title="Version 2" />
    </Timeline>
  </Disclosure>
);

describe("disclosure and timeline headings in the section outline", () => {
  it("keeps the page defaults at h3 and steps down inside a section", () => {
    const { rerender } = render(<VersionHistory />);

    expect(screen.getByRole("heading", { name: "Version history", level: 3 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Version 2", level: 3 })).toBeVisible();

    rerender(
      <Section title="Current decision">
        <VersionHistory />
      </Section>,
    );

    expect(screen.getByRole("heading", { name: "Version history", level: 3 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Version 2", level: 4 })).toBeVisible();
  });

  it("keeps the pane defaults at h3 and follows a section without a disclosure", () => {
    const { rerender } = render(workspace(<VersionHistory />));

    expect(screen.getByRole("heading", { name: "Version history", level: 3 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Version 2", level: 3 })).toBeVisible();

    rerender(
      workspace(
        <Section title="Current decision">
          <Timeline>
            <TimelineEntry title="Version 2" />
          </Timeline>
        </Section>,
      ),
    );

    expect(screen.getByRole("heading", { name: "Version 2", level: 4 })).toBeVisible();
  });

  it("caps both headings at h5 in a deeply nested section", () => {
    render(
      nested(
        <Section title="Current decision">
          <VersionHistory />
        </Section>,
      ),
    );

    expect(screen.getByRole("heading", { name: "Version history", level: 5 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Version 2", level: 5 })).toBeVisible();
  });

  it("honors an explicit heading level and uses it to place defaulted entries", () => {
    render(
      nested(
        <Disclosure title="Version history" headingLevel={3} defaultExpanded>
          <Timeline>
            <TimelineEntry title="Version 2" />
            <TimelineEntry title="Version 1" headingLevel={3} />
          </Timeline>
        </Disclosure>,
      ),
    );

    expect(screen.getByRole("heading", { name: "Version history", level: 3 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Version 2", level: 4 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Version 1", level: 3 })).toBeVisible();
  });
});

it("leaves heading level, emphasis and presentation to the frame", () => {
  expectTypeOf<SectionProps>().not.toHaveProperty("level");
  expectTypeOf<SectionProps>().not.toHaveProperty("emphasis");
  expectTypeOf<SectionProps>().not.toHaveProperty("className");
  expectTypeOf<SectionProps>().not.toHaveProperty("style");
  expectTypeOf<SectionProps>().not.toHaveProperty("as");
  expectTypeOf<SectionProps>().not.toHaveProperty("landmark");
  expectTypeOf<SectionProps>().not.toHaveProperty("gap");
  // @ts-expect-error -- the frame decides the heading level.
  <Section title="Review" level={3} />;
  // @ts-expect-error -- the frame decides the emphasis.
  <Section title="Review" emphasis="quiet" />;
  // @ts-expect-error -- shared components take no class names.
  <Section title="Review" className="review" />;
  // @ts-expect-error -- shared components take no inline styles.
  <Section title="Review" style={{}} />;
});
