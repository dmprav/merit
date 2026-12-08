import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, assert, describe, expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { roundView } from "@merit/grantmaking/api";
import type { RoundClosureSummary } from "@merit/grantmaking/api";
import {
  makeApplication,
  makeAssessment,
  makeReviewRequest,
  makeReviewedApplication,
  makeRound,
} from "@merit/grantmaking/testing/fixtures";
import { fromMinorUnits } from "@merit/money";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { Toasts } from "@merit/ui/toast";

import type { RoundClosureData } from "../../../contracts/pages";
import { GrantmakingMessagesProvider } from "../../../messages";
import { FundingRoundPreview as FundingRoundView } from "../../../testing/application-list-preview";

// The list owns its three states: current reviews, a conditional proposal, and revised material.
const makeRoundWithReviewStates = () =>
  roundView(
    makeRound({
      purpose: "Support local activities.",
      manager: "Dana Reed",
      meetingDate: "2027-01-21",
      budget: fromMinorUnits(6000000n),
      decisionStatus: "Decisions pending",
      applications: [
        {
          ...makeReviewedApplication(),
          id: "first",
          title: "Neighbour Table",
          requested: fromMinorUnits(2400000n),
          managerRecommendation: {
            position: "Fund",
            allocation: fromMinorUnits(2400000n),
            reasoning: "Support the meals.",
          },
        },
        {
          ...makeReviewedApplication(),
          id: "second",
          title: "Ride Together",
          requested: fromMinorUnits(2800000n),
          managerRecommendation: {
            position: "Fund with a condition",
            allocation: fromMinorUnits(2800000n),
            reasoning: "Confirm the provider.",
          },
        },
        makeApplication({
          id: "third",
          title: "Workshop Saturdays",
          version: 2,
          requested: fromMinorUnits(2200000n),
          submission: { version: 2, organization: "Repair Collective", answers: [] },
          attention: ["Updated budget needs review", "Written provider confirmation missing"],
          managerRecommendation: {
            position: "Defer",
            allocation: fromMinorUnits(0n),
            reasoning: "Await the revised assessment.",
          },
          reviews: {
            revision: 2,
            assessments: [makeAssessment()],
            requests: [
              makeReviewRequest({
                id: "d3ab8fdf-929e-5c8f-87df-4d6a2b5e79f7",
                contactId: "jules",
                reviewer: "Jules",
                applicationVersion: 2,
              }),
            ],
          },
        }),
      ],
    }),
  );

describe("funding round overview", () => {
  afterEach(() => vi.useRealTimers());

  it("shows the remaining conditions and closes only after confirming the latest summary and recovers a failed refresh", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const summary: RoundClosureSummary = {
      token: "first",
      endedAt: null,
      endedBy: null,
      conditionsConfirmed: [{ publicId: "earlier", title: "Earlier award" }],
      funded: 1,
      committed: { minorUnits: "200000", currency: "EUR" },
      declined: 0,
      outstandingReviews: 2,
      unresolved: [
        {
          publicId: "conditional",
          title: "Community project",
          reason: "conditions",
          conditions: "Provide the permit",
          decisionRevision: 3,
        },
      ],
    };
    const settled = { ...summary, token: "settled", unresolved: [] };
    const read = vi
      .fn<RoundClosureData["read"]>()
      .mockResolvedValueOnce({ status: "ok", summary })
      .mockResolvedValueOnce({ status: "ok", summary: settled })
      .mockResolvedValueOnce({
        status: "ok",
        summary: { ...settled, token: "new", outstandingReviews: 1 },
      });
    const end = vi
      .fn<RoundClosureData["end"]>()
      .mockResolvedValueOnce({ status: "conflict" })
      .mockResolvedValueOnce({ status: "ok" });
    const confirmConditions = vi
      .fn<RoundClosureData["confirmConditions"]>()
      .mockResolvedValue({ status: "ok" });

    let finishRefresh: () => void = () => {};

    const refreshing = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    const refresh = vi
      .fn<RoundClosureData["refresh"]>()
      .mockReturnValueOnce(refreshing)
      .mockRejectedValue(new Error("Refresh failed"));
    render(
      <>
        <Toasts />
        <FundingRoundView
          round={makeRoundWithReviewStates()}
          closure={{ read, end, confirmConditions, refresh }}
          renderApplicationLink={(app) => <a href={`/applications/${app.id}`}>{app.title}</a>}
        />
      </>,
      { wrapper: GrantmakingMessagesProvider },
    );
    // An open round has no closing summary to read before the dialog opens.
    expect(screen.queryByRole("region", { name: "How the round closed" })).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "End round" }));
    expect(await screen.findByRole("link", { name: "Community project" })).toHaveAttribute(
      "href",
      "/applications/conditional",
    );
    expect(screen.getByText("Provide the permit")).toBeVisible();
    // The unresolved applications are a section of the preview, headed at the dialog's level.
    const unresolved = within(screen.getByRole("dialog")).getByRole("heading", {
      name: "Applications to resolve",
      level: 3,
    });
    expect(unresolved.closest("[data-section]")).not.toBeNull();
    // The dialog previews the closure; confirmed conditions are only reported once the round ended.
    expect(screen.queryByText("Conditions confirmed")).not.toBeInTheDocument();
    expect(screen.queryByText("Funded with conditions")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "End round permanently" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm conditions met" }));
    expect(confirmConditions).toHaveBeenCalledWith("conditional", 3);
    expect(
      await screen.findByText("Ending the round will close 2 outstanding review requests."),
    ).toBeVisible();
    const confirm = screen.getByRole("button", { name: "End round permanently" });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    finishRefresh();
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    expect(
      await screen.findByText("Ending the round will close 1 outstanding review request."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "End round permanently" }));
    expect(end.mock.calls).toEqual([["settled"], ["new"]]);
    expect(await screen.findByText("Round ended")).toBeVisible();
    const warningName = "Saved, but the latest round could not be loaded.";
    const recovery = await waitForWithTimers(() =>
      screen.getByRole("alertdialog", { name: warningName }),
    );
    refresh.mockClear().mockResolvedValue(undefined);
    await user.click(within(recovery).getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: warningName })).not.toBeInTheDocument(),
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("shows how an ended round closed on its overview, and reloads a summary that failed", async () => {
    const user = userEvent.setup();
    const summary: RoundClosureSummary = {
      token: "ended",
      endedAt: "2026-07-08T15:00:00.000Z",
      endedBy: "Dana Reed",
      funded: 2,
      committed: { minorUnits: "2600000", currency: "EUR" },
      declined: 1,
      outstandingReviews: 0,
      conditionsConfirmed: [{ publicId: "first", title: "Neighbour Table" }],
      unresolved: [],
    };
    const retry = vi.fn();
    const closure = { read: vi.fn(), end: vi.fn(), confirmConditions: vi.fn(), refresh: vi.fn() };
    const props = {
      round: {
        ...makeRoundWithReviewStates(),
        budget: fromMinorUnits(4000000n),
        endedAt: summary.endedAt,
      },
      closure,
      renderApplicationLink: (app: { id: string; title: string }) => (
        <a href={`/applications/${app.id}`}>{app.title}</a>
      ),
    };
    const view = render(<FundingRoundView {...props} endedClosure={{ state: "loading" }} />, {
      wrapper: GrantmakingMessagesProvider,
    });
    const closed = within(screen.getByRole("region", { name: "How the round closed" }));

    expect(closed.getByText("Loading round summary…")).toBeVisible();
    view.rerender(<FundingRoundView {...props} endedClosure={{ state: "failed", retry }} />);

    expect(closed.getByText("The round summary could not be loaded.")).toBeVisible();
    await user.click(closed.getByRole("button", { name: "Reload summary" }));
    expect(retry).toHaveBeenCalledOnce();
    view.rerender(<FundingRoundView {...props} endedClosure={{ state: "ok", summary }} />);

    expect(closed.getByText("€26,000 of €40,000")).toBeVisible();
    expect(closed.getByText("Funded").closest("div")).toHaveTextContent("2");
    expect(closed.getByText("Declined").closest("div")).toHaveTextContent("1");
    expect(closed.getByRole("link", { name: "Neighbour Table" })).toHaveAttribute(
      "href",
      "/applications/first",
    );
    expect(closed.getByText("Conditions confirmed")).toBeVisible();
    const conditions = closed.getByRole("region", { name: "Funded with conditions" });
    expect(
      within(conditions).getByRole("heading", { name: "Funded with conditions", level: 3 }),
    ).toBeVisible();
    expect(closed.getByText("Recorded by Dana Reed")).toBeVisible();
    expect(closed.getByRole("time")).toHaveAttribute("datetime", summary.endedAt);
    expect(screen.queryByRole("button", { name: "End round" })).not.toBeInTheDocument();
    expect(closure.read).not.toHaveBeenCalled();
    expect(closure.end).not.toHaveBeenCalled();
  });

  it("keeps round properties available beside both sections", async () => {
    const user = userEvent.setup();
    render(<FundingRoundView round={makeRoundWithReviewStates()} />, {
      wrapper: GrantmakingMessagesProvider,
    });
    const properties = screen.getByRole("complementary", { name: "Round properties" });

    expect(properties).toBeVisible();
    expect(within(properties).getByText("21 January 2027")).toBeVisible();
    expect(within(properties).getByText("Dana Reed")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Overview" }));

    expect(properties).toBeVisible();

    await user.click(screen.getByRole("tab", { name: /Applications/ }));

    expect(properties).toBeVisible();
    expect(within(properties).getByRole("region", { name: "Round summary" })).toBeVisible();
    expect(screen.getByText("Decisions pending")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Overview" }));

    expect(screen.getByRole("complementary", { name: "Round properties" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Round summary" })).not.toBeInTheDocument();
  });

  it("sorts exact allocations, keeps missing recommendations last, and retains sorting across tabs", async () => {
    const user = userEvent.setup();
    const round = makeRoundWithReviewStates();
    const [first, second, third] = round.applications;

    assert.isDefined(first);
    assert.isDefined(second);
    assert.isDefined(third);

    first.managerRecommendation!.allocation = fromMinorUnits(0n);
    second.managerRecommendation!.allocation = fromMinorUnits(9007199254740993n);
    third.managerRecommendation!.allocation = fromMinorUnits(9007199254740992n);
    round.applications.push({
      ...first,
      id: "missing",
      title: "Unwritten recommendation",
      managerRecommendation: null,
    });
    render(<FundingRoundView round={roundView(round)} section="applications" />, {
      wrapper: GrantmakingMessagesProvider,
    });

    const order = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[0]?.textContent);

    const proposed = screen.getByRole("button", { name: "Proposed" });
    await user.click(proposed);

    expect(order()).toEqual([
      expect.stringContaining(first.title),
      expect.stringContaining(third.title),
      expect.stringContaining(second.title),
      expect.stringContaining("Unwritten recommendation"),
    ]);

    await user.click(proposed);

    expect(order()).toEqual([
      expect.stringContaining(second.title),
      expect.stringContaining(third.title),
      expect.stringContaining(first.title),
      expect.stringContaining("Unwritten recommendation"),
    ]);

    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await user.click(screen.getByRole("tab", { name: /Applications/ }));

    expect(order()[0]).toContain(second.title);
    expect(screen.getByRole("button", { name: "Proposed" }).closest("th")).toHaveAttribute(
      "aria-sort",
      "descending",
    );

    await user.click(screen.getByRole("button", { name: "Proposed" }));

    expect(order()).toEqual([
      expect.stringContaining(first.title),
      expect.stringContaining(second.title),
      expect.stringContaining(third.title),
      expect.stringContaining("Unwritten recommendation"),
    ]);
  });

  it("distinguishes outdated and awaiting reviews without presenting static concerns as live status", () => {
    render(<FundingRoundView round={makeRoundWithReviewStates()} section="applications" />, {
      wrapper: GrantmakingMessagesProvider,
    });

    const summary = within(screen.getByRole("complementary", { name: "Round properties" }));
    expect(summary.getByText("5 of 6 reviewed")).toBeVisible();
    expect(summary.getByRole("button", { name: "Review details for this round" })).toBeVisible();

    const workshop = within(screen.getByRole("row", { name: /Workshop Saturdays/ }));

    expect(workshop.getByText("1 of 2 reviewed")).toBeVisible();
    expect(
      workshop.getByRole("button", { name: "Review details for Workshop Saturdays" }),
    ).toBeVisible();
    expect(screen.queryByText("Updated budget needs review")).not.toBeInTheDocument();
    expect(screen.queryByText("Written provider confirmation missing")).not.toBeInTheDocument();
  });

  it("separates round context from the application working view using keyboard-accessible tabs", async () => {
    const user = userEvent.setup();
    const round = makeRoundWithReviewStates();
    render(<FundingRoundView round={round} />, { wrapper: GrantmakingMessagesProvider });

    expect(screen.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Round summary" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Overview" }));

    expect(screen.queryByRole("table", { name: "Applications" })).not.toBeInTheDocument();
    expect(screen.getByText(round.purpose)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Assessment criteria" })).toBeVisible();
    expect(screen.getByText("€60,000")).toBeVisible();
    expect(screen.getByText("21 January 2027")).toBeVisible();
    expect(
      within(screen.getByRole("complementary", { name: "Round properties" })).getByText(
        round.manager,
      ),
    ).toBeVisible();

    await user.keyboard("{ArrowRight}");

    expect(screen.getByRole("table", { name: "Applications" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Round summary" })).toHaveTextContent(
      "Remaining if approved€8,000",
    );
    expect(screen.queryByText(round.purpose)).not.toBeInTheDocument();
  });

  it("distinguishes having no reviewers assigned from having current reviews", () => {
    const round = makeRoundWithReviewStates();

    assert.isDefined(round.applications[0]);

    round.applications[0].reviews = {
      revision: reviewRevisionSchema.parse(0),
      requests: [],
      assessments: [],
    };
    render(<FundingRoundView round={roundView(round)} section="applications" />, {
      wrapper: GrantmakingMessagesProvider,
    });

    const unassigned = within(screen.getByRole("row", { name: /Neighbour Table/ }));

    expect(unassigned.getByText("None assigned")).toBeVisible();
    expect(unassigned.queryByText(/current/)).not.toBeInTheDocument();

    const reviewed = within(screen.getByRole("row", { name: /Ride Together/ }));

    expect(reviewed.getByText("2 of 2 reviewed")).toBeVisible();
  });

  it("keeps an absent manager recommendation distinct from a deferral", () => {
    const round = makeRoundWithReviewStates();

    assert.isDefined(round.applications[0]);

    round.applications[0].managerRecommendation = null;
    render(<FundingRoundView round={roundView(round)} section="applications" />, {
      wrapper: GrantmakingMessagesProvider,
    });

    const unwritten = within(screen.getByRole("row", { name: /Neighbour Table/ }));

    expect(unwritten.getByText("Not yet recommended")).toBeVisible();
    expect(unwritten.getByText("—")).toBeVisible();
    expect(unwritten.queryByText("Defer")).not.toBeInTheDocument();
    expect(unwritten.queryByText("No funding proposed")).not.toBeInTheDocument();

    const deferred = within(screen.getByRole("row", { name: /Workshop Saturdays/ }));

    expect(deferred.getByText("Defer")).toBeVisible();
    expect(deferred.getByText("€0")).toBeVisible();
    expect(deferred.queryByText("No funding proposed")).not.toBeInTheDocument();
  });
});

describe("committee decisions in the round", () => {
  it("shows each application's decision beside, and apart from, its recommendation", () => {
    render(
      <FundingRoundView
        round={makeRoundWithReviewStates()}
        section="applications"
        decisions={{ first: { outcome: "Decline" }, second: { outcome: "Fund with conditions" } }}
      />,
      { wrapper: GrantmakingMessagesProvider },
    );

    expect(screen.getByRole("columnheader", { name: /Decision/ })).toBeVisible();
    const funded = within(screen.getByRole("row", { name: /Neighbour Table/ }));
    // The committee's decision differs from, and does not replace, the recommendation.
    expect(funded.getByText("Decline")).toBeVisible();
    expect(funded.getByText("Fund")).toBeVisible();
    expect(
      within(screen.getByRole("row", { name: /Ride Together/ })).getByText("Fund with conditions"),
    ).toBeVisible();
    const undecided = within(screen.getByRole("row", { name: /Workshop Saturdays/ }));
    expect(undecided.getByText("No decision")).toBeVisible();
    expect(undecided.getByText("Defer")).toBeVisible();
  });

  it("reports committed and available funding beside the proposed total", () => {
    const base = makeRoundWithReviewStates();
    const round = {
      ...base,
      totals: {
        ...base.totals,
        committed: fromMinorUnits(2400000n),
        available: fromMinorUnits(3600000n),
      },
    };
    render(<FundingRoundView round={round} section="applications" />, {
      wrapper: GrantmakingMessagesProvider,
    });
    const summary = within(screen.getByRole("region", { name: "Round summary" }));

    expect(summary.getByText("Proposed")).toBeVisible();
    expect(summary.getByText("Committed")).toBeVisible();
    expect(summary.getByText("€24,000")).toBeVisible();
    expect(summary.getByText("Available")).toBeVisible();
    expect(summary.getByText("€36,000")).toBeVisible();
  });
});

it("qualifies known requests and explains unknown amounts beside the total", async () => {
  const user = userEvent.setup();
  const round = { ...makeRoundWithReviewStates(), budget: null };

  assert.isDefined(round.applications[0]);

  round.applications[0].requested = null;

  assert.isDefined(round.applications[1]);

  round.applications[1].requested = fromMinorUnits(0n);
  render(<FundingRoundView round={roundView(round)} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });
  const summary = within(screen.getByRole("region", { name: "Round summary" }));

  expect(summary.getByText("Known requests")).toBeVisible();
  expect(summary.getByText("€22,000")).toBeVisible();
  expect(summary.queryByText("1 requested amount is not known.")).not.toBeInTheDocument();
  expect(
    within(screen.getByRole("complementary", { name: "Round properties" })).getByText("Not set"),
  ).toBeVisible();
  // Both the remaining and the available figure report that no budget exists.
  expect(summary.getAllByText("Budget not set")).toHaveLength(2);
  expect(
    within(screen.getByRole("row", { name: /Neighbour Table/ })).getByLabelText(
      "Requested amount not known",
    ),
  ).toBeVisible();
  expect(within(screen.getByRole("row", { name: /Ride Together/ })).getByText("€0")).toBeVisible();
  await user.click(summary.getByRole("button", { name: "Unknown requested amounts" }));
  expect(screen.getByRole("group", { name: "Unknown requested amounts" })).toHaveTextContent(
    "1 requested amount is not known.",
  );
});

it("combines applicant search and review filters without changing whole-round totals", async () => {
  const user = userEvent.setup();
  render(<FundingRoundView round={makeRoundWithReviewStates()} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });
  const summary = screen.getByRole("region", { name: "Round summary" });
  const originalSummary = summary.textContent;
  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.type(screen.getByRole("searchbox", { name: "Search applications" }), "  REPAIR  ");
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );

  expect(screen.getByRole("row", { name: /Workshop Saturdays/ })).toBeVisible();
  expect(screen.queryByRole("row", { name: /Neighbour Table/ })).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("1 of 3 applications");

  if (!screen.queryByRole("dialog", { name: "Filter applications" })) {
    await user.click(screen.getByRole("button", { name: "Filter" }));
  }
  await user.click(screen.getByRole("button", { name: "Reviews Any" }));
  await user.click(screen.getByRole("option", { name: "Awaiting reviews" }));
  await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-haspopup", "listbox"));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );

  expect(screen.getByRole("row", { name: /Workshop Saturdays/ })).toBeVisible();

  if (!screen.queryByRole("dialog", { name: "Filter applications" })) {
    await user.click(screen.getByRole("button", { name: "Filter" }));
  }
  await user.click(screen.getByRole("button", { name: "Recommendation Any" }));
  await user.click(screen.getByRole("option", { name: "No recommendation" }));
  await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-haspopup", "listbox"));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );

  expect(screen.getByText("No applications match your search and filter.")).toBeVisible();
  expect(summary.textContent).toBe(originalSummary);

  if (!screen.queryByRole("dialog", { name: "Filter applications" })) {
    await user.click(screen.getByRole("button", { name: "Filter" }));
  }
  await user.click(screen.getByRole("button", { name: "Clear filters" }));

  expect(screen.getByRole("searchbox")).toHaveValue("");
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );
  expect(screen.getAllByRole("row")).toHaveLength(4);
});

const withdrawal = {
  withdrawnOn: "2027-01-10",
  reason: "The applicant found other funding.",
  recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2027-01-11T09:00:00Z" },
};

const makeRoundWithWithdrawal = () => {
  const round = makeRoundWithReviewStates();
  return roundView({
    ...round,
    applications: [
      ...round.applications,
      {
        ...makeReviewedApplication(),
        id: "fourth",
        title: "Garden Share",
        withdrawal,
        requested: fromMinorUnits(9000000n),
        managerRecommendation: {
          position: "Fund",
          allocation: fromMinorUnits(9000000n),
          reasoning: "Withdrawn since.",
        },
        reviews: {
          revision: reviewRevisionSchema.parse(1),
          assessments: [],
          requests: [
            makeReviewRequest({
              id: "1498ff95-9a6a-516a-9b85-e197ccc2e409",
              contactId: "sam",
              reviewer: "Sam",
            }),
          ],
        },
      },
    ],
  });
};

it("labels withdrawn applications and explains exclusions through whole-round scope", async () => {
  const user = userEvent.setup();
  const without = render(
    <FundingRoundView round={makeRoundWithReviewStates()} section="applications" />,
    {
      wrapper: GrantmakingMessagesProvider,
    },
  );
  expect(screen.queryByText(/withdrawn application/)).not.toBeInTheDocument();
  expect(screen.queryByRole("row", { name: /Withdrawn/ })).not.toBeInTheDocument();
  const unchanged = screen.getByRole("region", { name: "Round summary" }).textContent;
  without.unmount();

  const round = makeRoundWithWithdrawal();
  render(<FundingRoundView round={round} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });
  const summary = screen.getByRole("region", { name: "Round summary" });

  expect(
    within(summary).queryByText("1 withdrawn application not counted."),
  ).not.toBeInTheDocument();
  expect(summary.textContent).toBe(unchanged);
  expect(
    within(screen.getByRole("row", { name: /Garden Share/ })).getByText("Withdrawn"),
  ).toBeVisible();
  expect(
    within(screen.getByRole("row", { name: /Neighbour Table/ })).queryByText("Withdrawn"),
  ).not.toBeInTheDocument();
  await user.click(within(summary).getByRole("button", { name: "Round totals scope" }));
  const explanation = screen.getByRole("group", { name: "Round totals scope" });
  expect(explanation).toHaveTextContent(
    "Totals cover the whole round, regardless of the application filters.",
  );
  expect(explanation).toHaveTextContent("1 withdrawn application not counted.");
});

it("combines participation and review criteria without implicitly excluding withdrawn applications", async () => {
  const user = userEvent.setup();
  render(<FundingRoundView round={makeRoundWithWithdrawal()} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });

  expect(screen.getByRole("row", { name: /Garden Share/ })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(screen.getByRole("button", { name: "Reviews Any" }));
  await user.click(screen.getByRole("option", { name: "Awaiting reviews" }));
  await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-haspopup", "listbox"));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("row", { name: /Garden Share/ })).toBeVisible();
  expect(screen.getByRole("row", { name: /Workshop Saturdays/ })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(screen.getByRole("button", { name: "Participation Any" }));
  await user.click(screen.getByRole("option", { name: "Active" }));
  await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-haspopup", "listbox"));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole("row", { name: /Garden Share/ })).not.toBeInTheDocument();
  expect(screen.getByRole("row", { name: /Workshop Saturdays/ })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(screen.getByRole("button", { name: "Participation Active" }));
  await user.click(screen.getByRole("option", { name: "Withdrawn" }));
  await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-haspopup", "listbox"));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("status")).toHaveTextContent("1 of 4 applications");
  expect(screen.getByRole("row", { name: /Garden Share/ })).toBeVisible();
  expect(screen.queryByRole("row", { name: /Workshop Saturdays/ })).not.toBeInTheDocument();

  // Sorting still works across the mixed list.
  if (!screen.queryByRole("dialog", { name: "Filter applications" })) {
    await user.click(screen.getByRole("button", { name: "Filter" }));
  }
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Filter applications" })).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole("button", { name: "Requested" }));
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(4);
  expect(within(rows[0]!).getByText("Workshop Saturdays")).toBeVisible();
  expect(screen.getByRole("row", { name: /Garden Share/ })).toBeVisible();
});

it("sorts requested amounts exactly and keeps unknown amounts last in both directions", async () => {
  const user = userEvent.setup();
  const round = makeRoundWithReviewStates();

  assert.isDefined(round.applications[0]);

  round.applications[0].requested = null;

  assert.isDefined(round.applications[1]);

  round.applications[1].requested = fromMinorUnits(9007199254740993n);

  assert.isDefined(round.applications[2]);

  round.applications[2].requested = fromMinorUnits(9007199254740992n);
  render(<FundingRoundView round={roundView(round)} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });
  await user.click(screen.getByRole("button", { name: "Requested" }));

  expect(screen.getAllByRole("row")[1]).toHaveTextContent("Workshop Saturdays");
  expect(screen.getAllByRole("row")[3]).toHaveTextContent("Neighbour Table");

  await user.click(screen.getByRole("button", { name: "Requested" }));

  expect(screen.getAllByRole("row")[1]).toHaveTextContent("Ride Together");
  expect(screen.getAllByRole("row")[3]).toHaveTextContent("Neighbour Table");
});

it.each([
  ["Dana Reed", false, "Dana Reed", false],
  ["Samira Patel", true, "Samira Patel", true],
  ["  ", true, "Unassigned", false],
  ["  ", false, "Name not recorded", false],
])(
  "keeps manager identity and assignment states explicit in round properties",
  (manager, managerNeedsReassignment, label, warning) => {
    const round = { ...makeRoundWithReviewStates(), manager, managerNeedsReassignment };
    render(<FundingRoundView round={round} />, { wrapper: GrantmakingMessagesProvider });
    const properties = within(screen.getByRole("complementary", { name: "Round properties" }));
    expect(properties.getByText(label)).toBeVisible();
    expect(Boolean(properties.queryByRole("button", { name: "Reassignment needed" }))).toBe(
      warning,
    );
  },
);

it("keeps excess allocations visible and explains their draft status beside the affected fact", async () => {
  const user = userEvent.setup();
  const round = makeRoundWithReviewStates();
  round.budget = fromMinorUnits(5000000n);
  render(<FundingRoundView round={roundView(round)} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });
  const summary = within(screen.getByRole("region", { name: "Round summary" }));
  expect(summary.getByText("Over budget if approved")).toBeVisible();
  expect(summary.getByText("€2,000")).toBeVisible();
  expect(summary.queryByText(/These are draft recommendations/)).not.toBeInTheDocument();
  const warning = summary.getByRole("button", { name: "Over budget" });
  expect(warning.closest("dd")).toHaveTextContent("€2,000");
  await user.click(warning);
  expect(screen.getByRole("group", { name: "Over budget" })).toHaveTextContent(
    "Proposed allocations exceed the round budget by €2,000. These are draft recommendations, not funding commitments.",
  );
});

it("keeps an earlier recommendation warning separate from review progress", async () => {
  const user = userEvent.setup();
  const round = makeRoundWithReviewStates();
  const first = round.applications[0]!;
  first.version = materialVersionSchema.parse(2);
  first.managerRecommendation!.recorded = { applicationVersion: 1, date: "2027-01-10" };
  render(<FundingRoundView round={round} section="applications" />, {
    wrapper: GrantmakingMessagesProvider,
  });
  const cells = within(screen.getByRole("row", { name: /Neighbour Table/ })).getAllByRole("cell");
  const warning = within(cells[2]!).getByRole("button", {
    name: "Recommendation uses an earlier version",
  });
  expect(
    within(cells[1]!).queryByRole("button", { name: "Recommendation uses an earlier version" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Earlier version")).not.toBeInTheDocument();
  await user.click(warning);
  expect(
    screen.getByRole("group", { name: "Recommendation uses an earlier version" }),
  ).toHaveTextContent("This recommendation was recorded for an earlier application version.");
});
