import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { encodeApplicationDetail, applicationView, roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";
import { fromMinorUnits } from "@merit/money";
import { Section } from "@merit/ui/sections";

import { GrantmakingMessagesProvider } from "../../../messages";
import { ApplicationHistory } from "./application-history";
import { ApplicationHistoryContent } from "./application-history-content";
import type { ApplicationHistoryEntry } from "./application-history-model";
import { SnapshotComparison } from "./application-snapshots";
import { entryOf, expectEntries } from "./comparison-entries.fixtures";

/** The reference pane's Version history section, which owns the title above the comparison. */
const VersionHistorySection = ({ children }: { children: ReactNode }) => (
  <GrantmakingMessagesProvider>
    <Section title="Version history">{children}</Section>
  </GrantmakingMessagesProvider>
);

const round = roundView(makeRound());
const original = applicationView(makeApplication());

const application = (
  version: number,
): typeof original & { submission: NonNullable<typeof original.submission> } => ({
  ...original,
  version: materialVersionSchema.parse(version),
  submission: {
    ...original.submission!,
    version,
    answers: [
      {
        questionId: "0c624d85-b955-5e5f-a53e-f124c33b7c1b",
        question: "Project overview",
        response: "We bring neighbours together.",
      },
      {
        questionId: "d9a76bac-b7fa-5995-a7a3-60495c376bc6",
        question: "Delivery plan",
        response: `Delivery arrangements ${version}.`,
      },
    ],
  },
});

const entry = (from: number, to: number): ApplicationHistoryEntry => ({
  revision: to,
  action: "application.revision_recorded",
  actor: "Dana Reed",
  provenance: { interface: "web" },
  reason: `Reason for version ${to}.`,
  recordedAt: "2027-01-19T11:00:00Z",
  before: encodeApplicationDetail({ round, application: application(from) }).application,
  after: encodeApplicationDetail({ round, application: application(to) }).application,
});

const renderComparison = (before: typeof original, after: typeof original) =>
  render(
    <ApplicationHistory
      application={after}
      history={[
        {
          ...entry(before.version, after.version),
          before: encodeApplicationDetail({ round, application: before }).application,
          after: encodeApplicationDetail({ round, application: after }).application,
        },
      ]}
    />,
    { wrapper: VersionHistorySection },
  );

describe("application history comparison", () => {
  it("identifies a PDF replacement even when filename, file size and entered answers match", async () => {
    const before = application(1);
    const after = application(2);
    after.submission.answers = before.submission.answers;
    const pdf = {
      id: "71000000-0000-4000-8000-000000000001",
      filename: "Budget.pdf",
      byteLength: 3170,
    };
    before.submission.pdfs = [pdf];
    after.submission.pdfs = [{ ...pdf, id: "71000000-0000-4000-8000-000000000002" }];
    render(
      <SnapshotComparison
        before={before}
        after={after}
        labels={{ fromLabel: "Version 1", toLabel: "Version 2" }}
      />,
      { wrapper: VersionHistorySection },
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(entryOf("Submitted PDFs").getByText("Changed")).toBeVisible();
    expect(entryOf("Submitted PDFs").getAllByText(pdf.filename)).toHaveLength(2);
    expect(
      screen.queryByText("No changes to these recorded fields or submitted sections."),
    ).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("tab", { name: "Full record" }));
    expect(
      within(screen.getByRole("region", { name: "Version 1" })).getByText(pdf.filename),
    ).toBeVisible();
  });

  it("identifies an order-only revision and keeps both section orders available in the full record", async () => {
    const before = application(1);
    const after = application(2);
    after.submission.answers = [...before.submission.answers].reverse();
    renderComparison(before, after);

    expect(
      screen.getByText(
        "Submission sections were reordered. Select Full record to compare their order.",
      ),
    ).toBeVisible();
    expect(
      screen.queryByText("No changes to these recorded fields or submitted sections."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Changed", { exact: true })).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("tab", { name: "Full record" }));

    const headings = (name: string) =>
      within(screen.getByRole("region", { name }))
        .getAllByRole("heading", { level: 4 })
        .map((heading) => heading.textContent);

    expect(headings("Version 1")).toEqual(["Project overview", "Delivery plan"]);
    expect(headings("Version 2 (current)")).toEqual(["Delivery plan", "Project overview"]);
  });

  it("formats both snapshots consistently and keeps missing facts distinct from empty text", () => {
    const before = application(1);
    const after = application(2);
    renderComparison(
      {
        ...before,
        title: "Earlier title",
        submission: {
          ...before.submission,
          organization: "Earlier applicant",
          contact: "Sam Morgan",
          contactEmail: "sam@example.test",
          projectPeriod: "Spring 2027",
          submittedOn: "2027-01-19",
        },
      },
      {
        ...after,
        title: "Current title",
        requested: fromMinorUnits(125050n),
        submission: {
          ...after.submission,
          organization: "Current applicant",
          contact: "Leah Martin",
          projectPeriod: "",
          submittedOn: "2027-01-20",
        },
      },
    );

    for (const [heading, previous, current] of [
      ["Application title", "Earlier title", "Current title"],
      ["Applicant", "Earlier applicant", "Current applicant"],
      ["Requested funding", "Not recorded", "€1,250.50"],
      ["Contact", "Sam Morgan", "Leah Martin"],
      ["Contact email", "sam@example.test", "Not recorded"],
      ["Submitted", "19 January 2027", "20 January 2027"],
    ] as const) {
      expect(entryOf(heading).getByText("Version 1").parentElement).toHaveTextContent(previous);
      expect(entryOf(heading).getByText("Version 2 (current)").parentElement).toHaveTextContent(
        current,
      );
    }
    expect(entryOf("Project period").getByText("Version 1").parentElement).toHaveTextContent(
      "Spring 2027",
    );
    expect(
      entryOf("Project period").getByText("Version 2 (current)").parentElement?.querySelector("p"),
    ).toBeEmptyDOMElement();
  });

  it.each(["Plan", ""])(
    "matches duplicate or blank headings by stable identity: %s",
    (question) => {
      const before = application(1);
      const after = application(2);
      before.submission!.answers = [
        {
          questionId: "10000000-0000-4000-8000-000000000001",
          question,
          response: "First old answer.",
        },
        {
          questionId: "10000000-0000-4000-8000-000000000002",
          question,
          response: "Second old answer.",
        },
      ];
      after.submission!.answers = [
        {
          questionId: "10000000-0000-4000-8000-000000000001",
          question,
          response: "First new answer.",
        },
        {
          questionId: "10000000-0000-4000-8000-000000000002",
          question,
          response: "Second new answer.",
        },
      ];
      renderComparison(before, after);

      expect(screen.getAllByRole("heading", { name: question || "Untitled section" })).toHaveLength(
        2,
      );
      for (const answer of [
        "First old answer.",
        "Second old answer.",
        "First new answer.",
        "Second new answer.",
      ]) {
        expect(screen.getByText(answer)).toBeInTheDocument();
      }
      expect(screen.queryByText("Added")).not.toBeInTheDocument();
      expect(screen.queryByText("Removed")).not.toBeInTheDocument();
    },
  );

  it("defaults to changes and replaces the comparison with complete before and after records", async () => {
    const before = application(1);
    const after = application(2);
    before.submission!.answers = [
      {
        questionId: "9e8cdd06-b965-551e-938f-43d2df580864",
        question: "Purpose",
        response: "Bring neighbours together.",
      },
      {
        questionId: "934b7d5b-253c-5308-8a6a-2cd276004967",
        question: "Budget",
        response: "Original costs.",
      },
      {
        questionId: "5a90f97d-c0a5-5f59-b616-dfefd403c0f8",
        question: "Old venue",
        response: "The former venue.",
      },
    ];
    after.submission!.answers = [
      {
        questionId: "934b7d5b-253c-5308-8a6a-2cd276004967",
        question: "Budget",
        response: "Updated costs.",
      },
      {
        questionId: "9e8cdd06-b965-551e-938f-43d2df580864",
        question: "Purpose",
        response: "Bring neighbours together.",
      },
      {
        questionId: "08009ae1-cc41-5d9e-ac9e-6e07e72ae6ba",
        question: "Access",
        response: "Step-free entrance.",
      },
    ];
    renderComparison(before, after);

    expect(
      screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(["Version 1 → Version 2", "Budget", "Access", "Old venue"]);
    expectEntries(["Budget", "Access", "Old venue"]);
    expect(entryOf("Budget").getByText("Version 1").parentElement).toHaveTextContent(
      "Original costs.",
    );
    expect(entryOf("Budget").getByText("Version 2 (current)").parentElement).toHaveTextContent(
      "Updated costs.",
    );
    expect(entryOf("Budget").getByText("Changed")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Purpose" })).not.toBeInTheDocument();
    expect(entryOf("Access").getByText("Added")).toBeVisible();
    expect(entryOf("Access").getByText("Version 1").parentElement).toHaveTextContent(
      "Not present in this version",
    );
    expect(entryOf("Access").getByText("Version 2 (current)").parentElement).toHaveTextContent(
      "Step-free entrance.",
    );
    expect(entryOf("Old venue").getByText("Removed")).toBeVisible();
    expect(entryOf("Old venue").getByText("Version 1").parentElement).toHaveTextContent(
      "The former venue.",
    );
    expect(entryOf("Old venue").getByText("Version 2 (current)").parentElement).toHaveTextContent(
      "Not present in this version",
    );
    expect(screen.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Full record" }));
    const previousRecord = within(screen.getByRole("region", { name: "Version 1" }));
    const currentRecord = within(screen.getByRole("region", { name: "Version 2 (current)" }));
    expect(previousRecord.getByText("Original costs.")).toBeVisible();
    expect(currentRecord.getByText("Updated costs.")).toBeVisible();
    expect(previousRecord.getByText("Bring neighbours together.")).toBeVisible();
    expect(currentRecord.getByText("Bring neighbours together.")).toBeVisible();
    expect(previousRecord.getByRole("heading", { name: "Old venue" })).toBeVisible();
    expect(currentRecord.queryByRole("heading", { name: "Old venue" })).not.toBeInTheDocument();
    expect(currentRecord.getByRole("heading", { name: "Access" })).toBeVisible();
    expect(previousRecord.queryByRole("heading", { name: "Access" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Original costs.")).toHaveLength(1);
    expect(screen.queryByRole("tabpanel", { name: "Changes" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Changes" }));
    expect(entryOf("Budget").getByText("Changed")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Version 1" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Purpose" })).not.toBeInTheDocument();
  });

  it.each([
    { missing: "earlier", beforePresent: false, afterPresent: true },
    { missing: "current", beforePresent: true, afterPresent: false },
    { missing: "both", beforePresent: false, afterPresent: false },
  ])(
    "shows missing $missing material without treating its sections as additions or removals",
    ({ beforePresent, afterPresent }) => {
      const before = application(1);
      const after = application(2);
      renderComparison(
        { ...before, submission: beforePresent ? before.submission : undefined },
        {
          ...after,
          requested: fromMinorUnits(0n),
          submission: afterPresent ? after.submission : undefined,
        },
      );

      expect(
        screen.getByText("Submitted material was not recorded for this version."),
      ).toBeVisible();
      expect(screen.queryByRole("heading", { name: "Project overview" })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Delivery plan" })).not.toBeInTheDocument();
      expect(screen.queryByText("Added")).not.toBeInTheDocument();
      expect(screen.queryByText("Removed")).not.toBeInTheDocument();
      expect(entryOf("Requested funding").getByText("Version 1").parentElement).toHaveTextContent(
        "Not recorded",
      );
      expect(
        entryOf("Requested funding").getByText("Version 2 (current)").parentElement,
      ).toHaveTextContent("€0");
    },
  );

  it("treats recorded empty submissions as available material", async () => {
    const before = application(1);
    const after = application(2);
    before.submission!.answers = [];
    after.submission!.answers = [];
    renderComparison(before, after);

    expect(
      screen.queryByText("Submitted material was not recorded for this version."),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("No changes to these recorded fields or submitted sections."),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Requested funding" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("tab", { name: "Full record" }));
    expect(screen.getByRole("region", { name: "Version 1" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Version 2 (current)" })).toBeVisible();
    expect(screen.getAllByText("Requested amount")).toHaveLength(2);
  });

  it("starts with the latest pair and allows nonadjacent comparisons without misattributing reasons", async () => {
    const user = userEvent.setup();
    render(
      <ApplicationHistory application={application(3)} history={[entry(1, 2), entry(2, 3)]} />,
      { wrapper: VersionHistorySection },
    );

    expect(screen.getByRole("button", { name: /Compare from/ })).toHaveTextContent("Version 2");
    expect(screen.getByRole("button", { name: /Compare to/ })).toHaveTextContent(
      "Version 3 (current)",
    );
    expect(screen.queryByText("Reason for version 2.")).not.toBeInTheDocument();
    expect(screen.queryByText("We bring neighbours together.")).not.toBeInTheDocument();
    expect(screen.queryByText("Unchanged")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Compare from/ }));
    await user.click(screen.getByRole("option", { name: "Version 1" }));

    expect(screen.getByText("Reason for version 2.")).toBeVisible();
    expect(screen.getByText("Reason for version 3.")).toBeVisible();

    await user.click(screen.getByRole("button", { name: /Compare to/ }));
    await user.click(screen.getByRole("option", { name: "Version 2" }));

    expect(screen.queryByText("Reason for version 3.")).not.toBeInTheDocument();
    expect(screen.queryByText("Version 2 (current)")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Compare from/ }));
    await user.click(screen.getByRole("option", { name: "Version 2" }));

    expect(screen.getByRole("button", { name: /Compare to/ })).toHaveTextContent(
      "Version 3 (current)",
    );
  });

  it("preserves an unavailable reviewed basis until the person chooses a recorded version", async () => {
    const user = userEvent.setup();
    render(
      <ApplicationHistory
        application={application(3)}
        history={[entry(2, 3)]}
        initialFromVersion={1}
      />,
      { wrapper: VersionHistorySection },
    );

    expect(
      screen.getByText(
        "Version 1 is not available for comparison. Choose another recorded version.",
      ),
    ).toBeVisible();
    expect(screen.queryByText("Delivery arrangements 2.")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Version 3 (current)" })).toHaveTextContent(
      "Delivery arrangements 3.",
    );
    expect(screen.queryByRole("tab", { name: "Changes" })).not.toBeInTheDocument();
    expect(screen.queryByText("Added", { exact: true })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Compare from/ }));
    await user.click(screen.getByRole("option", { name: "Version 2" }));

    expect(screen.getByText("Delivery arrangements 2.")).toBeVisible();
  });

  it("compares the latest pair once older history pages load", () => {
    // The newest page holds only a contact correction of the current version.
    const correction = { ...entry(3, 3), revision: 5, action: "application.contact_corrected" };
    const revision = { ...entry(2, 3), revision: 4 };
    const { rerender } = render(
      <ApplicationHistory application={application(3)} history={[correction]} hasMore />,
      { wrapper: VersionHistorySection },
    );

    rerender(<ApplicationHistory application={application(3)} history={[correction, revision]} />);

    const from = screen.getByRole("button", { name: /Compare from/ });
    expect(from).toHaveTextContent("Version 2");
    expect(from).not.toHaveTextContent("not available");
    expect(screen.getByRole("button", { name: /Compare to/ })).toHaveTextContent(
      "Version 3 (current)",
    );
    expect(screen.getByRole("tab", { name: "Changes" })).toBeVisible();
  });

  it("compares from an unavailable reviewed basis once its history page loads", () => {
    const { rerender } = render(
      <ApplicationHistory
        application={application(3)}
        history={[entry(2, 3)]}
        initialFromVersion={1}
        hasMore
      />,
      { wrapper: VersionHistorySection },
    );
    expect(screen.queryByRole("tab", { name: "Changes" })).not.toBeInTheDocument();

    rerender(
      <ApplicationHistory
        application={application(3)}
        history={[entry(1, 2), entry(2, 3)]}
        initialFromVersion={1}
      />,
    );

    const from = screen.getByRole("button", { name: /Compare from/ });
    expect(from).toHaveTextContent("Version 1");
    expect(from).not.toHaveTextContent("not available");
    expect(screen.getByRole("tab", { name: "Changes" })).toBeVisible();
  });

  it("keeps a chosen From version when later history pages load", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ApplicationHistory
        application={application(4)}
        history={[entry(2, 3), entry(3, 4)]}
        hasMore
      />,
      { wrapper: VersionHistorySection },
    );

    await user.click(screen.getByRole("button", { name: /Compare from/ }));
    await user.click(screen.getByRole("option", { name: "Version 2" }));
    rerender(
      <ApplicationHistory
        application={application(4)}
        history={[entry(1, 2), entry(2, 3), entry(3, 4)]}
      />,
    );

    expect(screen.getByRole("button", { name: /Compare from/ })).toHaveTextContent("Version 2");
  });

  it("keeps To on the current version when the person chooses only From", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ApplicationHistory application={application(3)} history={[entry(1, 2), entry(2, 3)]} />,
      { wrapper: VersionHistorySection },
    );

    await user.click(screen.getByRole("button", { name: /Compare from/ }));
    await user.click(screen.getByRole("option", { name: "Version 1" }));
    rerender(
      <ApplicationHistory
        application={application(4)}
        history={[entry(1, 2), entry(2, 3), entry(3, 4)]}
      />,
    );

    expect(screen.getByRole("button", { name: /Compare from/ })).toHaveTextContent("Version 1");
    expect(screen.getByRole("button", { name: /Compare to/ })).toHaveTextContent(
      "Version 4 (current)",
    );
  });

  it("does not offer a fabricated earlier version for records without history", () => {
    render(<ApplicationHistory application={application(3)} history={[]} />, {
      wrapper: VersionHistorySection,
    });

    expect(
      screen.getByText("An earlier submission is not available for comparison."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /Compare from/ })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Version 3 (current)" })).toHaveTextContent(
      "Delivery arrangements 3.",
    );
  });
});

it("shows both headings when an identified question is renamed without changing its answer", () => {
  const questionId = "10000000-0000-4000-8000-000000000001";
  const before = application(1);
  const after = application(2);
  before.submission!.answers = [{ questionId, question: "Old heading", response: "Same response" }];
  after.submission!.answers = [{ questionId, question: "New heading", response: "Same response" }];
  renderComparison(before, after);
  const changed = entryOf("New heading");
  expect(changed.getByText("Old heading")).toBeVisible();
  expect(changed.getByText("Old heading").tagName).toBe("P");
  expect(changed.getAllByText("Same response")).toHaveLength(2);
  expect(changed.queryByText("Unchanged")).not.toBeInTheDocument();
  expect(changed.queryByText("Added")).not.toBeInTheDocument();
});

it("opens a recorded change in place of the version history and returns to it as it was", async () => {
  const user = userEvent.setup();
  render(
    <ApplicationHistoryContent
      application={application(3)}
      page={{ entries: [entry(1, 2), entry(2, 3)] }}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );
  await user.click(screen.getByRole("button", { name: /Compare from/ }));
  await user.click(screen.getByRole("option", { name: "Version 1" }));

  const activity = within(screen.getByRole("region", { name: "Application history" }));
  await user.click(activity.getAllByRole("button", { name: "View recorded change" })[0]!);
  expect(screen.queryByRole("region", { name: "Version history" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Back to application history" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Back to application history" }));
  expect(screen.getByRole("region", { name: "Version history" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Compare from/ })).toHaveTextContent("Version 1");
});
