import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { intakeSnapshot, newIntakeDraft } from "@merit/applications-web/work";
import { ContactDrafts } from "@merit/contacts-web/drafts";
import { ContactsProvider } from "@merit/contacts-web/provider";
import { seedDraftStorage } from "@merit/drafts/testing";
import { applicationView, roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";
import { createQueryClient } from "@merit/query";

import { GrantmakingMessagesProvider } from "../../messages";
import { GrantmakingDrafts } from "../drafts";
import { ApplicationView } from "./application-view";

it("keeps a recovered local intake draft reachable to copy or discard after the round ends", async () => {
  const scope = "ended-intake-draft";
  const round = roundView({
    ...makeRound({ manager: "Dana Reed" }),
    endedAt: "2026-11-30T10:00:00.000Z",
  });
  const application = applicationView(
    makeApplication({
      intakeStatus: "in_preparation",
      summary: "Original summary",
    }),
  );
  const draftKey = "ended-intake-draft";
  const detailsDraft = {
    ...newIntakeDraft("details", intakeSnapshot(application, null), 1),
    value: { summary: "Unsaved staff summary written before round ended" },
  };
  await seedDraftStorage(scope, "applications", {
    [`${draftKey}:details`]: detailsDraft,
  });

  render(
    <QueryClientProvider client={createQueryClient()}>
      <ContactsProvider
        source={{
          scope: (slug) => [slug],
          readContact: vi.fn(),
          read: async () => ({ status: "not_found" }),
          save: vi.fn(),
        }}
      >
        <ContactDrafts>
          <GrantmakingDrafts storageScope={scope}>
            <ApplicationView
              application={application}
              readOnly
              round={round}
              intake={{
                data: {
                  workspaceSlug: "alder",
                  draftKey,
                  publicId: application.id,
                  state: { revision: 1, workingRevision: null, history: [] },
                  save: vi.fn(),
                  refresh: vi.fn(),
                  refreshCurrent: vi.fn(),
                },
                onDeleted: vi.fn(),
              }}
            />
          </GrantmakingDrafts>
        </ContactDrafts>
      </ContactsProvider>
    </QueryClientProvider>,
    { wrapper: GrantmakingMessagesProvider },
  );

  await waitFor(() =>
    expect(
      screen.queryAllByRole("button", { name: /Copy draft|Discard draft|Continue editing/ }),
    ).not.toHaveLength(0),
  );
});
