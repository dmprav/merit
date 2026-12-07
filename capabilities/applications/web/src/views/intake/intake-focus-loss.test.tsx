import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { type ApplicationPdf } from "@merit/applications/domain";
import { makeApplication } from "@merit/applications/testing/fixtures";
import type { ContactsSource } from "@merit/contacts-web/contracts";
import { ContactDrafts } from "@merit/contacts-web/drafts";
import { ContactsProvider } from "@merit/contacts-web/provider";
import { createQueryClient } from "@merit/query";
import { Toasts } from "@merit/ui/toast";

import type { ApplicationContactData, IntakeData } from "../../contracts/intake";
import type { PdfUpload } from "../../contracts/pdf-upload";
import { Messages } from "../../messages";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { ApplicationIntake } from "./intake-content";
import { SubmittedPdfField } from "./submitted-pdf/submitted-pdf-field";

it("keeps focus off document.body when discarding a retained draft on a withdrawn application", async () => {
  const user = userEvent.setup();
  const base = makeApplication({
    title: "Lanterns",
    intakeStatus: "ready",
    summary: "Existing summary",
  });
  const withdrawn = {
    ...base,
    withdrawal: {
      withdrawnOn: "2026-11-14",
      reason: "Applicant withdrew.",
      recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2026-11-14T12:00:00Z" },
    },
  };
  const data: IntakeData = {
    draftKey: "withdrawn-discard-focus",
    workspaceSlug: "alder",
    publicId: base.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn().mockResolvedValue({ status: "unavailable" }),
    refresh: vi.fn(),
    refreshCurrent: vi.fn(),
  };
  const client = createQueryClient();

  const page = (application: typeof base) => (
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts storageScope="withdrawn-discard-focus">
          <ApplicationIntake
            application={application}
            session={{
              activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
              data,
              onDeleted: vi.fn(),
            }}
            onReveal={vi.fn()}
          >
            {(content) => (
              <>
                <h1>{content.title}</h1>
                {content.overview}
                {content.evidence}
              </>
            )}
          </ApplicationIntake>
        </GrantmakingDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>
  );

  const view = render(page(base));
  await user.click(await screen.findByRole("button", { name: "Edit summary" }));
  await user.type(await screen.findByRole("textbox", { name: "Staff summary" }), " - updated");

  view.rerender(page(withdrawn));
  await user.click(await screen.findByRole("button", { name: "Discard draft" }));

  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByRole("heading", { name: /Lanterns/ }).querySelector("span")).toHaveFocus();
});

it("keeps focus off document.body when contact Undo fails with conflict and disappears", async () => {
  const user = userEvent.setup();
  const contactsSource: ContactsSource = {
    scope: (workspaceSlug) => [workspaceSlug],
    readContact: vi.fn(),
    save: vi.fn(),
    read: async () => ({
      status: "ok",
      workspaceName: "Alder",
      contacts: [
        {
          id: "sam",
          publicId: "k7m2p9x4n6rt",
          name: "Sam Morgan",
          email: "sam@example.test",
          affiliation: "",
          archived: false,
          revision: 0,
          applicationTitles: [],
        },
      ],
    }),
  };
  const data = {
    workspaceSlug: "alder",
    publicId: "b8q3w5j7c2df",
    draftKey: "undo-conflict-focus",
    state: { revision: 3, workingRevision: null, history: [] },
    save: vi.fn(),
    selectContact: vi
      .fn<ApplicationContactData["selectContact"]>()
      .mockResolvedValueOnce({ status: "ok", revision: 4 })
      .mockResolvedValueOnce({ status: "conflict" }),
    refresh: vi.fn<ApplicationContactData["refresh"]>().mockResolvedValue(undefined),
    refreshCurrent: vi.fn<ApplicationContactData["refreshCurrent"]>().mockResolvedValue(undefined),
  };
  const application = makeApplication({
    contactId: null,
    intakeStatus: "ready",
    submission: { version: 1, organization: "Repair Collective", contact: "", answers: [] },
  });
  const client = createQueryClient();

  render(
    <ApplicationIntake
      application={application}
      session={{
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        data,
        onDeleted: async () => {},
      }}
      onReveal={() => {}}
    >
      {({ overview }) => overview}
    </ApplicationIntake>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <Messages>
            <ContactsProvider source={contactsSource}>
              <ContactDrafts>
                <GrantmakingDrafts storageScope="undo-conflict-focus">
                  {children}
                  <Toasts />
                </GrantmakingDrafts>
              </ContactDrafts>
            </ContactsProvider>
          </Messages>
        </QueryClientProvider>
      ),
    },
  );

  await user.click(await screen.findByRole("button", { name: "Edit application details" }));
  await user.click(await screen.findByRole("button", { name: "Change contact" }));
  await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));
  const undo = await screen.findByRole("button", { name: "Undo" });
  undo.focus();
  await user.keyboard("{Enter}");

  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument(),
  );
  expect(document.activeElement).not.toBe(document.body);
});

it("keeps focus off document.body when replacing a staged sample PDF remounts the row", async () => {
  const user = userEvent.setup();
  const initial: ApplicationPdf[] = [
    { id: crypto.randomUUID(), filename: "proposal.pdf", byteLength: 200 },
  ];

  const Editor = () => {
    const [value, setValue] = useState(initial);
    const upload: PdfUpload = {
      mode: "samples",
      stage: async () => ({
        status: "ok",
        pdf: { id: crypto.randomUUID(), filename: "budget.pdf", byteLength: 300 },
      }),
    };
    return (
      <Messages>
        <SubmittedPdfField
          upload={upload}
          value={value}
          onChange={setValue}
          onPendingChange={() => {}}
        />
      </Messages>
    );
  };

  render(<Editor />);
  await user.click(screen.getByRole("button", { name: "Replace proposal.pdf" }));
  await user.click(screen.getByRole("menuitem", { name: "Sample budget" }));

  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Replace budget.pdf" })).toBeVisible(),
  );
  expect(document.activeElement).not.toBe(document.body);
});

it("keeps focus off document.body when removing a submission section via its action menu", async () => {
  const user = userEvent.setup();
  const application = makeApplication({
    intakeStatus: "in_preparation",
    submission: {
      version: 1,
      answers: [
        {
          questionId: "10000000-0000-4000-8000-000000000001",
          question: "Project plan",
          response: "First section",
        },
        {
          questionId: "10000000-0000-4000-8000-000000000002",
          question: "Budget notes",
          response: "Second section",
        },
      ],
    },
  });
  const data: IntakeData = {
    draftKey: "remove-section-focus",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn(),
    refresh: vi.fn(),
    refreshCurrent: vi.fn(),
  };

  render(
    <QueryClientProvider client={createQueryClient()}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts storageScope="remove-section-focus">
          <ApplicationIntake
            application={application}
            session={{
              activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
              data,
              onDeleted: async () => {},
            }}
            onReveal={vi.fn()}
          >
            {(content) => content.evidence}
          </ApplicationIntake>
        </GrantmakingDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );

  await user.click(await screen.findByRole("button", { name: "Edit applicant submission" }));
  await user.click(await screen.findByRole("button", { name: "Section 1 actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove section" }));

  await waitFor(() => expect(screen.queryByDisplayValue("Project plan")).not.toBeInTheDocument());
  expect(document.activeElement).not.toBe(document.body);
});
