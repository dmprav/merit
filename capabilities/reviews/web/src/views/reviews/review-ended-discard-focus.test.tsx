import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { DraftContext, type ReviewDraft } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewWork } from "./review-work";

vi.mock("@merit/contacts-web/contacts", () => ({ ContactPicker: () => null }));

const application = makeApplication();
const round = makeRound();
const retained: ReviewDraft = {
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
    amount: "",
    reasoning: "Assessment written before the round ended",
    observations: [],
    note: "",
  },
};

const EndedRound = () => {
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft | undefined>>({
    application: retained,
  });
  return (
    <DraftContext
      value={{
        ready: true,
        drafts,
        setDraft: (key, value) =>
          setDrafts((current) => ({
            ...current,
            [key]: typeof value === "function" ? value(current[key]) : value,
          })),
      }}
    >
      <ReviewWork
        readOnly
        application={application}
        round={round}
        data={{ draftKey: "application", workspaceSlug: "alder", save: vi.fn(), refresh: vi.fn() }}
      />
    </DraftContext>
  );
};

it("keeps keyboard focus on the page after discarding an assessment retained by an ended round", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <GrantmakingMessagesProvider>
        <EndedRound />
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
  // The notice and its Discard button are gone; focus must move to something that remains
  // (as intake #751 and preparation #767 do), not fall back to <body>.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(document.activeElement).not.toBe(document.body);
});
