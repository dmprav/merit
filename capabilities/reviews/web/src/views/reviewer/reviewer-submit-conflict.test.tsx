import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import type { ReviewerData } from "../../contracts/reviewer";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewerScreen } from "./reviewer-screen";
import { reviewerPage, submittedPage } from "./reviewer.story-fixtures.tsx";

// Workflow: "If two devices edit the same revision, preserve both versions and require the
// reviewer to choose which text to continue with."
it("keeps both versions and the choice on screen when a submit conflicts with another device's submission", async () => {
  const initial = reviewerPage();
  const elsewhere = submittedPage();
  elsewhere.draft = {
    revision: initial.draft!.revision + 2,
    content: { ...elsewhere.draft!.content, reasoning: "Submitted on the other device." },
  };
  const data: ReviewerData = {
    read: vi.fn(async () => ({ status: "ok" as const, value: structuredClone(elsewhere) })),
    respond: vi.fn(),
    save: vi.fn(async () => ({
      status: "ok" as const,
      value: { revision: initial.draft!.revision + 1 },
    })),
    submit: vi.fn(async () => ({ status: "conflict" as const })),
  };
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={initial} data={data} />
    </GrantmakingMessagesProvider>,
  );
  const user = userEvent.setup();

  await user.type(screen.getByRole("textbox", { name: "Overall reasoning" }), " My local text.");
  await user.click(screen.getByRole("button", { name: "Submit assessment" }));
  await vi.waitFor(() => expect(data.read).toHaveBeenCalled());

  expect(await screen.findByRole("button", { name: "Continue with my text" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Overall reasoning" })).toHaveValue(
    `${initial.draft!.content.reasoning} My local text.`,
  );
});
