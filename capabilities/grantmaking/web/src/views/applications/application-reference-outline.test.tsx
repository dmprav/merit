import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import { ContactDrafts } from "@merit/contacts-web/drafts";
import { ContactsProvider } from "@merit/contacts-web/provider";
import { applicationView, roundView } from "@merit/grantmaking/api";
import { makeApplication, makeRound } from "@merit/grantmaking/testing/fixtures";
import { createQueryClient } from "@merit/query";

import { GrantmakingMessagesProvider } from "../../messages";
import { GrantmakingDrafts } from "../drafts";
import { ApplicationView } from "./application-view";

const round = roundView(makeRound({ manager: "Dana Reed" }));
const pdf = {
  id: "71000000-0000-4000-8000-000000000002",
  filename: "Kitchen budget.pdf",
  byteLength: 3140,
};
const base = applicationView(makeApplication({ version: 2 }));
const application = { ...base, submission: { ...base.submission!, pdfs: [pdf] } };

const renderWorkspace = () =>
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
          <GrantmakingDrafts storageScope="reference-outline">
            <ApplicationView
              application={application}
              round={round}
              intake={{
                data: {
                  workspaceSlug: "alder",
                  draftKey: "reference-outline",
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

const level = (name: string) => Number(screen.getByRole("heading", { name }).tagName.slice(1));

describe("version history heading outline", () => {
  const openHistory = async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(screen.getByRole("button", { name: /^Reference material:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Version history" }));
  };

  it("names the version history with one heading", async () => {
    await openHistory();

    expect(screen.getAllByRole("heading", { name: "Version history" })).toHaveLength(1);
  });

  it("nests each recorded PDF under the Submitted PDFs heading", async () => {
    await openHistory();

    expect(level(pdf.filename)).toBe(level("Submitted PDFs") + 1);
  });
});
