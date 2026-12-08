import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import type { ReviewerSession } from "../../controllers/reviewer/use-reviewer";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewerScreen } from "./reviewer-screen";
import { reviewerPage, reviewerTransport } from "./reviewer.story-fixtures.tsx";

// Discarding removes the focused Discard draft button with its notice; keyboard focus must land
// on the page, as it does after an ended-round discard on the assessment heading (#852).
it("keeps focus on the page after discarding an assessment retained when access ends", async () => {
  const initial = reviewerPage();
  initial.assignment.status = "cancelled";
  initial.material = null;
  initial.criteria = null;
  initial.work = { available: false, reason: "action_unavailable" };
  const session: ReviewerSession = {
    draft: { ...initial.draft!.content, reasoning: "My unsaved reasoning." },
    error: "accessLost",
  };
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={initial} data={reviewerTransport(initial)} session={session} />
    </GrantmakingMessagesProvider>,
  );
  const user = userEvent.setup();

  const retained = within(screen.getByRole("region", { name: "Unsaved assessment" }));
  await user.click(retained.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it.each([true, false])(
  "keeps focus on the page after discarding a retained conflict report (readable material: %s)",
  async (readable) => {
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
    const form = within(screen.getByRole("dialog", { name: "Report a possible conflict" }));
    await user.type(form.getByRole("textbox"), "I previously advised this applicant.");
    await user.click(form.getByRole("button", { name: "Report conflict" }));
    await form.findByText("I previously advised this applicant.");
    await user.click(form.getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const retained = within(screen.getByRole("region", { name: "Unsaved conflict report" }));
    await user.click(retained.getByRole("button", { name: "Discard draft" }));

    expect(
      screen.queryByRole("region", { name: "Unsaved conflict report" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  },
);
