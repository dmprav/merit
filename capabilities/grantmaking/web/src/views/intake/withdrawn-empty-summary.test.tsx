import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import type { IntakeData } from "@merit/applications-web/contracts";
import type { IntakeSession } from "@merit/applications-web/work";
import { applicationView, roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";
import { MessagesProvider } from "@merit/i18n";
import { createQueryClient } from "@merit/query";

import { grantmakingMessages } from "../../messages";
import { ApplicationView } from "../applications/application-view";
import { GrantmakingDrafts } from "../drafts";

vi.mock("@merit/contacts-web/contacts", () => ({ ContactPicker: () => null }));

// Before #987 an empty summary rendered only its Add summary button, which a withdrawn case hides.
it("shows no Staff summary section on a withdrawn application without a summary", async () => {
  const application = applicationView(
    makeApplication({ title: "Workshop Saturdays", intakeStatus: "ready", summary: "" }),
  );
  const intake = { revision: 0, workingRevision: null, history: [] };
  const session: IntakeSession = {
    data: {
      draftKey: "test-application",
      workspaceSlug: "alder",
      publicId: "b8q3w5j7c2df",
      state: intake,
      save: vi.fn<IntakeData["save"]>(),
      refresh: vi.fn<IntakeData["refresh"]>().mockResolvedValue(undefined),
      refreshCurrent: async () => {},
    },
    onDeleted: async () => {},
  };

  render(
    <QueryClientProvider client={createQueryClient()}>
      <MessagesProvider messages={grantmakingMessages}>
        <GrantmakingDrafts>
          <ApplicationView
            round={roundView(makeRound())}
            application={{
              ...application,
              withdrawal: {
                withdrawnOn: "2027-01-10",
                reason: "The applicant withdrew.",
                recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2027-01-11T09:00:00Z" },
              },
            }}
            intakeState={intake}
            intake={session}
          />
        </GrantmakingDrafts>
      </MessagesProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByRole("button", { name: "Reinstate application" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add summary" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Staff summary" })).not.toBeInTheDocument();
});
