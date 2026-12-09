import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vite-plus/test";

import { Toasts } from "@merit/ui/toast";

import { GrantmakingMessagesProvider } from "../testing/providers";
import { ReviewerScreen } from "./reviewer/reviewer-screen";
import { reviewerPage, reviewerTransport } from "./reviewer/reviewer.story-fixtures.tsx";

const invitation = () => {
  const page = reviewerPage();
  page.assignment = { ...page.assignment, status: "invited", dueDate: null };
  page.material = null;
  page.criteria = null;
  page.draft = null;
  page.work = { available: false, reason: "action_unavailable" };
  return page;
};

it("keeps keyboard focus on the page after Accept review leaves with the invitation", async () => {
  const initial = invitation();
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={initial} data={reviewerTransport(initial, "ordinary")} />
      <Toasts />
    </GrantmakingMessagesProvider>,
  );
  const user = userEvent.setup();
  const accept = screen.getByRole("button", { name: "Accept review" });
  accept.focus();

  await user.keyboard("{Enter}");

  expect(await screen.findByRole("textbox", { name: "Overall reasoning" })).toBeVisible();
  expect(accept).not.toBeInTheDocument();
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)));
  expect(document.activeElement).not.toBe(document.body);
});
