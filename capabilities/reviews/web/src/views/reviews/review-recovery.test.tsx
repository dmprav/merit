import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { DraftContext, type ReviewDraft } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewWork } from "./review-work";

vi.mock("@merit/contacts-web/contacts", () => ({ ContactPicker: () => null }));

const application = makeApplication();
const round = makeRound();
const recovered: ReviewDraft = {
  mode: "record",
  id: "0c89e45b-4993-5915-97d9-ee3ff4bf5889",
  revision: application.reviews.revision,
  applicationVersion: application.version,
  criteriaVersion: round.criteriaVersion,
  values: {
    contactId: "reviewer",
    applicationVersion: "",
    criteriaVersion: "",
    date: "",
    position: "",
    amount: "12,",
    reasoning: "Recovered assessment",
    observations: [],
    note: "",
  },
};

const setup = (readOnly = false) => {
  const client = createQueryClient();
  const setReviewEdit = vi.fn();
  const save = vi.fn();

  const tree = (ready: boolean, draft?: ReviewDraft) => (
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <DraftContext value={{ ready, drafts: { application: draft }, setDraft: setReviewEdit }}>
          <ReviewWork
            readOnly={readOnly}
            application={application}
            round={round}
            data={{
              draftKey: "application",
              workspaceSlug: "alder",
              save,
              refresh: vi.fn(),
            }}
          />
        </DraftContext>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>
  );

  const view = render(tree(false));
  return {
    user: userEvent.setup(),
    save,
    setReviewEdit,
    finish: (draft?: ReviewDraft) => view.rerender(tree(true, draft)),
  };
};

it("opens the review pane while recovering and retains the recovered assessment and baseline", async () => {
  const { user, setReviewEdit, finish } = setup();
  await user.click(screen.getByRole("button", { name: "Add" }));
  await user.click(await screen.findByRole("menuitem", { name: "Record assessment" }));
  expect(screen.getByRole("region", { name: "Record assessment" })).toBeVisible();
  expect(screen.getByText("Preparing editor…")).toBeVisible();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(setReviewEdit).not.toHaveBeenCalled();
  finish(recovered);
  expect(screen.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
    recovered.values.reasoning,
  );
  expect(setReviewEdit).not.toHaveBeenCalled();
});

it("closing review recovery leaves restored writing available without opening or changing it", async () => {
  const { user, setReviewEdit, finish } = setup();
  await user.click(screen.getByRole("button", { name: "Add" }));
  await user.click(await screen.findByRole("menuitem", { name: "Record assessment" }));
  await user.click(screen.getByRole("button", { name: "Close review task" }));
  finish(recovered);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(setReviewEdit).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Resume editing" })).toBeVisible();
});

it("keeps a manager’s local assessment available to copy or discard after the round ends", async () => {
  const { user, setReviewEdit, finish, save } = setup(true);
  finish(recovered);
  expect(screen.getByText(recovered.values.reasoning)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /copy/i }));
  expect(await navigator.clipboard.readText()).toContain(recovered.values.reasoning);
  expect(screen.queryByRole("button", { name: /save/i })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /discard/i }));
  expect(setReviewEdit).toHaveBeenCalledWith("application", undefined);
  expect(save).not.toHaveBeenCalled();
});
