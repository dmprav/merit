import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { ApplicationData } from "@merit/grantmaking-web/contracts/pages";
import { GrantmakingDrafts } from "@merit/grantmaking-web/drafts";
import { applicationView, roundView } from "@merit/grantmaking/api";
import { makeReviewedApplication, makeRound } from "@merit/grantmaking/testing/fixtures";
import { fromMinorUnits } from "@merit/money";
import { createQueryClient } from "@merit/query";

import { WebMessagesProvider } from "../../app/messages";
import { ApplicationWork } from "./application-work";

const round = roundView(makeRound());

const dataFor = (id: string): ApplicationData => ({
  round,
  application: applicationView({ ...makeReviewedApplication(), id, title: `Project ${id}` }),
  key: id,
  recommendation: { revision: 0, save: vi.fn(), refresh: vi.fn() },
  decision: { revision: 0, versions: [], save: vi.fn(), refresh: vi.fn() },
  intake: null,
  reviews: null,
  aiReview: null,
});

const renderApplication = (data: ApplicationData) => {
  const router = createRouter({ history: createMemoryHistory(), routeTree: createRootRoute() });
  const client = createQueryClient();

  const wrapper = ({ children }: { children: ReactNode }) => (
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <WebMessagesProvider>
          <GrantmakingDrafts>{children}</GrantmakingDrafts>
        </WebMessagesProvider>
      </QueryClientProvider>
    </RouterContextProvider>
  );

  return render(view(data), { wrapper });
};

const view = (data: ApplicationData) => (
  <ApplicationWork
    data={data}
    roundLocation={{
      to: "/app/$workspaceSlug/rounds/$roundRef",
      params: { workspaceSlug: "alder", roundRef: "round-k7m2p9x4n6rt" },
    }}
    onTabChange={vi.fn()}
  />
);

it("shows application evidence without initializing unavailable intake or review editors", () => {
  renderApplication(dataFor("first"));

  expect(screen.getByRole("heading", { name: "Project first" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Applicant submission" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Edit application details" }),
  ).not.toBeInTheDocument();
});

it("resets active editing when the record changes while retaining each record's recommendation draft", async () => {
  const user = userEvent.setup();
  const first = dataFor("first");
  const second = dataFor("second");
  const { rerender } = renderApplication(first);
  await user.click(
    screen.getByRole("button", { name: `Edit recommendation for ${first.application.title}` }),
  );
  await user.clear(screen.getByLabelText(/Reasoning/));
  await user.type(screen.getByLabelText(/Reasoning/), "Writing for the first application");

  rerender(view(second));

  expect(screen.queryByRole("form")).not.toBeInTheDocument();

  await user.click(
    screen.getByRole("button", { name: `Edit recommendation for ${second.application.title}` }),
  );

  expect(screen.getByLabelText(/Reasoning/)).toHaveValue(
    second.application.managerRecommendation!.reasoning,
  );

  await user.clear(screen.getByLabelText(/Reasoning/));
  await user.type(screen.getByLabelText(/Reasoning/), "Writing for the second application");

  rerender(view(first));

  expect(screen.queryByRole("form")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /Resume editing recommendation/ }));

  expect(screen.getByLabelText(/Reasoning/)).toHaveValue("Writing for the first application");
  expect(first.recommendation.save).not.toHaveBeenCalled();
  expect(second.recommendation.save).not.toHaveBeenCalled();
});

it("closes active recommendation editing when intake access changes and retains its recoverable draft", async () => {
  const user = userEvent.setup();
  const data = dataFor("first");
  const editable: ApplicationData = {
    ...data,
    intake: {
      draftKey: data.key,
      workspaceSlug: "alder",
      publicId: "m7n2p9x4k6rt",
      state: { revision: 0, workingRevision: null, history: [] },
      save: vi.fn(),
      refresh: vi.fn(),
      refreshCurrent: vi.fn(),
    },
  };
  const { rerender } = renderApplication(editable);
  await user.click(
    screen.getByRole("button", { name: `Edit recommendation for ${data.application.title}` }),
  );
  await user.clear(screen.getByLabelText(/Reasoning/));
  await user.type(screen.getByLabelText(/Reasoning/), "Unfinished recommendation");
  rerender(view(data));

  expect(screen.queryByRole("form")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /Resume editing recommendation/ }));

  expect(screen.getByLabelText(/Reasoning/)).toHaveValue("Unfinished recommendation");
  expect(data.recommendation.save).not.toHaveBeenCalled();
});

it("closes a decision draft when the round ends and keeps the application readable", async () => {
  const user = userEvent.setup();
  const data = dataFor("ended");
  const { rerender } = renderApplication(data);
  await user.click(
    screen.getByRole("button", { name: `Record decision for ${data.application.title}` }),
  );
  expect(screen.getByRole("form")).toBeVisible();
  rerender(view({ ...data, round: { ...data.round, endedAt: "2026-11-30T10:00:00.000Z" } }));
  expect(screen.getByText("Round ended")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Committee decision" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Record decision/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(data.decision.save).not.toHaveBeenCalled();
});

it("sets the recommendation, the decision and its budget impact apart while a decision is edited", async () => {
  const user = userEvent.setup();
  const data = dataFor("first");
  const recommendation = data.application.managerRecommendation;
  expect(recommendation).not.toBeNull();
  renderApplication(data);

  await user.click(
    screen.getByRole("button", { name: `Record decision for ${data.application.title}` }),
  );

  const form = within(screen.getByRole("form", { name: /Record decision for/ }));
  expect(form.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
    "Manager recommendation",
    "Decision",
    "Budget impact",
  ]);
  const section = within(form.getByRole("region", { name: "Manager recommendation" }));
  expect(section.getByText(recommendation!.reasoning)).toBeVisible();
  expect(section.getByText(/proposed$/)).toBeVisible();
});

it.each([
  ["recommendation", /Edit recommendation for/, "Reasoning"],
  ["decision", /Record decision for/, "Reason"],
] as const)(
  "recovers the local %s after its save discovers the round ended",
  async (kind, editLabel, field) => {
    const user = userEvent.setup();
    const data = dataFor("ended-" + kind);
    const { rerender } = renderApplication(data);
    vi.mocked(data[kind].save).mockResolvedValue({ status: "invalid", error: "round_ended" });
    vi.mocked(data[kind].refresh).mockImplementation(async () => {
      rerender(view({ ...data, round: { ...data.round, endedAt: "2026-11-30T10:00:00.000Z" } }));
    });

    await user.click(screen.getByRole("button", { name: editLabel }));
    if (kind === "decision") {
      await user.click(screen.getByRole("button", { name: /Outcome/ }));
      await user.click(screen.getByRole("option", { name: "Decline" }));
      await user.type(screen.getByRole("textbox", { name: /Decided by/ }), "Funding committee");
      await user.type(screen.getByRole("textbox", { name: /Decision date/ }), "2026-01-18");
    }
    const writing = screen.getByRole("textbox", { name: field });
    await user.clear(writing);
    await user.type(writing, "Local writing before closure");
    await user.click(screen.getByRole("button", { name: "Save " + kind }));
    expect(await screen.findByText("Round ended")).toBeVisible();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: new RegExp("Recover " + kind + " draft") }),
    );
    expect(screen.queryByRole("button", { name: "Save " + kind })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy draft" }));
    expect(await navigator.clipboard.readText()).toContain(
      field + "\nLocal writing before closure",
    );
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(screen.queryByRole("button", { name: /Recover .* draft/ })).not.toBeInTheDocument();
    const heading = kind === "decision" ? "Committee decision" : "Manager recommendation";
    await waitFor(() => expect(screen.getByRole("heading", { name: heading })).toHaveFocus());
    expect(data[kind].save).toHaveBeenCalledOnce();
  },
);

it("reveals and focuses the reading heading after discarding an ended-round assessment", async () => {
  const user = userEvent.setup();
  const data = dataFor("ended-assessment");
  data.reviews = {
    draftKey: "ended-assessment",
    workspaceSlug: "alder",
    save: vi.fn(),
    refresh: vi.fn(),
  };
  const { rerender } = renderApplication(data);
  const assessment = data.application.reviews.assessments[0]!;
  await user.click(screen.getByRole("button", { name: "All assessments" }));
  await waitFor(() => expect(screen.getByRole("group", { name: "Reference" })).toHaveFocus());
  await user.click(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit recorded assessment" }));
  await user.type(
    screen.getByRole("textbox", { name: "Assessment text" }),
    " Some unfinished writing.",
  );

  rerender(view({ ...data, round: { ...data.round, endedAt: "2026-11-30T10:00:00.000Z" } }));
  expect(screen.getByRole("region", { name: "Applicant submission" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
  await waitFor(() => {
    const heading = screen.getByRole("heading", { name: /^Reviewer assessments/ });
    expect(heading).toBeVisible();
    expect(heading).toHaveFocus();
  });
});

it("keeps assignment history accessible after ending the round and hides every reviewer command", async () => {
  const data = dataFor("history");
  const user = userEvent.setup();
  const manage = vi.fn();
  const invite = vi.fn();
  const endedAt = "2026-11-30T10:00:00.000Z";
  renderApplication({
    ...data,
    round: { ...data.round, endedAt },
    reviews: {
      draftKey: "review-history",
      workspaceSlug: "alder",
      save: vi.fn(),
      refresh: vi.fn(),
      participation: {
        manage,
        invite,
        refresh: vi.fn(),
        read: async () => ({
          status: "ok",
          value: [
            {
              id: "70000000-0000-4000-8000-000000000001",
              requestId: "70000000-0000-4000-8000-000000000002",
              endedAt,
              revision: 3,
              status: "cancelled",
              hasSubmitted: false,
              reviewer: "Sam Morgan",
              email: "sam@example.test",
              applicant: "Kitchen",
              applicationTitle: "Project history",
              organization: "Alder",
              workspaceSlug: "alder",
              dueDate: null,
              managerName: "Dana",
              managerEmail: "dana@example.test",
              applicationVersion: 1,
              criteriaVersion: 1,
              basisComparison: {
                applicationVersion: "same",
                criteriaVersion: "same",
                criteriaContent: "same",
              },
              materialChanged: false,
              criteriaChanged: false,
              conflict: "",
              delivery: "sent",
              notification: "failed",
              expiresAt: "2027-01-10T00:00:00.000Z",
              history: [
                {
                  action: "review_assignment.invited",
                  actor: "Dana",
                  at: "2026-11-10T10:00:00.000Z",
                  note: "Original invitation.",
                },
              ],
            },
          ],
        }),
      },
    },
  });
  await user.click(screen.getByRole("button", { name: "Reviewer assignments" }));
  expect(await screen.findByText("Sam Morgan")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /Retry notification|Reinstate|Invite a reviewer/ }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "More actions for Sam Morgan" }));
  await user.click(await screen.findByRole("menuitem", { name: "Assignment history" }));
  expect(await screen.findByText("Original invitation.")).toBeVisible();
  expect(manage).not.toHaveBeenCalled();
  expect(invite).not.toHaveBeenCalled();
});

it("shows the committee decision above the recommendation and opens its own editor", async () => {
  const user = userEvent.setup();
  const data = dataFor("first");
  renderApplication(data);

  const sections = screen
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);
  expect(sections.indexOf("Committee decision")).toBeLessThan(
    sections.indexOf("Manager recommendation"),
  );
  expect(screen.getByText("No decision recorded")).toBeVisible();

  await user.click(
    screen.getByRole("button", { name: `Record decision for ${data.application.title}` }),
  );

  expect(screen.getByRole("form", { name: /Record decision for/ })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Reasoning" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: /Reason/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "Close decision" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Close decision" }));
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(data.decision.save).not.toHaveBeenCalled();
});

it.each([
  ["recommendation", /Edit recommendation for/, "Reasoning", "Close recommendation"],
  ["decision", /Record decision for/, "Reason", "Close decision"],
] as const)(
  "keeps a withdrawn application's local %s accessible for copy and discard",
  async (kind, editLabel, field, closeLabel) => {
    const user = userEvent.setup();
    const data = dataFor("alder");
    const { rerender } = renderApplication(data);
    await user.click(screen.getByRole("button", { name: editLabel }));
    const writing = screen.getByRole("textbox", { name: field });
    await user.clear(writing);
    await user.type(writing, "Unfinished local writing");

    rerender(
      view({
        ...data,
        application: {
          ...data.application,
          withdrawal: {
            withdrawnOn: "2026-01-10",
            reason: "Withdrawn.",
            recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2026-01-11T09:00:00Z" },
          },
        },
      }),
    );
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: closeLabel }));
    await user.click(
      screen.getByRole("button", { name: new RegExp("Recover " + kind + " draft") }),
    );
    await user.click(screen.getByRole("button", { name: "Copy draft" }));
    expect(await navigator.clipboard.readText()).toContain(field + "\nUnfinished local writing");
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(screen.queryByRole("button", { name: /Recover .* draft/ })).not.toBeInTheDocument();
    expect(data[kind].save).not.toHaveBeenCalled();
  },
);

it("keeps a withdrawn application's decision readable without an edit action", () => {
  const data = dataFor("first");
  const withdrawn: ApplicationData = {
    ...data,
    application: {
      ...data.application,
      withdrawal: {
        withdrawnOn: "2026-01-10",
        reason: "Withdrawn.",
        recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2026-01-11T09:00:00Z" },
      },
    },
    decision: {
      ...data.decision,
      revision: 1,
      versions: [
        {
          revision: 1,
          decision: {
            outcome: "Decline",
            amount: fromMinorUnits(0n),
            conditions: "",
            reason: "Not eligible.",
            decidedBy: "Funding committee",
            decisionDate: "2026-01-09",
            recorder: { name: "Dana Reed", provenance: { interface: "web" } },
            recordedAt: "2026-01-09T10:00:00.000Z",
            applicationVersion: 1,
          },
        },
      ],
    },
  };
  renderApplication(withdrawn);

  expect(screen.getByText("Declined")).toBeVisible();
  expect(screen.getByText("Not eligible.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Change decision for/ })).not.toBeInTheDocument();
});
