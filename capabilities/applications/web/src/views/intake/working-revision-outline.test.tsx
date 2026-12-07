import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";

import { Messages } from "../../messages";
import { GrantmakingDrafts } from "../../testing/providers";
import { ApplicationIntake } from "./intake-content";

const level = (name: string) => Number(screen.getByRole("heading", { name }).tagName.slice(1));

it("nests a saved working revision's answers under the working revision heading", async () => {
  render(
    <ApplicationIntake
      readOnly
      application={makeApplication({ intakeStatus: "ready" })}
      session={{
        data: {
          draftKey: "working-revision-outline",
          workspaceSlug: "alder",
          publicId: "m7n2p9x4k6rt",
          state: {
            revision: 1,
            history: [],
            workingRevision: {
              kind: "revision",
              reason: "Adjusted costs",
              content: {
                title: "Revised kitchen",
                applicant: "Kitchen",
                requested: "1500",
                answers: [
                  {
                    questionId: "0c624d85-b955-5e5f-a53e-f124c33b7c1b",
                    question: "Revised delivery plan",
                    response: "Two evening sessions a week.",
                  },
                ],
                pdfs: [],
              },
            },
          },
          save: vi.fn(),
          refresh: vi.fn(),
          refreshCurrent: vi.fn(),
        },
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        onDeleted: vi.fn(),
      }}
      onReveal={vi.fn()}
    >
      {({ evidence }) => evidence}
    </ApplicationIntake>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={createQueryClient()}>
          <Messages>
            <GrantmakingDrafts>{children}</GrantmakingDrafts>
          </Messages>
        </QueryClientProvider>
      ),
    },
  );

  await userEvent.setup().click(screen.getByRole("button", { name: "Working revision" }));

  expect(level("Revised delivery plan")).toBe(level("Working revision") + 1);
});
