import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { formatTimestamp } from "@merit/i18n/format";
import { Toasts } from "@merit/ui/toast";

import type { ReviewerSession } from "../../controllers/reviewer/use-reviewer";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewerScreen } from "./reviewer-screen";
import {
  reviewerPage,
  reviewerTransport,
  submittedPage,
  submittedPdfs,
  type SaveScenario,
} from "./reviewer.story-fixtures.tsx";

const invitation = () => {
  const page = reviewerPage();
  page.assignment = { ...page.assignment, status: "invited", dueDate: null };
  page.material = null;
  page.criteria = null;
  page.draft = null;
  page.work = { available: false, reason: "action_unavailable" };
  return page;
};

const renderReviewer = (
  initial = reviewerPage(),
  scenario: SaveScenario = "ordinary",
  session?: ReviewerSession,
) => {
  const data = reviewerTransport(initial, scenario);
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={initial} data={data} session={session} />
      <Toasts />
    </GrantmakingMessagesProvider>,
  );
  return { user: userEvent.setup(), data };
};

const dialog = (name: string) => screen.getByRole("dialog", { name });

it("shows the private draft while a reviewer is writing", async () => {
  const { user } = renderReviewer();

  const notes = within(screen.getByRole("group", { name: "Notes against criteria" }));
  expect(notes.getByText("Notes against criteria").tagName).toBe("LEGEND");
  expect(notes.getAllByRole("textbox").length).toBeGreaterThan(0);

  expect(screen.getByRole("textbox", { name: "Overall reasoning" })).toHaveValue(
    reviewerPage().draft!.content.reasoning,
  );
  expect(screen.getByText("Draft saved, private until you submit")).toBeVisible();
  const assessment = within(screen.getByRole("region", { name: "Your assessment" }));
  const due = assessment.getByText("10 February 2027");
  expect(due.tagName).toBe("TIME");
  expect(due).toHaveAttribute("datetime", "2027-02-10");
  expect(due).toBeVisible();

  await user.click(assessment.getByRole("button", { name: "About this request" }));
  const details = within(screen.getByRole("group", { name: "About this request" }));
  expect(details.getByText("Requested by Dana Reed")).toBeVisible();
  expect(details.queryByText(/10 February 2027/)).not.toBeInTheDocument();
  expect(
    details.getByText(
      "Your draft is private. The manager can read your assessment after you submit it.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "Ask a question by email" })).not.toBeInTheDocument();
});

it("updates only the criterion note being written", async () => {
  const { user } = renderReviewer();
  const notes = within(screen.getByRole("group", { name: "Notes against criteria" }));
  const [first, second] = notes.getAllByRole("textbox");
  const firstBefore = (first as HTMLTextAreaElement).value;
  const secondBefore = (second as HTMLTextAreaElement).value;

  await user.type(first!, "Weekly meals bring neighbours together.");

  expect(first).toHaveValue(`${firstBefore}Weekly meals bring neighbours together.`);
  expect(second).toHaveValue(secondBefore);
});

it("keeps the assigned PDF viewer and assessment mounted across reference choices", async () => {
  const page = reviewerPage();
  page.material!.submission!.pdfs = submittedPdfs;
  const { user } = renderReviewer(page);
  const assessment = screen.getByRole("textbox", { name: "Overall reasoning" });

  const choose = async (name: string) => {
    await user.click(screen.getByRole("button", { name: /Reference material:/ }));
    await user.click(await screen.findByRole("menuitem", { name }));
    await waitFor(() => expect(screen.getByRole("group", { name: "Reference" })).toHaveFocus());
  };

  await choose("Kitchen budget.pdf");
  const frame = screen.getByTitle("Kitchen budget.pdf");
  expect(frame).toBeVisible();
  expect(frame).toHaveAttribute(
    "src",
    `/api/application-pdfs/alder?id=${submittedPdfs[1]!.id}&assignmentId=${page.assignment.id}`,
  );
  await choose("Assessment criteria");
  expect(frame).not.toBeVisible();
  await choose("Kitchen budget.pdf");
  expect(screen.getByTitle("Kitchen budget.pdf")).toBe(frame);
  expect(screen.getByRole("textbox", { name: "Overall reasoning" })).toBe(assessment);
});

it("shows no date or placeholder in the Writing header when no response is due", () => {
  const page = reviewerPage();
  page.assignment = { ...page.assignment, dueDate: null };
  renderReviewer(page);
  const header = screen
    .getByRole("region", { name: "Your assessment" })
    .querySelector("[data-dialog-header]")!;
  expect(header.querySelector("time")).toBeNull();
  expect(within(header as HTMLElement).queryByText(/due|no date|not set/i)).not.toBeInTheDocument();
  expect(
    within(header as HTMLElement).getByRole("button", { name: "About this request" }),
  ).toBeVisible();
});

it("offers acceptance without the application until the reviewer accepts", () => {
  renderReviewer(invitation());

  expect(screen.getByRole("heading", { name: "Review invitation" })).toBeVisible();
  expect(screen.getAllByRole("heading")).toHaveLength(1);
  expect(screen.getByText(invitation().assignment.applicationTitle)).toBeVisible();
  expect(screen.getByText(/has invited you to review this application/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Accept review" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Application material" })).not.toBeInTheDocument();
  expect(screen.getByText("No response date requested")).toBeVisible();
  expect(screen.getByRole("button", { name: "Report a possible conflict" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
});

it("accepts a review and opens the assessment", async () => {
  const { user } = renderReviewer(invitation());

  await user.click(screen.getByRole("button", { name: "Accept review" }));

  expect(await screen.findByRole("textbox", { name: "Overall reasoning" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Accept review" })).not.toBeInTheDocument();
});

it.each([
  { name: "Enter", key: "{Enter}" },
  { name: "Space", key: " " },
])("focuses the assessment after accepting with $name", async ({ key }) => {
  const { user } = renderReviewer(invitation());
  const accept = screen.getByRole("button", { name: "Accept review" });
  await user.tab();
  await user.tab();
  expect(accept).toHaveFocus();

  await user.keyboard(key);

  expect(accept).not.toBeInTheDocument();
  const heading = await screen.findByRole("heading", { name: "Your assessment" });
  await waitFor(() => expect(heading).toHaveFocus());
});

it("keeps focus on a control chosen while accepting a review", async () => {
  const { user, data } = renderReviewer(invitation());
  const accepted = reviewerPage();
  let finishAccept!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishAccept = resolve;
  });
  vi.spyOn(data, "respond").mockImplementationOnce(async () => {
    await pending;
    return { status: "ok", value: accepted.assignment };
  });
  vi.spyOn(data, "read").mockResolvedValueOnce({ status: "ok", value: accepted });
  render(<button type="button">My work</button>);
  const myWork = screen.getByRole("button", { name: "My work" });
  screen.getByRole("button", { name: "Accept review" }).focus();

  await user.keyboard("{Enter}");
  expect(await screen.findByRole("status")).toHaveTextContent("Saving changes…");
  await user.tab();
  expect(myWork).toHaveFocus();

  finishAccept();
  expect(await screen.findByRole("heading", { name: "Your assessment" })).toBeVisible();
  await new Promise(requestAnimationFrame);
  expect(myWork).toHaveFocus();
});

it.each([{ status: "unavailable" }, { status: "invalid", error: "action_unavailable" }] as const)(
  "keeps focus on Accept review when the response is $status",
  async (response) => {
    const { user, data } = renderReviewer(invitation());
    vi.spyOn(data, "respond").mockResolvedValueOnce(response);
    const accept = screen.getByRole("button", { name: "Accept review" });
    accept.focus();

    await user.keyboard("{Enter}");

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Review invitation" })).toBeVisible();
    expect(accept).toHaveFocus();
  },
);

it("keeps the invitation response visibly pending until it is confirmed", async () => {
  const { user, data } = renderReviewer(invitation(), "ordinary", { busy: true });
  const accept = screen.getByRole("button", { name: "Accept review" });

  expect(screen.getByRole("status")).toHaveTextContent("Saving changes…");
  expect(accept).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("button", { name: "Decline review" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Report a possible conflict" })).toBeDisabled();
  accept.focus();
  await user.keyboard("{Enter}");
  expect(accept).toHaveFocus();
  expect(data.respond).not.toHaveBeenCalled();
});

it("focuses the first incomplete field when submission is rejected", async () => {
  const { user } = renderReviewer();
  const reasoning = screen.getByRole("textbox", { name: "Overall reasoning" });

  await user.clear(reasoning);
  await user.click(screen.getByRole("button", { name: "Submit assessment" }));

  expect(screen.queryByText("Complete the highlighted fields to submit.")).not.toBeInTheDocument();
  await waitFor(() => expect(reasoning).toHaveFocus());
  expect(reasoning).toHaveAccessibleDescription("Give the reasoning for your position.");
});

it("keeps submission unavailable while a draft save is pending", async () => {
  const { user } = renderReviewer(reviewerPage(), "saving");

  await user.type(screen.getByRole("textbox", { name: "Overall reasoning" }), " More evidence.");

  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Submit assessment" })).toBeDisabled(),
  );
  expect(screen.getByText("Saving draft…")).toBeVisible();
});

it("retries a failed save without losing the unsaved sentence", async () => {
  const { user } = renderReviewer(reviewerPage(), "unavailable");
  const reasoning = screen.getByRole("textbox", { name: "Overall reasoning" });

  await user.type(reasoning, " Keep this unsaved sentence.");

  expect(await screen.findByRole("alert")).toHaveTextContent("Your text is still here");
  await user.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByText("Draft saved, private until you submit")).toBeVisible();
  expect(reasoning).toHaveValue(
    `${reviewerPage().draft!.content.reasoning} Keep this unsaved sentence.`,
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("reloads a clean assignment after a failed read", async () => {
  const { user } = renderReviewer(reviewerPage(), "ordinary", { error: "unavailable" });

  await user.click(screen.getByRole("button", { name: "Refresh" }));

  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(screen.getByText("Draft saved, private until you submit")).toBeVisible();
});

it("pauses autosave and keeps the local text editable until the reviewer chooses a draft", async () => {
  const page = reviewerPage();
  page.draft!.content.amount = "123.456";
  const { user } = renderReviewer(page, "conflict");

  await user.click(screen.getByRole("textbox", { name: "Proposed amount" }));
  await user.keyboard("{End}{Backspace}");
  await user.type(
    screen.getByRole("textbox", { name: "Overall reasoning" }),
    " Keep my local interpretation.",
  );

  expect(await screen.findByText("Autosave paused")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Proposed amount" })).toHaveValue("123.45");
  expect(screen.getByRole("textbox", { name: "Overall reasoning" })).toHaveValue(
    `${reviewerPage().draft!.content.reasoning} Keep my local interpretation.`,
  );
  expect(screen.getByRole("button", { name: "Submit assessment" })).toBeDisabled();

  expect(screen.getByRole("button", { name: "Save my draft" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Use saved draft" })).toBeEnabled();
});

it.each([
  ["Use saved draft", "The saved reasoning."],
  ["Save my draft", "My local reasoning."],
])("resolves a draft conflict with %s and enables submission", async (choice, expected) => {
  const saved = reviewerPage();
  saved.draft!.content.reasoning = "The saved reasoning.";
  const { user } = renderReviewer(saved, "ordinary", {
    draft: { ...saved.draft!.content, reasoning: "My local reasoning." },
    conflict: saved,
  });

  await user.click(screen.getByRole("button", { name: choice }));

  expect(await screen.findByText(/^Draft saved/)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Overall reasoning" })).toHaveValue(expected);
  expect(screen.getByRole("button", { name: "Submit assessment" })).toBeEnabled();
});

it("switches to the assessment criteria without changing the draft", async () => {
  const { user } = renderReviewer();

  await user.click(
    screen.getByRole("button", { name: "Reference material: Application material" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Assessment criteria" }));

  const criteria = within(screen.getByRole("region", { name: "Assessment criteria" }));
  // The criteria are a section like the material, with their version under the title.
  const title = criteria.getByRole("heading", { level: 2, name: "Assessment criteria" });
  expect(title.closest("[data-section]")).not.toBeNull();
  expect(criteria.getByText(/^Criteria version \d+$/)).toBeVisible();
  // Each criterion is a title and description entry, not a nested section.
  const [first] = reviewerPage().criteria!;
  expect(criteria.queryByRole("heading", { name: first!.title })).toBeNull();
  expect(criteria.getByText(first!.title).closest("dt")).not.toBeNull();
  expect(criteria.getByText(first!.description!).closest("dd")).not.toBeNull();
  expect(screen.queryByRole("region", { name: "Application material" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Overall reasoning" })).toHaveValue(
    reviewerPage().draft!.content.reasoning,
  );
});

it("requires an explanation before reporting a conflict", async () => {
  const { user } = renderReviewer();

  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Report a possible conflict" }));
  const report = within(dialog("Report a possible conflict")).getByRole("button", {
    name: "Report conflict",
  });
  await user.click(report);
  const explanation = within(dialog("Report a possible conflict")).getByRole("textbox", {
    name: "Explain the possible conflict",
  });
  await waitFor(() => expect(explanation).toHaveFocus());
  expect(explanation).toHaveAccessibleDescription("Explain the possible conflict.");

  await user.type(
    within(dialog("Report a possible conflict")).getByRole("textbox", {
      name: "Explain the possible conflict",
    }),
    "I recently advised this applicant on another project.",
  );
  await user.click(report);

  expect(await screen.findByText(/This review is paused/)).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("closes a recorded report even when its confirmation page needs another read", async () => {
  const page = reviewerPage();
  const data = reviewerTransport(page);
  const read = vi.fn(data.read).mockResolvedValueOnce({ status: "unavailable" });
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={page} data={{ ...data, read }} />
    </GrantmakingMessagesProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Report a possible conflict" }));
  const form = within(dialog("Report a possible conflict"));
  await user.type(form.getByRole("textbox"), "I advised this applicant.");
  await user.click(form.getByRole("button", { name: "Report conflict" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Saved, but the latest reviewer participation could not be loaded.",
  );
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("I advised this applicant.")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Unsaved conflict report" })).not.toBeInTheDocument();
  expect(data.respond).toHaveBeenCalledOnce();
});

it.each([
  { readable: true, heading: "Your assessment" },
  { readable: false, heading: "Access ended" },
])(
  "keeps the explanation after the report dialog closes and focuses $heading after discard",
  async ({ readable, heading }) => {
    const page = reviewerPage();
    const data = reviewerTransport(page);
    const ended = {
      ...page,
      material: readable ? page.material : null,
      work: { available: false, reason: "action_unavailable" } as const,
      assignment: {
        ...page.assignment,
        status: readable ? page.assignment.status : ("cancelled" as const),
        endedAt: readable ? "2026-11-30T10:00:00Z" : null,
        revision: page.assignment.revision + 1,
      },
    };
    const respond = vi.fn<typeof data.respond>().mockResolvedValue({ status: "conflict" });
    render(
      <GrantmakingMessagesProvider>
        <ReviewerScreen
          initial={page}
          data={{ ...data, respond, read: async () => ({ status: "ok", value: ended }) }}
        />
      </GrantmakingMessagesProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Report a possible conflict" }));
    const form = within(dialog("Report a possible conflict"));
    await user.type(form.getByRole("textbox"), "I previously advised this applicant.");
    await user.click(form.getByRole("button", { name: "Report conflict" }));
    expect(await form.findByText("I previously advised this applicant.")).toBeVisible();
    expect(form.getByRole("button", { name: "Copy draft" })).toBeVisible();
    expect(form.queryByRole("button", { name: "Report conflict" })).not.toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const retained = within(screen.getByRole("region", { name: "Unsaved conflict report" }));
    expect(retained.getByText("I previously advised this applicant.")).toBeVisible();
    expect(retained.getByRole("button", { name: "Copy draft" })).toBeEnabled();
    await user.click(retained.getByRole("button", { name: "Discard draft" }));
    expect(
      screen.queryByRole("region", { name: "Unsaved conflict report" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: heading })).toHaveFocus();
    expect(respond).toHaveBeenCalledOnce();
  },
);

it("withdraws after confirming the lost access", async () => {
  const { user } = renderReviewer();

  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Withdraw from review" }));
  const confirmation = dialog("Withdraw from this review?");
  expect(confirmation).toHaveTextContent("This ends your access");
  await user.click(within(confirmation).getByRole("button", { name: "Withdraw from review" }));

  expect(await screen.findByText("Declined", { exact: true })).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("resumes an unfinished amendment and can discard it for the submitted assessment", async () => {
  const page = submittedPage();
  page.draft!.content = {
    ...page.draft!.content,
    reasoning: "Unfinished amendment: the venue is confirmed.",
    note: "Venue confirmation arrived.",
  };
  const { user } = renderReviewer(page);

  expect(screen.queryByRole("textbox", { name: "Overall reasoning" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Resume amendment" }));
  const reasoning = screen.getByRole("textbox", { name: "Overall reasoning" });
  expect(reasoning).toHaveValue("Unfinished amendment: the venue is confirmed.");
  // Without opening the request details: the consequence sits beside Submit amendment.
  expect(
    screen.getByText("The manager can read your amendment and all earlier versions."),
  ).toBeVisible();
  await user.type(reasoning, " Updated.");
  expect(await screen.findByText("Draft saved", { exact: true })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Close" }));
  await user.click(screen.getByRole("button", { name: "Resume amendment" }));
  await user.click(screen.getByRole("button", { name: "Discard amendment" }));

  expect(screen.getByRole("button", { name: "Amend assessment" })).toBeVisible();
  expect(await screen.findByText(/^The free venue/)).toBeVisible();
});

it("keeps unsaved writing visible after access ends", async () => {
  const { user } = renderReviewer(reviewerPage(), "revoked");
  const reasoning = screen.getByRole("textbox", { name: "Overall reasoning" });

  await user.type(reasoning, " This writing has not reached the server.");

  expect(await screen.findByRole("alert")).toHaveTextContent("Your access has changed");
  const notice = screen.getByRole("region", { name: "Unsaved assessment" });
  await waitFor(() => expect(notice).toHaveFocus());
  const refresh = screen.getByRole("button", { name: "Refresh" });
  await user.tab({ shift: true });
  expect(refresh).toHaveFocus();
  await user.keyboard("{Enter}");

  expect(await screen.findByText("Access ended", { exact: true })).toBeVisible();
  expect(screen.getByText(/This writing has not reached the server\.$/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Overall reasoning" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Application material" })).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(notice).toBeVisible();
  await waitFor(() => expect(notice).toHaveFocus());
  await user.tab();
  const retained = within(notice);
  expect(retained.getByRole("button", { name: "Copy draft" })).toHaveFocus();
  await user.tab();
  expect(retained.getByRole("button", { name: "Discard draft" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Access ended" })).toHaveFocus();
});

it("keeps focus on a retained draft action chosen while Refresh is pending", async () => {
  const initial = reviewerPage();
  const data = reviewerTransport(initial, "revoked");
  let finishRefresh!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  const readAfterWait = vi.fn(async () => {
    await pending;
    return data.read();
  });
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={initial} data={{ ...data, read: readAfterWait }} />
      <Toasts />
    </GrantmakingMessagesProvider>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "Overall reasoning" }), " Unsaved typing.");
  await screen.findByRole("alert");
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(readAfterWait).toHaveBeenCalledOnce();
  const copy = screen.getByRole("button", { name: "Copy draft" });
  await user.tab();
  expect(copy).toHaveFocus();

  finishRefresh();
  expect(await screen.findByRole("heading", { name: "Access ended" })).toBeVisible();
  await new Promise(requestAnimationFrame);
  expect(copy).toHaveFocus();
});

it("keeps page-load focus when an ended assignment opens with a retained draft", () => {
  const initial = reviewerPage();
  initial.assignment.endedAt = "2026-11-30T12:00:00Z";
  renderReviewer(initial, "ordinary", {
    draft: { ...initial.draft!.content, reasoning: "Unsaved typing." },
  });

  expect(screen.getByRole("region", { name: "Unsaved assessment" })).toBeVisible();
  expect(document.body).toHaveFocus();
});

it("shows when the assessment was submitted", () => {
  const page = submittedPage();
  renderReviewer(page);

  const recordedAt = page.assessment!.versions[0]!.recorder!.recordedAt;
  const time = screen.getByText(formatTimestamp(recordedAt, "en-GB"));
  expect(time).toHaveAttribute("datetime", recordedAt);
  expect(time.parentElement).toHaveTextContent("Submitted by Sam Morgan on");
});

it("keeps the submitted assessment readable after the round ends and hides amendment controls", () => {
  const page = submittedPage();
  page.assignment.endedAt = "2026-11-30T10:00:00.000Z";
  renderReviewer(page, "ordinary", { amending: true });
  const assessment = within(screen.getByRole("region", { name: "Your assessment" }));
  expect(assessment.getByText(/^This funding round has ended/)).toBeVisible();
  expect(assessment.getByText(/^The free venue/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Overall reasoning" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
});

it("keeps an unchanged read-only draft quiet while a conflict is pending", () => {
  const page = reviewerPage();
  page.assignment.endedAt = "2026-11-30T12:00:00Z";
  const onDirtyChange = vi.fn();
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen
        initial={page}
        data={reviewerTransport(page)}
        session={{ conflict: page }}
        onDirtyChange={onDirtyChange}
      />
    </GrantmakingMessagesProvider>,
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
});

it("explains round closure and lets the reviewer discard the unsaved assessment", async () => {
  const page = reviewerPage();
  const draft = { ...page.draft!.content, reasoning: "Written while the round was ending." };
  const { user } = renderReviewer(page, "ordinary", { error: "roundEnded", draft });
  expect(screen.getByRole("alert")).toHaveTextContent("This funding round has ended.");

  const retained = within(screen.getByRole("region", { name: "Unsaved assessment" }));
  expect(retained.getByText(draft.reasoning)).toBeVisible();
  expect(retained.getByRole("button", { name: "Copy draft" })).toBeEnabled();
  expect(screen.queryByRole("textbox", { name: "Overall reasoning" })).not.toBeInTheDocument();
  await user.click(retained.getByRole("button", { name: "Discard draft" }));
  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Your assessment" })).toHaveFocus();
});

const withdrawnApplication = () => {
  const page = submittedPage();
  page.work = { available: false, reason: "application_withdrawn" };
  return page;
};

it("keeps a submitted assessment readable but offers no change after withdrawal", () => {
  renderReviewer(withdrawnApplication(), "ordinary", { amending: true });

  const assessment = within(screen.getByRole("region", { name: "Your assessment" }));
  expect(assessment.getByText(/^This application was withdrawn/)).toBeVisible();
  expect(assessment.getByRole("link", { name: "Contact Dana Reed" })).toHaveAttribute(
    "href",
    "mailto:dana@example.test",
  );
  expect(assessment.getByText(/^The free venue/)).toBeVisible();
  expect(screen.getByRole("region", { name: "Application material" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Amend assessment" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Resume amendment" })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Overall reasoning" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
});

it("retains an unsaved amendment for copying once withdrawal closes the editor", () => {
  const page = withdrawnApplication();
  const draft = { ...page.draft!.content, reasoning: "Typed before the refusal." };
  renderReviewer(page, "ordinary", { amending: true, draft });

  const retained = within(screen.getByRole("region", { name: "Unsaved assessment" }));
  expect(retained.getByText("Typed before the refusal.")).toBeVisible();
  expect(retained.getByRole("button", { name: "Copy draft" })).toBeEnabled();
});

const retainedDraft = () => {
  const initial = reviewerPage();
  initial.assignment.status = "cancelled";
  initial.material = null;
  initial.criteria = null;
  initial.work = { available: false, reason: "action_unavailable" };
  const draft = {
    ...initial.draft!.content,
    amount: "123.456",
    reasoning: "My unsaved reasoning.",
    observations: [{ criterionId: null, criterion: "Access", text: "Keep the criterion note." }],
    note: "Keep the amendment explanation.",
  };
  const session: ReviewerSession = { draft, error: "accessLost" };
  return { initial, session };
};

it("copies all retained draft fields and confirms only after clipboard success", async () => {
  const { initial, session } = retainedDraft();
  const { user } = renderReviewer(initial, "ordinary", session);
  let finish!: () => void;
  const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );

  expect(screen.getByRole("heading", { name: "Access ended" })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Copy draft" }));
  expect(write).toHaveBeenCalledWith(expect.stringContaining("Proposed amount\n123.456"));
  expect(write).toHaveBeenCalledWith(expect.stringContaining("My unsaved reasoning."));
  expect(write).toHaveBeenCalledWith(expect.stringContaining("Access\nKeep the criterion note."));
  expect(write).toHaveBeenCalledWith(expect.stringContaining("Keep the amendment explanation."));

  finish();
  expect(await screen.findByRole("alertdialog", { name: "Draft copied" })).toBeVisible();
});

it("explains a failed clipboard write and leaves the retained draft available", async () => {
  const { initial, session } = retainedDraft();
  const { user } = renderReviewer(initial, "ordinary", session);
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Clipboard denied"));

  await user.click(screen.getByRole("button", { name: "Copy draft" }));

  expect(
    await screen.findByRole("alertdialog", { name: /^The draft could not be copied/ }),
  ).toBeVisible();
  expect(screen.getByText("My unsaved reasoning.")).toBeVisible();
  expect(screen.getByText("123.456")).toBeVisible();
  expect(screen.getByText("Keep the criterion note.")).toBeVisible();
  expect(screen.getByText("Keep the amendment explanation.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Copy draft" })).toBeEnabled();
});

it("rejects excess money precision when typed or pasted without rounding the draft", async () => {
  const { user } = renderReviewer();
  const amount = screen.getByRole("textbox", { name: "Proposed amount" });

  await user.clear(amount);
  await user.type(amount, "123.456");
  expect(amount).toHaveValue("123.45");
  expect(amount).toHaveAccessibleDescription(/Use numbers with up to two decimal places\./);
  await user.clear(amount);
  await user.paste("99.999");
  expect(amount).toHaveValue("");
  expect(amount).toHaveAccessibleDescription(/Use numbers with up to two decimal places\./);
});

it("keeps invalid restored money visible and blocks submission", async () => {
  const page = reviewerPage();
  page.draft!.content.amount = "123.456";
  const { user } = renderReviewer(page);
  const amount = screen.getByRole("textbox", { name: "Proposed amount" });

  await user.click(screen.getByRole("button", { name: "Submit assessment" }));
  expect(amount).toHaveValue("123.456");
  await waitFor(() => expect(amount).toHaveFocus());
  expect(screen.queryByText("Your assessment has been submitted.")).not.toBeInTheDocument();
});

it("preserves a possible conflict explanation when the form is closed and reopened", async () => {
  const { user } = renderReviewer(invitation());
  await user.click(screen.getByRole("button", { name: "Report a possible conflict" }));
  await user.type(
    screen.getByRole("textbox", { name: "Explain the possible conflict" }),
    "I advised the applicant.",
  );
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Report a possible conflict" }));
  expect(screen.getByRole("textbox", { name: "Explain the possible conflict" })).toHaveValue(
    "I advised the applicant.",
  );
});
