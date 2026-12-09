import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { AiReviewEntry } from "@merit/reviews/domain";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { ReferencePane, ReferenceWorkspace, WorkPane } from "@merit/ui/reference-workspace";
import { Toasts } from "@merit/ui/toast";

import type { AiReviewData } from "../../contracts/ai-review";
import {
  aiReviewDataFixture,
  aiReviewFixture,
  earlierAiReviewFixture,
  outdatedAiReviewFixture,
} from "../../testing/ai-review.fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { AiReviewContent } from "./ai-review-content";
import { AiReviewFeedback } from "./ai-review-feedback";
import { AiReviewOverview } from "./ai-review-overview";
import { useAiReviewWork } from "./use-ai-review-work";

const Harness = ({
  data,
  onInspectVersion,
  readOnly,
}: {
  data: AiReviewData;
  onInspectVersion?: (version: number) => void;
  readOnly?: boolean;
}) => {
  const work = useAiReviewWork(data);
  if (!work) {
    return null;
  }
  return (
    <>
      <input aria-label="Elsewhere" />
      <AiReviewOverview work={work} onSelect={work.reading.open} readOnly={readOnly} />
      <AiReviewContent work={work} onInspectVersion={onInspectVersion} />
      <AiReviewFeedback work={work} />
      <Toasts />
    </>
  );
};

/** A page that reads as `reloaded` once its refresh has completed, as the server's page does. */
const ReloadingHarness = ({
  data,
  reloaded,
}: {
  data: AiReviewData;
  reloaded: Partial<AiReviewData>;
}) => {
  const [page, setPage] = useState(data);
  return (
    <Harness
      data={{
        ...page,
        refresh: async () => {
          await data.refresh();
          setPage((current) => ({ ...current, ...reloaded }));
        },
      }}
    />
  );
};

const show = (
  data: AiReviewData,
  onInspectVersion?: (version: number) => void,
  readOnly?: boolean,
) =>
  // Beside an application the reference pane's bar holds a toolbar, so its outline starts at h2.
  render(
    <ReferenceWorkspace>
      <ReferencePane label="Reference" toolbar={<span>Reference</span>}>
        <Harness data={data} onInspectVersion={onInspectVersion} readOnly={readOnly} />
      </ReferencePane>
      <WorkPane label="Application work">
        <p>Notes</p>
      </WorkPane>
    </ReferenceWorkspace>,
    { wrapper: GrantmakingMessagesProvider },
  );

const section = () => within(screen.getByRole("region", { name: "AI review details" }));

describe("AI review section", () => {
  it("offers the first run and says what it sends before anything is sent", () => {
    show(aiReviewDataFixture());

    expect(screen.getByText("No AI review yet.")).toBeVisible();
    expect(
      screen.getByText(
        "Sends this application's entered fields and the round's criteria to OpenAI (gpt-5.1). Attached PDFs and their filenames stay in Merit. Takes up to about two minutes.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Run AI review" })).toBeEnabled();
  });

  it("requests demo consent before starting a review and continues the approved request", async () => {
    const review = aiReviewFixture();
    const run = vi.fn<AiReviewData["run"]>(async (runId) => ({
      status: "ok",
      run: { runId, state: "saved", review },
    }));
    const requestConsent = vi.fn<(start: () => Promise<void>) => void>();
    const user = userEvent.setup();
    const data = aiReviewDataFixture({ availability: "consent_required", requestConsent, run });
    render(
      <ReloadingHarness data={data} reloaded={{ reviews: [review], availability: "available" }} />,
      {
        wrapper: GrantmakingMessagesProvider,
      },
    );
    await user.click(screen.getByRole("button", { name: "Run AI review" }));
    expect(requestConsent).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
    await act(async () => {
      await requestConsent.mock.calls[0]?.[0]();
    });
    expect(await screen.findByText("AI review saved")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: /Merit AI/ }));
    expect(section().getByText("€24,000 proposed")).toBeVisible();
  });

  it.each([
    [
      "consent_required",
      "An organization owner or administrator must turn on Merit AI for this workspace before Merit can send application material to the AI provider.",
    ],
    ["provider_unconfigured", "Merit AI isn't set up on this server."],
    ["withdrawn", "Withdrawn applications can't be reviewed."],
  ] as const)("explains %s in visible text instead of offering a run", (availability, message) => {
    show(aiReviewDataFixture({ availability, reviews: [aiReviewFixture()] }));

    expect(screen.getByText(message)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();
    // Saved reviews stay readable whatever the availability.
    expect(screen.getByRole("button", { name: /Merit AI/ })).toBeVisible();
  });

  it("shows the latest review as a Merit AI choice with its position and basis", () => {
    show(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    const entry = screen.getByRole("button", { name: /Merit AI/ });
    expect(entry).toHaveTextContent("Fund");
    expect(entry).toHaveTextContent("Proposed amount: €24,000");
    expect(entry).toHaveTextContent("Reviewed v1");
    expect(screen.queryByText("No AI review yet.")).not.toBeInTheDocument();
  });

  it("shows no amount for a deferral in the overview or among earlier runs", async () => {
    const deferred = { position: "Defer", amount: { minorUnits: "0", currency: "EUR" } } as const;
    const user = userEvent.setup();
    show(
      aiReviewDataFixture({
        reviews: [
          aiReviewFixture(deferred),
          earlierAiReviewFixture({ ...deferred, id: "earlier-deferred" }),
        ],
      }),
    );

    const entry = screen.getByRole("button", { name: /Merit AI/ });
    expect(entry).toHaveTextContent("Defer");
    expect(entry).not.toHaveTextContent("€");
    await user.click(entry);
    await user.click(section().getByRole("button", { name: /^Earlier AI reviews/ }));
    const timeline = section().getByRole("list", { name: "Earlier AI reviews" });
    expect(within(timeline).getByText("Defer")).toBeVisible();
    expect(timeline).not.toHaveTextContent("€");
  });

  it("qualifies an outdated review and offers Run again", () => {
    show(aiReviewDataFixture({ reviews: [outdatedAiReviewFixture()] }));

    expect(screen.getByRole("button", { name: /Merit AI/ })).toHaveTextContent(
      "Based on an earlier submission",
    );
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
  });

  it("still offers Run again when the latest review is current", () => {
    show(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
  });

  it.each(["available", "consent_required"] as const)(
    "offers no run on a page that accepts no work, however available (%s), and keeps the saved review",
    (availability) => {
      show(aiReviewDataFixture({ availability, reviews: [aiReviewFixture()] }), undefined, true);

      expect(screen.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/Sends this application's/)).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Merit AI/ })).toBeVisible();
    },
  );

  it("keeps the run pending, announces it and prevents a second run", async () => {
    const user = userEvent.setup();
    const run = vi.fn<AiReviewData["run"]>().mockReturnValue(new Promise(() => {}));
    show(aiReviewDataFixture({ run }));

    await user.click(screen.getByRole("button", { name: "Run AI review" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Running the AI review. This takes up to about two minutes.",
    );
    expect(screen.getByRole("button", { name: "Running AI review…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(run).toHaveBeenCalledOnce();
  });

  it.each(["Cancel review", "Elsewhere"])(
    "returns focus only if the manager kept it on Cancel review (focused: %s)",
    async (focused) => {
      const user = userEvent.setup();
      const runId = crypto.randomUUID();
      let finish!: () => void;

      const cancelRun: AiReviewData["cancel"] = (id) =>
        new Promise((resolve) => {
          finish = () => resolve({ status: "ok", run: { runId: id, state: "cancelled" } });
        });

      show(
        aiReviewDataFixture({
          activeRuns: [{ runId, state: "queued" }],
          cancel: cancelRun,
        }),
      );
      expect(screen.getByRole("status")).toHaveTextContent("The AI review is queued.");
      const cancel = screen.getByRole("button", { name: "Cancel review" });
      cancel.focus();
      await user.keyboard("{Enter}");
      expect(cancel).toHaveFocus();
      const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
      if (focused === "Elsewhere") {
        await user.click(elsewhere);
      }
      await act(async () => finish());
      expect(await screen.findByText("AI review cancelled.")).toBeVisible();
      const run = screen.getByRole("button", { name: "Run AI review" });
      expect(run).toBeEnabled();
      expect(focused === "Elsewhere" ? elsewhere : run).toHaveFocus();
    },
  );

  it("shows when another AI review can run in the viewer's time zone", async () => {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    using zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    zone.mockReturnValue({ ...resolved, timeZone: "America/New_York" });
    const run = vi.fn<AiReviewData["run"]>().mockImplementation(async (runId) => ({
      status: "ok",
      run: { runId, state: "failed", retryAt: "2027-01-19T02:30:00Z" },
    }));
    show(aiReviewDataFixture({ run }));

    await userEvent.setup().click(screen.getByRole("button", { name: "Run AI review" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Merit AI has reached its shared limit. Live reviews can resume from 18 Jan 2027, 21:30 onward.",
    );
  });

  it("explains a run refused for being too large", async () => {
    const run = vi
      .fn<AiReviewData["run"]>()
      .mockResolvedValue({ status: "not_available", availability: "too_large" });
    show(aiReviewDataFixture({ run }));

    await userEvent.setup().click(screen.getByRole("button", { name: /^Run/ }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "This application is too long to review in one pass. Nothing was sent.",
    );
  });

  it.each([
    [[aiReviewFixture()], " The prepared review above is unchanged."],
    [[], ""],
  ])(
    "shows when a refused review can run, and the prepared review only if one exists",
    async (reviews, prepared) => {
      const resolved = new Intl.DateTimeFormat().resolvedOptions();
      using zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
      zone.mockReturnValue({ ...resolved, timeZone: "America/New_York" });
      const run = vi.fn<AiReviewData["run"]>().mockResolvedValue({
        status: "not_available",
        availability: "rate_limited",
        retryAt: "2027-01-19T02:30:00Z",
      });
      show(aiReviewDataFixture({ run, reviews }));

      await userEvent.setup().click(screen.getByRole("button", { name: /^Run/ }));

      expect(await screen.findByRole("status")).toHaveTextContent(
        `Merit AI has reached its shared limit. Live reviews can resume from 18 Jan 2027, 21:30 onward.${prepared}`,
      );
    },
  );

  describe.each([
    { status: "not_available", availability: "rate_limited", retryAt: "2027-01-19T02:30:00Z" },
    { status: "not_available", availability: "too_large" },
  ] as const)("recovery from a run-time $availability refusal", (refusal) => {
    it.each(["Refresh", "Elsewhere"])(
      "refreshes the page and offers a new Run when available (focused: %s)",
      async (focused) => {
        const user = userEvent.setup();
        const run = vi.fn<AiReviewData["run"]>().mockResolvedValue(refusal);
        let finish!: () => void;
        const refresh = vi.fn<AiReviewData["refresh"]>(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
        render(<ReloadingHarness data={aiReviewDataFixture({ run, refresh })} reloaded={{}} />, {
          wrapper: GrantmakingMessagesProvider,
        });

        await user.click(screen.getByRole("button", { name: "Run AI review" }));

        const explanation = await screen.findByRole("status");
        expect(explanation).toHaveFocus();
        expect(screen.queryByRole("button", { name: "Run AI review" })).not.toBeInTheDocument();
        expect(refresh).not.toHaveBeenCalled();

        await user.tab();
        const recovery = screen.getByRole("button", { name: "Refresh" });
        expect(recovery).toHaveFocus();
        await user.keyboard("{Enter}");
        expect(recovery).toHaveFocus();
        expect(recovery).toHaveAttribute("aria-disabled", "true");
        await user.keyboard("{Enter}");
        expect(refresh).toHaveBeenCalledOnce();
        expect(run).toHaveBeenCalledOnce();

        const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
        if (focused === "Elsewhere") {
          await user.click(elsewhere);
        }
        await act(async () => finish());

        expect(recovery).not.toBeInTheDocument();
        const rerun = screen.getByRole("button", { name: "Run AI review" });
        expect(rerun).toBeEnabled();
        expect(focused === "Refresh" ? rerun : elsewhere).toHaveFocus();

        await user.click(rerun);
        expect(run).toHaveBeenCalledTimes(2);
        expect(await screen.findByRole("button", { name: "Refresh" })).toBeVisible();
      },
    );
  });

  it("shows why Run is unavailable when the refreshed page refuses it", async () => {
    const data = aiReviewDataFixture({
      run: vi.fn<AiReviewData["run"]>().mockResolvedValue({
        status: "not_available",
        availability: "too_large",
      }),
    });
    render(<ReloadingHarness data={data} reloaded={{ availability: "round_ended" }} />, {
      wrapper: GrantmakingMessagesProvider,
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Run AI review" }));
    await user.click(await screen.findByRole("button", { name: "Refresh" }));

    expect(await screen.findByText("This funding round has ended.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^(Run|Refresh)/ })).not.toBeInTheDocument();
  });

  it("states that nothing was saved after a failure and tries again", async () => {
    const user = userEvent.setup();
    const run = vi
      .fn<AiReviewData["run"]>()
      .mockImplementationOnce(async (runId) => ({ status: "ok", run: { runId, state: "failed" } }))
      .mockReturnValue(new Promise(() => {}));
    show(aiReviewDataFixture({ run }));

    await user.click(screen.getByRole("button", { name: "Run AI review" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The AI review couldn't be completed. Nothing was saved.",
    );
    expect(screen.queryByRole("button", { name: "Run AI review" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Running AI review…" })).toHaveFocus();
    expect(run).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  describe("a run refused at save time", () => {
    const refusing = () => {
      let refuse!: () => void;
      const run = vi.fn<AiReviewData["run"]>().mockImplementation(
        () =>
          new Promise((resolve) => {
            refuse = () => resolve({ status: "not_available", availability: "withdrawn" });
          }),
      );
      render(
        <ReloadingHarness
          data={aiReviewDataFixture({ run })}
          reloaded={{ availability: "withdrawn" }}
        />,
        { wrapper: GrantmakingMessagesProvider },
      );
      return { refuse: () => act(async () => refuse()) };
    };

    it("explains itself with the matching availability message and takes the focus the button held", async () => {
      const user = userEvent.setup();
      const { refuse } = refusing();

      await user.click(screen.getByRole("button", { name: "Run AI review" }));
      await refuse();

      const explanation = await screen.findByRole("status");
      expect(explanation).toHaveTextContent("Withdrawn applications can't be reviewed.");
      // The focused button is gone, so focus moves to the explanation that replaced it.
      expect(explanation).toHaveFocus();
      expect(screen.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();
    });

    it("leaves the focus where the person moved it while the run was under way", async () => {
      const user = userEvent.setup();
      const { refuse } = refusing();

      await user.click(screen.getByRole("button", { name: "Run AI review" }));
      await user.click(screen.getByRole("textbox", { name: "Elsewhere" }));
      await refuse();

      expect(await screen.findByRole("status")).toHaveTextContent(
        "Withdrawn applications can't be reviewed.",
      );
      expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveFocus();
    });
  });

  it("does not claim a lost connection saved nothing", async () => {
    const user = userEvent.setup();
    show(aiReviewDataFixture({ run: vi.fn().mockRejectedValue(new Error("Network")) }));

    await user.click(screen.getByRole("button", { name: "Run AI review" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Merit couldn't confirm the AI review.");
    expect(alert).not.toHaveTextContent("Nothing was saved");
    expect(within(alert).getByRole("button", { name: "Refresh" })).toBeVisible();
  });

  it.each([
    { control: "Refresh", focused: "Refresh" },
    { control: "Retry this submission", focused: "Retry this submission" },
    { control: "Refresh", focused: "Elsewhere" },
  ])(
    "returns focus from the unconfirmed notice when $control removes it (focused: $focused)",
    async ({ control, focused }) => {
      const user = userEvent.setup();
      const pending = new Promise<Awaited<ReturnType<AiReviewData["read"]>>>(() => {});
      const run = vi
        .fn<AiReviewData["run"]>()
        .mockResolvedValueOnce({ status: "unavailable" })
        .mockReturnValue(pending);
      show(aiReviewDataFixture({ run, read: () => pending }));

      await user.click(screen.getByRole("button", { name: "Run AI review" }));

      const notice = within(await screen.findByRole("alert"));
      const action = notice.getByRole("button", { name: control });
      const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
      const onElsewhereBlur = vi.fn();
      if (focused === "Elsewhere") {
        await user.click(elsewhere);
        elsewhere.addEventListener("blur", onElsewhereBlur);
        // A virtual click can invoke the action while focus stays elsewhere.
        act(() => action.click());
      } else {
        action.focus();
        await user.keyboard("{Enter}");
      }

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      const runControl = screen.getByRole("button", { name: "Running AI review…" });
      expect(focused === "Elsewhere" ? elsewhere : runControl).toHaveFocus();
      expect(onElsewhereBlur).not.toHaveBeenCalled();
    },
  );

  it("confirms a saved review and recovers when only the refresh failed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      // The server keeps what the run saved; the page shows it only once a refresh succeeds.
      const server = { saved: [] as AiReviewEntry[], offline: true };
      const data = aiReviewDataFixture({
        run: async (runId) => {
          const review = aiReviewFixture();
          server.saved.push(review);
          return { status: "ok", run: { runId, state: "saved", review } };
        },
        refresh: async () => {
          if (server.offline) {
            throw new Error("Offline");
          }
        },
      });
      render(<ReloadingHarness data={data} reloaded={{ reviews: server.saved }} />, {
        wrapper: GrantmakingMessagesProvider,
      });

      await user.click(screen.getByRole("button", { name: "Run AI review" }));

      const recovery = await waitForWithTimers(() =>
        screen.getByRole("alertdialog", {
          name: "Saved, but the latest AI reviews could not be loaded.",
        }),
      );
      expect(screen.queryByRole("button", { name: /Merit AI/ })).not.toBeInTheDocument();
      server.offline = false;
      await user.click(within(recovery).getByRole("button", { name: "Refresh" }));

      // The saved review is now readable, and the run saved exactly one record.
      await user.click(await screen.findByRole("button", { name: /Merit AI/ }));
      expect(section().getByText("€24,000 proposed")).toBeVisible();
      expect(screen.queryByRole("alertdialog", { name: /Saved, but/ })).toBeNull();
      expect(server.saved).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: /Merit AI/ })).toHaveLength(1);
      expect(section().queryByRole("button", { name: /Earlier AI reviews/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AI review in full", () => {
  const open = async (data: AiReviewData, onInspectVersion?: (version: number) => void) => {
    const user = userEvent.setup();
    show(data, onInspectVersion);
    await user.click(screen.getByRole("button", { name: /Merit AI/ }));
    return user;
  };

  it("shows who ran it, with what, the funding position and the note that it is not an assessment", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    const full = section();
    expect(full.getByRole("heading", { name: "AI review" })).toHaveFocus();
    expect(full.getByText("Merit AI")).toBeVisible();
    // The header carries the run date and model beside the author, as the overview entry does.
    expect(full.getByText(/^.+ · gpt-5\.1$/)).toBeVisible();
    expect(full.getByText("gpt-5.1")).toBeVisible();
    expect(full.getByText("OpenAI")).toBeVisible();
    expect(full.getByText("Dana Reed")).toBeVisible();
    // The outcome reads as a recorded assessment's does.
    expect(full.getByText("Recommends funding")).toBeVisible();
    expect(full.getByText("€24,000 proposed")).toBeVisible();
    expect(
      full.getByText(
        "AI review. Merit AI interpreted the entered application fields. The review excludes attached PDFs and their filenames. Reviewer assessments appear separately.",
      ),
    ).toBeVisible();
    expect(full.getByRole("heading", { name: "Reasoning" })).toBeVisible();
  });

  it("states no funding for a deferral", async () => {
    await open(
      aiReviewDataFixture({
        reviews: [
          aiReviewFixture({ position: "Defer", amount: { minorUnits: "0", currency: "EUR" } }),
        ],
      }),
    );

    expect(section().getByText("No funding proposed")).toBeVisible();
    expect(section().queryByText(/€/)).not.toBeInTheDocument();
  });

  it("lists each criterion with quoted citations labelled by their field or question, omitting empty lists", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    const connection = within(section().getByRole("region", { name: "Community connection" }));
    expect(connection.getByRole("heading", { name: "Claims" })).toBeVisible();
    expect(connection.getByText("\u201cweekly shared meal over 24 weeks\u201d")).toBeVisible();
    expect(connection.getByText("Quoted from the answer to Project overview")).toBeVisible();
    expect(connection.getByText("Quoted from Application title")).toBeVisible();
    expect(connection.getByRole("heading", { name: "Gaps" })).toBeVisible();
    expect(connection.getByRole("heading", { name: "Strengths" })).toBeVisible();
    expect(connection.queryByRole("heading", { name: "Weaknesses" })).not.toBeInTheDocument();
    expect(connection.queryByRole("heading", { name: "Concerns" })).not.toBeInTheDocument();

    const demand = within(section().getByRole("region", { name: "Evidence of demand" }));
    expect(demand.getByRole("heading", { name: "Weaknesses" })).toBeVisible();
    expect(demand.getByRole("heading", { name: "Concerns" })).toBeVisible();
    expect(demand.getByText("Quoted from the answer to Community need")).toBeVisible();
  });

  it("sets reasoning, criteria, questions and run details one level below the AI review title, wide apart", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    expect(section().getByRole("heading", { level: 2, name: "AI review" })).toBeVisible();
    const sections = section()
      .getByRole("heading", { name: "Reasoning" })
      .closest("[data-sections]");
    expect(sections).toHaveAttribute("data-boundary", "wide");
    const titles = [...sections!.children]
      .filter((child) => child.matches("[data-section]"))
      .map((child) => child.querySelector("h3")?.textContent);

    expect(titles).toEqual([
      "Reasoning",
      "Community connection",
      "Evidence of demand",
      "Questions for the applicant",
      "Run details",
    ]);
    expect(section().getByRole("region", { name: "Run details" })).toBeVisible();
    // The frame's boundary replaces each criterion's own leading divider.
    expect(sections!.querySelector("hr, [role=separator]")).toBeNull();
    expect(
      within(section().getByRole("region", { name: "Community connection" })).getByRole("heading", {
        level: 4,
        name: "Claims",
      }),
    ).toBeVisible();
    expect(section().getByRole("heading", { level: 3, name: "Merit AI" })).toBeVisible();
  });

  it("puts the earlier runs in the footer of the sections, outside any section", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture(), earlierAiReviewFixture()] }));

    const earlier = section().getByRole("button", { name: /^Earlier AI reviews/ });
    const footer = earlier.closest("[data-sections-footer]");

    expect(footer).toHaveAttribute("data-sections-footer");
    expect(footer!.parentElement).toHaveAttribute("data-boundary", "wide");
    expect(earlier.closest("[data-section]")).toBeNull();
  });

  it("reads like a recorded assessment: outcome, basis, note, reasoning, criteria, questions, then run details", async () => {
    await open(aiReviewDataFixture({ reviews: [outdatedAiReviewFixture()] }));

    const full = section();
    const order = [
      full.getByText("€24,000 proposed"),
      full.getByText("Based on an earlier submission"),
      full.getByText(/^AI review\. Merit AI interpreted/),
      full.getByRole("heading", { name: "Reasoning" }),
      full.getByRole("region", { name: "Community connection" }),
      full.getByRole("heading", { name: "Questions for the applicant" }),
      full.getByRole("heading", { name: "Run details" }),
    ];
    order.slice(1).forEach((element, index) => {
      expect(
        order[index]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });
  });

  it("lists the run details with the recorded-assessment date format and provenance wording", async () => {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    using zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    zone.mockReturnValue({ ...resolved, timeZone: "America/New_York" });
    const review = aiReviewFixture();
    await open(aiReviewDataFixture({ reviews: [review] }));

    const details = within(section().getByRole("region", { name: "Run details" }));
    expect(details.getByText("18 Jan 2027, 04:30")).toHaveAttribute("datetime", review.recordedAt);
    expect(details.getByText("Interface")).toBeVisible();
    expect(details.getByText("via Merit web")).toBeVisible();
    expect(details.getAllByText("Version 1")).toHaveLength(2);
  });

  it("names a quoted question the saved review could not resolve as an application question", async () => {
    const review = aiReviewFixture();
    review.criteria[1]!.claims[0]!.citations[0]!.label = null;
    await open(aiReviewDataFixture({ reviews: [review] }));

    expect(
      within(section().getByRole("region", { name: "Evidence of demand" })).getByText(
        "Quoted from the answer to Application question",
      ),
    ).toBeVisible();
  });

  it("numbers the questions for the applicant", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    const list = section().getByRole("list", { name: "Questions for the applicant" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(aiReviewFixture().questions);
    expect(list.tagName).toBe("OL");
  });

  it("notes when the review has no questions", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture({ questions: [] })] }));

    expect(section().getByText("No questions for the applicant.")).toBeVisible();
  });

  it("names a whole-application section as stored", async () => {
    await open(
      aiReviewDataFixture({
        reviews: [
          aiReviewFixture({
            criteria: [
              {
                criterionId: null,
                title: "Whole application",
                claims: [],
                gaps: ["No budget was provided."],
                strengths: [],
                weaknesses: [],
                concerns: [],
              },
            ],
          }),
        ],
      }),
    );

    expect(
      within(section().getByRole("region", { name: "Whole application" })).getByText(
        "No budget was provided.",
      ),
    ).toBeVisible();
  });

  it("offers Compare changes for an outdated review and goes back to the section's trigger", async () => {
    const onInspectVersion = vi.fn();
    const user = await open(
      aiReviewDataFixture({ reviews: [outdatedAiReviewFixture()] }),
      onInspectVersion,
    );

    await user.click(section().getByRole("button", { name: "Compare changes" }));
    expect(onInspectVersion).toHaveBeenCalledWith(1);

    await user.click(section().getByRole("button", { name: "Back to assessments" }));
    expect(screen.queryByRole("region", { name: "AI review details" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Merit AI/ })).toHaveFocus();
  });

  it("returns focus to the latest overview review after a newer run saves while reading", async () => {
    const user = userEvent.setup();
    const reading = earlierAiReviewFixture();
    const newer = aiReviewFixture();
    let save!: () => void;

    const run: AiReviewData["run"] = (runId) =>
      new Promise((resolve) => {
        save = () => resolve({ status: "ok", run: { runId, state: "saved", review: newer } });
      });

    render(
      <ReloadingHarness
        data={aiReviewDataFixture({ reviews: [reading], run })}
        reloaded={{ reviews: [newer, reading] }}
      />,
      { wrapper: GrantmakingMessagesProvider },
    );

    await user.click(screen.getByRole("button", { name: "Run again" }));
    await user.click(screen.getByRole("button", { name: /Merit AI/ }));
    await act(async () => save());

    await user.click(section().getByRole("button", { name: "Back to assessments" }));

    expect(screen.queryByRole("region", { name: "AI review details" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Merit AI.*€24,000/ })).toHaveFocus();
  });

  it("keeps earlier runs behind a disclosure and opens one in full", async () => {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    using zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    zone.mockReturnValue({ ...resolved, timeZone: "America/New_York" });
    const latest = aiReviewFixture({ recordedAt: "2027-01-19T00:30:00Z" });
    const earlier = earlierAiReviewFixture({ recordedAt: "2027-01-13T00:05:00Z" });
    const user = await open(aiReviewDataFixture({ reviews: [latest, earlier] }));

    const overview = screen.getByRole("button", { name: /Merit AI/ });
    expect(within(overview).getByText("18 Jan 2027, 19:30 · gpt-5.1")).toBeVisible();
    expect(section().getByText("18 Jan 2027, 19:30 · gpt-5.1")).toBeVisible();
    expect(section().getByText("18 Jan 2027, 19:30")).toHaveAttribute(
      "datetime",
      latest.recordedAt,
    );

    const disclosure = section().getByRole("button", { name: /^Earlier AI reviews/ });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await user.click(disclosure);
    const timeline = section().getByRole("list", { name: "Earlier AI reviews" });
    expect(within(timeline).getByText("12 Jan 2027, 19:05 · gpt-5.1")).toBeVisible();
    expect(within(timeline).getByText("Fund with a condition")).toBeVisible();
    expect(within(timeline).getByText("Based on an earlier submission")).toBeVisible();
    expect(within(timeline).getByText(/Run by Dana Reed/)).toBeVisible();

    await user.click(within(timeline).getByRole("button", { name: "Open" }));
    expect(section().getByText("12 Jan 2027, 19:05 · gpt-5.1")).toBeVisible();
    expect(section().getByText("12 Jan 2027, 19:05")).toHaveAttribute(
      "datetime",
      earlier.recordedAt,
    );
    expect(section().getByText("€18,000 proposed")).toBeVisible();
    expect(section().queryByRole("button", { name: /Earlier AI reviews/ })).not.toBeInTheDocument();

    await user.click(section().getByRole("button", { name: "Back to AI review" }));
    expect(section().getByText("€24,000 proposed")).toBeVisible();
    expect(section().getByRole("button", { name: /^Earlier AI reviews/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(section().getByRole("button", { name: "Open" })).toHaveFocus();
  });

  it("shows no earlier-runs disclosure for a single review", async () => {
    await open(aiReviewDataFixture({ reviews: [aiReviewFixture()] }));

    expect(section().queryByRole("button", { name: /Earlier AI reviews/ })).not.toBeInTheDocument();
  });
});
