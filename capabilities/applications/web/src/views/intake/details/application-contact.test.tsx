import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import type { ContactsSource } from "@merit/contacts-web/contracts";
import { ContactDrafts } from "@merit/contacts-web/drafts";
import { ContactsProvider } from "@merit/contacts-web/provider";
import { createQueryClient } from "@merit/query";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { Toasts } from "@merit/ui/toast";

import type { ApplicationContactData } from "../../../contracts/intake";
import { Messages } from "../../../messages";
import { GrantmakingDrafts } from "../../../testing/providers";
import { ApplicationIntake } from "../intake-content";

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

const setup = (
  name?: string,
  status: "ready" | "in_preparation" | "withdrawn" = "ready",
  readOnly = false,
) => {
  const data = {
    workspaceSlug: "alder",
    publicId: "b8q3w5j7c2df",
    draftKey: "test-application-contact",
    state: { revision: 3, workingRevision: null, history: [] },
    save: vi.fn().mockResolvedValue({ status: "ok", revision: 4 }),
    selectContact: vi.fn<ApplicationContactData["selectContact"]>().mockResolvedValue({
      status: "ok",
      revision: 4,
    }),
    refresh: vi.fn<ApplicationContactData["refresh"]>().mockResolvedValue(undefined),
    refreshCurrent: vi.fn<ApplicationContactData["refreshCurrent"]>().mockResolvedValue(undefined),
  };
  const client = createQueryClient();
  const application = makeApplication({
    contactId: null,
    intakeStatus: status === "in_preparation" ? "in_preparation" : "ready",
    ...(status === "withdrawn"
      ? {
          withdrawal: {
            withdrawnOn: "2027-01-20",
            reason: "Applicant withdrew.",
            recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2027-01-20T12:00:00Z" },
          },
        }
      : {}),
    submission: {
      version: 1,
      organization: "Repair Collective",
      contact: name ?? "",
      answers: [],
    },
  });
  render(
    <ApplicationIntake
      application={application}
      session={
        readOnly
          ? undefined
          : {
              activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
              data,
              onDeleted: async () => {},
            }
      }
      onReveal={() => {}}
    >
      {({ overview }) => overview}
    </ApplicationIntake>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <Messages>
            <GrantmakingDrafts>
              <ContactDrafts>
                <ContactsProvider source={contactsSource}>{children}</ContactsProvider>
              </ContactDrafts>
            </GrantmakingDrafts>
            <Toasts />
          </Messages>
        </QueryClientProvider>
      ),
    },
  );

  const user = userEvent.setup({
    advanceTimers: (milliseconds) => {
      if (vi.isFakeTimers()) {
        vi.advanceTimersByTime(milliseconds);
      }
    },
  });
  return { data, user };
};

afterEach(() => vi.useRealTimers());

// Retry delays use timeouts. Keep rendering intervals and focus restoration on the real clock.
const useRetryTimers = () =>
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });

const offline = () => Promise.reject(new Error("Offline"));

const savedWarning = "Saved, but the latest application could not be loaded.";
const readWarning = "The latest application could not be loaded.";

it("uses one section pencil, read-only recorded facts, and a contact choice only in edit mode", async () => {
  const { user } = setup("Leah Martin");
  const name = screen.getByText("Leah Martin");
  expect(name.closest("button")).toBeNull();
  await user.click(name);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  expect(screen.queryByRole("button", { name: /Change contact/ })).not.toBeInTheDocument();
  const section = screen.getByRole("region", { name: "Application details" });
  expect(within(section).getAllByRole("button")).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  expect(within(section).queryByRole("textbox")).not.toBeInTheDocument();
  expect(within(section).getByText("Repair Collective")).toBeVisible();
  const choice = screen.getByRole("button", { name: "Change contact: Leah Martin" });
  expect(choice).toHaveFocus();
  await user.click(choice);
  const picker = within(await screen.findByRole("dialog", { name: "Change contact" }));
  expect(picker.getByRole("textbox", { name: "Find a contact" })).toBeVisible();
  expect(await picker.findByRole("option", { name: /Sam Morgan/ })).toBeVisible();
});

it.each([false, true])(
  "retries a committed refresh failure without assigning again (picker reopened: %s)",
  async (reopen) => {
    useRetryTimers();
    const { data, user } = setup();
    await user.click(screen.getByRole("button", { name: "Edit application details" }));
    data.refresh.mockImplementation(offline);
    await user.click(screen.getByRole("button", { name: "Change contact" }));
    await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const warning = await waitForWithTimers(() =>
      screen.getByRole("alertdialog", { name: savedWarning }),
    );
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();

    if (reopen) {
      await user.click(screen.getByRole("button", { name: "Change contact" }));
      expect(screen.getByRole("alertdialog", { name: savedWarning })).toBe(warning);
    }

    data.refresh.mockClear().mockResolvedValue(undefined);
    await user.click(within(warning).getByRole("button", { name: "Refresh" }));

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: savedWarning })).not.toBeInTheDocument(),
    );
    expect(data.refresh).toHaveBeenCalledOnce();
    expect(data.refreshCurrent).not.toHaveBeenCalled();
    expect(data.selectContact).toHaveBeenCalledExactlyOnceWith("sam", 3);

    if (reopen) {
      await user.click(screen.getByRole("textbox", { name: "Find a contact" }));
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }

    await user.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument(),
    );
    expect(data.selectContact).toHaveBeenLastCalledWith(null, 4, {
      requireCurrentRevision: true,
    });
  },
);

it.each([
  {
    result: { status: "invalid", error: "contact_unavailable" },
    message: "This contact is no longer available. Select an active contact and save again.",
  },
  {
    result: { status: "invalid", error: "invalid_application" },
    message: "Could not change the contact. Try again.",
  },
  { result: { status: "not_found" }, message: "This workspace is no longer available to you." },
  { result: { status: "signed_out" }, message: "This workspace is no longer available to you." },
  { result: { status: "unavailable" }, message: "Could not change the contact. Try again." },
] as const)(
  "explains a $result.status write failure inside and outside the picker",
  async ({ result, message }) => {
    const { data, user } = setup();
    await user.click(screen.getByRole("button", { name: "Edit application details" }));
    data.selectContact.mockResolvedValueOnce(result);
    await user.click(screen.getByRole("button", { name: "Change contact" }));
    await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));

    const picker = within(screen.getByRole("dialog", { name: "Change contact" }));
    const failure = await picker.findByRole("alert");
    expect(failure).toHaveAttribute("data-tone", "danger");
    expect(failure).toHaveTextContent(message);
    // Pickers have no visible close control; Escape dismisses them.
    expect(picker.queryByRole("button", { name: "Close dialog" })).not.toBeInTheDocument();
    expect(data.refresh).not.toHaveBeenCalled();
    expect(data.refreshCurrent).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Change contact" })).toHaveFocus(),
    );
    await user.click(screen.getByRole("button", { name: "Change contact" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(data.selectContact).toHaveBeenCalledExactlyOnceWith("sam", 3);
  },
);

it("keeps a conflicting assignment distinct from a failed read and disables actions during an explicit retry", async () => {
  useRetryTimers();
  const { data, user } = setup();
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  data.selectContact.mockResolvedValueOnce({ status: "conflict" });
  data.refreshCurrent.mockImplementation(offline);
  await user.click(screen.getByRole("button", { name: "Change contact" }));
  await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));
  const picker = within(screen.getByRole("dialog", { name: "Change contact" }));
  const conflictMessage =
    "This application changed. Check the current contact before choosing again.";
  expect(await picker.findByText(conflictMessage)).toBeVisible();
  // The read failure is reported only after its quiet retries, and never as a save.
  expect(screen.queryByRole("alertdialog", { name: readWarning })).not.toBeInTheDocument();
  const warning = await waitForWithTimers(() =>
    screen.getByRole("alertdialog", { name: readWarning }),
  );
  expect(screen.queryByRole("alertdialog", { name: savedWarning })).not.toBeInTheDocument();

  let finishRefresh = () => {};

  data.refreshCurrent.mockClear().mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishRefresh = resolve;
      }),
  );
  await user.click(within(warning).getByRole("button", { name: "Refresh" }));
  // Dismissal is blocked while the explicit retry runs.
  await user.keyboard("{Escape}");
  expect(picker.getByText(conflictMessage)).toBeVisible();

  await act(async () => finishRefresh());

  await waitFor(() =>
    expect(screen.queryByRole("alertdialog", { name: readWarning })).not.toBeInTheDocument(),
  );
  expect(picker.getByText(conflictMessage)).toBeVisible();
  expect(data.refreshCurrent).toHaveBeenCalledOnce();
  expect(data.refresh).not.toHaveBeenCalled();
  expect(data.selectContact).toHaveBeenCalledExactlyOnceWith("sam", 3);
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("returns keyboard focus to the contact control after a slow post-save refresh", async () => {
  const { data, user } = setup();
  await user.click(screen.getByRole("button", { name: "Edit application details" }));

  let finishRefresh = () => {};

  data.refresh.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishRefresh = resolve;
      }),
  );
  const trigger = screen.getByRole("button", { name: "Change contact" });
  const close = screen.getByRole("button", { name: "Close" });
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));

  await waitFor(() => expect(data.refresh).toHaveBeenCalledTimes(1));
  expect(trigger).toBeDisabled();
  expect(close).toBeDisabled();
  // Let the closed popover finish restoring focus while refresh still disables the trigger.
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  await act(async () => finishRefresh());

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(trigger).toBeEnabled();
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("keeps Undo and refresh recovery after closing the section and returns focus to its pencil", async () => {
  useRetryTimers();
  const { data, user } = setup();
  data.refresh.mockImplementation(offline);
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  await user.click(screen.getByRole("button", { name: "Change contact" }));
  await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Edit application details" })).toHaveFocus(),
  );
  expect(screen.queryByRole("button", { name: /Change contact/ })).not.toBeInTheDocument();
  const warning = await waitForWithTimers(() =>
    screen.getByRole("alertdialog", { name: savedWarning }),
  );
  data.refresh.mockResolvedValue(undefined);
  await user.click(within(warning).getByRole("button", { name: "Refresh" }));
  expect(data.selectContact).toHaveBeenCalledExactlyOnceWith("sam", 3);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(data.selectContact).toHaveBeenLastCalledWith(null, 4, {
    requireCurrentRevision: true,
  });
});

it.each([
  {
    result: { status: "conflict" },
    closeEditor: false,
    focusTarget: "Change contact",
  },
  {
    result: { status: "invalid", error: "round_ended" },
    closeEditor: true,
    focusTarget: "Edit application details",
  },
] as const)(
  "returns focus to $focusTarget when a failed contact Undo disappears",
  async ({ result, closeEditor, focusTarget }) => {
    const { data, user } = setup();
    await user.click(screen.getByRole("button", { name: "Edit application details" }));
    await user.click(screen.getByRole("button", { name: "Change contact" }));
    await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() => expect(undo).toBeEnabled());
    if (closeEditor) {
      await user.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.getByRole("button", { name: focusTarget })).toHaveFocus());
    }

    data.selectContact.mockResolvedValueOnce(result);
    undo.focus();
    await user.keyboard("{Enter}");

    await waitFor(() => expect(undo).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: focusTarget })).toHaveFocus());
  },
);

it("keeps a nested contact draft and prevents the section from closing underneath it", async () => {
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  const editor = screen.getByRole("group", { name: "Edit application details" });
  const close = within(editor).getByRole("button", { name: "Close" });
  await user.click(screen.getByRole("button", { name: "Change contact" }));
  await user.click(await screen.findByRole("button", { name: "Add contact" }));
  const nested = within(screen.getByRole("dialog", { name: "Add contact" }));
  await user.type(nested.getByRole("textbox", { name: "Name" }), "Unfinished contact");
  expect(close).toBeDisabled();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Add contact" })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("dialog", { name: "Change contact" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Resume contact" })).toHaveFocus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(close);
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  await user.click(screen.getByRole("button", { name: "Change contact" }));
  await user.click(await screen.findByRole("button", { name: "Resume contact" }));
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Unfinished contact");
});

it("prepares a contact change through the section form and commits only on Save", async () => {
  const { data, user } = setup(undefined, "in_preparation");
  expect(screen.queryByRole("button", { name: /Change contact/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  const form = within(await screen.findByRole("form", { name: "Edit application details" }));
  await user.click(await form.findByRole("button", { name: /Applicant contact/ }));
  await user.click(await screen.findByRole("option", { name: /Sam Morgan/ }));
  expect(data.save).not.toHaveBeenCalled();
  expect(data.selectContact).not.toHaveBeenCalled();
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(data.save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: "save_content", contactId: "sam" }),
      3,
    ),
  );
  expect(data.selectContact).not.toHaveBeenCalled();
});

it.each(["withdrawn", "read-only"])("has no details or contact edit control when %s", (mode) => {
  setup("Sam Morgan", mode === "withdrawn" ? "withdrawn" : "ready", mode === "read-only");
  expect(screen.getByText("Sam Morgan")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /Change contact|Edit application details/ }),
  ).not.toBeInTheDocument();
});
