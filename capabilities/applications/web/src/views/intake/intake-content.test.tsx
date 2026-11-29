import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";

import type { IntakeData, IntakeState } from "../../contracts/intake";
import { Messages } from "../../messages";
import { GrantmakingDrafts } from "../../testing/providers";
import { ApplicationIntake } from "./intake-content";

const renderActions = ({
  intakeStatus = "in_preparation",
  decisions,
  save = vi.fn<IntakeData["save"]>(),
}: {
  intakeStatus?: "in_preparation" | "ready";
  decisions?: IntakeState["decisions"];
  save?: IntakeData["save"];
} = {}) =>
  render(
    <ApplicationIntake
      application={makeApplication({ intakeStatus })}
      session={{
        data: {
          draftKey: "application-actions",
          workspaceSlug: "alder",
          publicId: "m7n2p9x4k6rt",
          state: { revision: 0, workingRevision: null, history: [], decisions },
          save,
          refresh: vi.fn(),
          refreshCurrent: vi.fn(),
        },
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        onDeleted: vi.fn(),
      }}
      onReveal={vi.fn()}
    >
      {({ menu, feedback }) => (
        <>
          <ActionMenu
            label="Application actions"
            trigger={<Button isDisabled={menu.disabled}>Application actions</Button>}
            items={menu.items}
            onAction={menu.onAction}
          />
          {feedback}
        </>
      )}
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

it("offers deletion only until the application has a committee decision", async () => {
  const user = userEvent.setup();
  const { unmount } = renderActions();
  await user.click(await screen.findByRole("button", { name: "Application actions" }));
  expect(screen.getByRole("menuitem", { name: /Delete/ })).toBeVisible();
  unmount();

  renderActions({ decisions: { hasDecision: true, hasCommitment: false } });
  await user.click(await screen.findByRole("button", { name: "Application actions" }));
  expect(screen.getByRole("menuitem", { name: /Withdraw/ })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /Delete/ })).not.toBeInTheDocument();
});

it("explains a funding commitment reported when submitting a withdrawal", async () => {
  const user = userEvent.setup();
  const save = vi.fn<IntakeData["save"]>().mockResolvedValue({
    status: "invalid",
    error: "application_has_commitment",
  });
  renderActions({ intakeStatus: "ready", save });
  await user.click(await screen.findByRole("button", { name: "Application actions" }));
  await user.click(screen.getByRole("menuitem", { name: /Withdraw/ }));
  const dialog = within(screen.getByRole("dialog", { name: /Withdraw application/ }));
  await user.type(dialog.getByRole("textbox", { name: /Reason/ }), "The applicant withdrew.");
  await user.click(dialog.getByRole("button", { name: "Withdraw application" }));

  expect(await dialog.findByText(/has committed funding/)).toBeVisible();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ action: "withdraw", reason: "The applicant withdrew." }),
    0,
  );
});
