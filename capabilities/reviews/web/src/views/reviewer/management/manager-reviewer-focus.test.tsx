import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vite-plus/test";

import type { ManagerReviewerData } from "../../../contracts/reviewer";
import { useManagerReviewers } from "../../../controllers/reviewer/use-manager-reviewers";
import { GrantmakingMessagesProvider } from "../../../testing/providers";
import { ManagerReviewers } from "../manager-reviewers";
import { managerReviews, managerTransport, reviewerPage } from "../reviewer.story-fixtures";

const ConnectedManager = ({ data }: { data: ManagerReviewerData }) => {
  const reviews = managerReviews();
  const work = useManagerReviewers(data, reviews.revision)!;
  return <ManagerReviewers reviews={reviews} work={work} />;
};

const renderManager = (data: ManagerReviewerData) => {
  render(
    <GrantmakingMessagesProvider>
      <ConnectedManager data={data} />
    </GrantmakingMessagesProvider>,
  );
  return userEvent.setup();
};

it("keeps focus in the reviewers after an invitation replaces its request row", async () => {
  const user = renderManager(managerTransport({ status: "ok", value: [] }));
  await user.click(await screen.findByRole("button", { name: "Invite reviewer" }));
  const invitation = within(screen.getByRole("dialog", { name: "Invite reviewer" }));
  await user.click(invitation.getByRole("button", { name: "Invite reviewer" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await screen.findByText("Awaiting acceptance")).toBeVisible();
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it("keeps focus in the reviewers after clearing a conflict removes its button", async () => {
  const assignment = {
    ...reviewerPage().assignment,
    status: "conflict" as const,
    conflict: "I advised this applicant.",
  };
  const user = renderManager(managerTransport({ status: "ok", value: [assignment] }));
  await user.click(await screen.findByRole("button", { name: "Clear conflict" }));
  const dialog = within(screen.getByRole("dialog", { name: "Clear conflict" }));
  await user.type(
    dialog.getByRole("textbox", { name: "Explain why the review can proceed" }),
    "The advice concerned an unrelated project.",
  );
  await user.click(dialog.getByRole("button", { name: "Clear conflict" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await screen.findByText("Awaiting acceptance")).toBeVisible();
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});

it("keeps focus in the reviewers after reinstating an assignment removes its button", async () => {
  const assignment = { ...reviewerPage().assignment, status: "cancelled" as const };
  const user = renderManager(managerTransport({ status: "ok", value: [assignment] }));
  const reinstate = await screen.findByRole("button", { name: "Reinstate assignment" });
  await user.click(reinstate);

  await waitFor(() => expect(reinstate).not.toBeInTheDocument());
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
});
