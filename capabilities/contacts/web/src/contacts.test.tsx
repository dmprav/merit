import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { Toasts } from "@merit/ui/toast";

import {
  ContactPage as ConnectedPage,
  ContactPicker,
  ContactsDirectory as ConnectedDirectory,
} from "./contacts";
import type { ContactsSource } from "./contracts";
import { contactOptions, contactsOptions } from "./data/queries";
import { useContactsSource } from "./data/source";
import { ContactDrafts } from "./drafts";
import { ContactsMessagesProvider } from "./messages";
import { ContactsProvider } from "./provider";
import { useDirectoryFilters } from "./testing/directory-filters";

const read = vi.fn<ContactsSource["read"]>();
const save = vi.fn<ContactsSource["save"]>();
const readContact = vi.fn<ContactsSource["readContact"]>();
const readApplications = vi.fn();
const source: ContactsSource = {
  scope: (workspaceSlug) => ["grant-work", workspaceSlug],
  applications: (workspaceSlug, contact) => ({
    queryKey: ["grant-work", workspaceSlug, "contacts", contact.id, "applications"],
    read: readApplications,
  }),
  read,
  readContact,
  save,
};

beforeEach(() => {
  read.mockReset();
  save.mockReset();
  readContact.mockReset();
  readApplications.mockReset().mockResolvedValue({ entries: [], nextCursor: null });
});

afterEach(() => vi.useRealTimers());

const ContactsDirectory = (
  props: Pick<
    ComponentProps<typeof ConnectedDirectory>,
    "workspaceSlug" | "contacts" | "renderApplicationLink"
  >,
) => (
  <ConnectedDirectory
    {...props}
    {...useDirectoryFilters()}
    renderContactLink={(contact, children) => (
      <a href={`/contacts/${contact.publicId}`}>{children}</a>
    )}
  />
);

const renderApplicationLink: ComponentProps<typeof ContactsDirectory>["renderApplicationLink"] = (
  item,
  children,
  { tab },
) => <a href={`/applications/${item.publicId}${tab ? `?tab=${tab}` : ""}`}>{children}</a>;

const show = (ui: ReactNode, client = createQueryClient()) => {
  render(
    <QueryClientProvider client={client}>
      <ContactsMessagesProvider>
        <ContactsProvider source={source}>
          <ContactDrafts>{ui}</ContactDrafts>
          <Toasts />
        </ContactsProvider>
      </ContactsMessagesProvider>
    </QueryClientProvider>,
  );
  return client;
};

const sam = (archived = false) => ({
  id: "sam",
  publicId: "k7m2p9x4n6rt",
  name: "Sam Morgan",
  email: "sam@example.test",
  affiliation: "",
  archived,
  revision: 0,
  applicationTitles: [],
});

/** Fake timers that keep running, so a failed refresh can exhaust its quiet retries on demand. */
const useRetryTimers = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};

const showArchived = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Filter" }));
  await user.click(await screen.findByRole("button", { name: /Status/ }));
  await user.click(await screen.findByRole("option", { name: "Archived" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Status/ })).toHaveFocus());
  await user.keyboard("{Escape}");
  // The closing filter popover blocks the page until its exit motion ends.
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
};

it.each([false, true])(
  "retries a failed archive-state change and focuses Add contact when the row disappears (archived: %s)",
  async (archived) => {
    const contact = sam(archived);
    const saved = { ...contact, organizationId: "alder", archived: !archived, revision: 1 };
    const response = { status: "ok" as const, workspaceName: "Alder", contacts: [contact] };
    read.mockResolvedValue(response);
    save.mockResolvedValueOnce({ status: "unavailable" });
    const user = userEvent.setup();
    const client = show(
      <ContactsDirectory
        workspaceSlug="alder"
        contacts={[contact]}
        renderApplicationLink={renderApplicationLink}
      />,
    );
    if (archived) {
      await showArchived(user);
    }
    await user.click(screen.getByRole("button", { name: "Actions for Sam Morgan" }));
    await user.click(
      await screen.findByRole("menuitem", { name: archived ? "Restore" : "Archive" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Actions for Sam Morgan" })).toHaveFocus(),
    );
    expect(screen.getByRole("table", { name: "Contacts" })).toHaveTextContent("Sam Morgan");
    expect(save).toHaveBeenCalledTimes(1);

    read.mockResolvedValue({ ...response, contacts: [saved] });
    save.mockResolvedValueOnce({ status: "ok", contact: saved });
    await user.click(screen.getByRole("button", { name: "Actions for Sam Morgan" }));
    await user.click(
      await screen.findByRole("menuitem", { name: archived ? "Restore" : "Archive" }),
    );

    expect(
      await screen.findByText(archived ? "No archived contacts." : "No active contacts."),
    ).toBeVisible();
    expect(screen.queryByText(/Could not save/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Add contact" })).toHaveFocus());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.lastCall?.[0]).toEqual({
      workspaceSlug: "alder",
      contactId: "sam",
      action: archived ? "restore" : "archive",
      expectedContactRevision: 0,
    });
    client.clear();
  },
);

it("keeps a contact available and links to the review work that prevents archiving", async () => {
  const contact = { ...sam(), applicationTitles: ["Workshop Saturdays"] };
  read.mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [contact] });
  save.mockResolvedValueOnce({
    status: "invalid",
    error: "outstanding_requests",
    outstanding: [{ publicId: "workshop", title: "Workshop Saturdays" }],
  });
  const user = userEvent.setup();
  const client = show(
    <ContactsDirectory
      workspaceSlug="alder"
      contacts={[contact]}
      renderApplicationLink={renderApplicationLink}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Actions for Sam Morgan" }));
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));

  expect(
    await screen.findByText(
      "Resolve these outstanding review requests before archiving this contact:",
    ),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toHaveAttribute(
    "href",
    "/applications/workshop?tab=reviews",
  );
  expect(screen.getByRole("table", { name: "Contacts" })).toHaveTextContent("Sam Morgan");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Actions for Sam Morgan" })).toHaveFocus(),
  );
  expect(save).toHaveBeenCalledOnce();
  client.clear();
});

it.each([
  ["conflict", false],
  ["ok", false],
  ["conflict", true],
  ["ok", true],
] as const)(
  "preserves a %s result when refresh fails and retries only the read (archived: %s)",
  async (status, archived) => {
    const contact = sam(archived);
    const user = useRetryTimers();
    const response = { status: "ok" as const, workspaceName: "Alder", contacts: [contact] };
    read.mockResolvedValue(response);
    save.mockImplementation(async () => {
      read.mockRejectedValue(new Error("Offline"));
      return status === "conflict"
        ? { status }
        : {
            status,
            contact: { ...contact, organizationId: "alder", archived: !archived, revision: 1 },
          };
    });
    const client = show(
      <ContactsDirectory
        workspaceSlug="alder"
        contacts={[contact]}
        renderApplicationLink={renderApplicationLink}
      />,
    );

    if (archived) {
      await showArchived(user);
    }
    await user.click(await screen.findByRole("button", { name: "Actions for Sam Morgan" }));
    await user.click(
      await screen.findByRole("menuitem", { name: archived ? "Restore" : "Archive" }),
    );

    const warningName =
      status === "conflict"
        ? "The latest contacts could not be loaded."
        : "Saved, but the latest contacts could not be loaded.";
    const warning = await waitForWithTimers(() =>
      screen.getByRole("alertdialog", { name: warningName }),
    );
    if (status === "conflict") {
      expect(screen.getByText(/This contact changed/)).toBeVisible();
    }

    read.mockClear().mockResolvedValue(response);
    await user.click(within(warning).getByRole("button", { name: "Refresh" }));

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: warningName })).not.toBeInTheDocument(),
    );
    expect(read).toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.lastCall?.[0]).toEqual({
      workspaceSlug: "alder",
      contactId: "sam",
      action: archived ? "restore" : "archive",
      expectedContactRevision: 0,
    });
    if (status === "conflict") {
      expect(screen.getByText(/This contact changed/)).toBeVisible();
    }
    client.clear();
  },
);

it("clears a committed contact draft, restores focus, and retries a failed refresh without saving again", async () => {
  const contact = { ...sam(), revision: 2 };
  const saved = { ...contact, organizationId: "alder", name: "Sam Taylor", revision: 3 };
  const response = { status: "ok" as const, workspaceName: "Alder", contacts: [contact] };
  read.mockResolvedValue(response);
  save.mockImplementation(async () => {
    read.mockRejectedValue(new Error("Offline"));
    return { status: "ok", contact: saved };
  });
  const user = useRetryTimers();
  const client = show(
    <ContactsDirectory
      workspaceSlug="alder"
      contacts={[contact]}
      renderApplicationLink={renderApplicationLink}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Actions for Sam Morgan" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit contact details" }));
  await user.clear(screen.getByRole("textbox", { name: "Name" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam Taylor");
  await user.click(await screen.findByRole("button", { name: "Save contact" }));

  const warning = await waitForWithTimers(() =>
    screen.getByRole("alertdialog", {
      name: "Saved, but the latest contacts could not be loaded.",
    }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Actions for Sam Taylor" })).toHaveFocus(),
  );
  expect(client.getQueryData(contactsOptions("alder", source).queryKey)).toMatchObject({
    contacts: [saved],
  });

  read.mockResolvedValue({ ...response, contacts: [saved] });
  await user.click(within(warning).getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("alertdialog", {
        name: "Saved, but the latest contacts could not be loaded.",
      }),
    ).not.toBeInTheDocument(),
  );
  expect(save).toHaveBeenCalledOnce();

  await user.click(await screen.findByRole("button", { name: "Actions for Sam Taylor" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit contact details" }));
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Sam Taylor");
  client.clear();
});

it("keeps the parent picker protected while creating a contact and releases it on cancel or save", async () => {
  const user = userEvent.setup();
  const onEditorOpenChange = vi.fn();
  const onChange = vi.fn();
  read.mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [] });
  save.mockResolvedValue({
    status: "ok",
    contact: {
      id: "leah",
      publicId: "m7m2p9x4n6rt",
      organizationId: "alder",
      name: "Leah Martin",
      email: "leah@example.test",
      affiliation: "",
      archived: false,
      revision: 0,
    },
  });
  show(
    <ContactPicker
      direct
      workspaceSlug="alder"
      value={null}
      label="Applicant contact"
      onChange={onChange}
      onEditorOpenChange={onEditorOpenChange}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Add contact" }));

  expect(onEditorOpenChange).toHaveBeenLastCalledWith(true);

  await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Close" }));

  expect(onEditorOpenChange).toHaveBeenLastCalledWith(false);

  await user.click(await screen.findByRole("button", { name: "Add contact" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add contact" }));
  await user.click(dialog.getByRole("button", { name: "Save contact" }));

  expect(onEditorOpenChange).toHaveBeenLastCalledWith(true);
  expect(screen.getByRole("dialog", { name: "Add contact" })).toBeVisible();

  await user.type(dialog.getByRole("textbox", { name: "Name" }), "Leah Martin");
  await user.type(dialog.getByRole("textbox", { name: "Email" }), "leah@example.test");
  await user.click(dialog.getByRole("button", { name: "Save contact" }));

  await waitFor(() => expect(onChange).toHaveBeenCalledWith("leah"));
  expect(save.mock.lastCall?.[0]).toEqual({
    workspaceSlug: "alder",
    contactId: expect.any(String) as unknown,
    action: "create",
    details: { name: "Leah Martin", email: "leah@example.test", affiliation: "" },
  });
  expect(onEditorOpenChange).toHaveBeenLastCalledWith(false);
});

it("retains invalid contact drafts across close and reload, then discards explicitly", async () => {
  read.mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [] });
  const page = (
    <ContactDrafts scope="contact-draft-test">
      <ContactsDirectory
        workspaceSlug="alder"
        contacts={[]}
        renderApplicationLink={renderApplicationLink}
      />
    </ContactDrafts>
  );

  const user = userEvent.setup();

  const mountPage = () =>
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ContactsMessagesProvider>
          <ContactsProvider source={source}>{page}</ContactsProvider>
        </ContactsMessagesProvider>
      </QueryClientProvider>,
    );

  const first = mountPage();
  await user.click(await screen.findByRole("button", { name: "Add contact" }));
  await user.type(screen.getByRole("textbox", { name: "Email" }), "unfinished@");
  await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Close" }));

  expect(await screen.findByRole("button", { name: "Resume contact" })).toBeVisible();

  first.unmount();
  mountPage();
  await user.click(await screen.findByRole("button", { name: "Resume contact" }));

  expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("unfinished@");

  await user.click(await screen.findByRole("button", { name: "Discard draft" }));
  await user.click(await screen.findByRole("button", { name: "Add contact" }));

  expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("");
});

it("resumes an edited contact from its row and blocks dismissal while it saves", async () => {
  const contact = { ...sam(), id: "contact-test", name: "Sam", email: "", revision: 4 };
  read.mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [contact] });
  let resolve!: (value: Awaited<ReturnType<ContactsSource["save"]>>) => void;
  save.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const user = userEvent.setup();
  show(
    <ContactsDirectory
      workspaceSlug="alder"
      contacts={[contact]}
      renderApplicationLink={renderApplicationLink}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Actions for Sam" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit contact details" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), " Taylor");
  await user.keyboard("{Escape}");
  const actions = await screen.findByRole("button", { name: "Actions for Sam" });
  expect(actions).toHaveAttribute("data-draft", "true");
  expect(actions).toHaveAccessibleDescription("Resume editing");
  expect(document.querySelectorAll("[data-draft]")).toHaveLength(1);
  await waitFor(() => expect(actions).toHaveFocus());
  await user.click(actions);
  await user.click(await screen.findByRole("menuitem", { name: "Resume editing" }));
  await user.click(await screen.findByRole("button", { name: "Save contact" }));

  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Saving contact…" })).toBeDisabled(),
  );

  await user.keyboard("{Escape}");

  expect(screen.getByRole("dialog")).toBeVisible();
  expect(save.mock.lastCall?.[0]).toEqual(
    expect.objectContaining({
      action: "update",
      contactId: "contact-test",
      details: { name: "Sam Taylor" },
    }),
  );

  resolve({ status: "unavailable" });

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Sam Taylor");
});

/** The contact page as the route renders it: the contact is read, and saving refreshes that read. */
const ContactRoute = () => {
  const { data } = useQuery(contactOptions("alder", "k7m2p9x4n6rt", useContactsSource()));
  return data?.status === "ok" ? (
    <ConnectedPage
      workspaceSlug="alder"
      contact={data.contact}
      renderApplicationLink={renderApplicationLink}
    />
  ) : null;
};

/** The contact as the page reads it; later reads see `current`. */
const showContactPage = (contact = sam()) => {
  const current = { ...contact };
  readContact.mockImplementation(async () => ({ status: "ok", contact: current }));
  read.mockImplementation(async () => ({
    status: "ok",
    workspaceName: "Alder",
    contacts: [current],
  }));
  show(<ContactRoute />);
  return (changes: Partial<typeof contact>) => Object.assign(current, changes);
};

const openActions = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
};

it("edits a contact on its page, updates the page in place and returns focus to the actions", async () => {
  const change = showContactPage();
  const user = userEvent.setup();
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Edit contact details" }));
  await user.clear(screen.getByRole("textbox", { name: "Name" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam Taylor");
  save.mockImplementation(async () => {
    change({ name: "Sam Taylor", revision: 1 });
    return { status: "ok", contact: { ...sam(), organizationId: "alder", name: "Sam Taylor" } };
  });
  await user.click(screen.getByRole("button", { name: "Save contact" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Sam Taylor" })).toBeVisible();
  expect(save.mock.lastCall?.[0]).toMatchObject({
    contactId: "sam",
    action: "update",
    details: { name: "Sam Taylor" },
  });
  expect(await screen.findByText("Saved")).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Actions for Sam Taylor" })).toHaveFocus(),
  );
});

it("returns focus to the actions when the editor closes and resumes the saved draft", async () => {
  showContactPage();
  const user = userEvent.setup();
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Edit contact details" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), " Jr");
  await user.keyboard("{Escape}");

  const actions = await screen.findByRole("button", { name: "Actions for Sam Morgan" });
  expect(actions).toHaveAttribute("data-draft", "true");
  expect(actions).toHaveAccessibleDescription("Resume editing");
  await waitFor(() => expect(actions).toHaveFocus());
  await user.click(actions);
  await user.click(await screen.findByRole("menuitem", { name: "Resume editing" }));

  expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Sam Morgan Jr");
});

it("archives and restores a contact from its page with the last-read revision, staying on the page", async () => {
  const change = showContactPage();
  const user = userEvent.setup();
  save.mockImplementation(async () => {
    change({ archived: true, revision: 1 });
    return { status: "ok", contact: { ...sam(true), organizationId: "alder", revision: 1 } };
  });
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

  expect(await screen.findByText("Archived")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Sam Morgan" })).toBeVisible();
  expect(await screen.findByText("Saved")).toBeVisible();
  expect(save.mock.lastCall?.[0]).toEqual({
    workspaceSlug: "alder",
    contactId: "sam",
    action: "archive",
    expectedContactRevision: 0,
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Actions for Sam Morgan" })).toHaveFocus(),
  );

  save.mockImplementation(async () => {
    change({ archived: false, revision: 2 });
    return { status: "ok", contact: { ...sam(), organizationId: "alder", revision: 2 } };
  });
  await user.click(screen.getByRole("button", { name: "Actions for Sam Morgan" }));
  await user.click(await screen.findByRole("menuitem", { name: "Restore" }));

  await waitFor(() => expect(screen.queryByText("Archived")).not.toBeInTheDocument());
  expect(save.mock.lastCall?.[0]).toMatchObject({ action: "restore", expectedContactRevision: 1 });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Actions for Sam Morgan" })).toHaveFocus(),
  );
});

it("returns focus to the actions once saving ends, even when the disabled button lost it", async () => {
  const change = showContactPage();
  let finish!: () => void;
  save.mockImplementation(
    () =>
      new Promise((done) => {
        finish = () => {
          change({ archived: true, revision: 1 });
          done({ status: "ok", contact: { ...sam(true), organizationId: "alder", revision: 1 } });
        };
      }),
  );
  const user = userEvent.setup();
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const actions = await screen.findByRole("button", { name: "Actions for Sam Morgan" });
  await waitFor(() => expect(actions).toBeDisabled());

  // A disabled button loses focus in a browser; jsdom leaves it, so drop it explicitly.
  (document.activeElement as HTMLElement).blur();
  expect(document.body).toHaveFocus();
  finish();

  expect(await screen.findByText("Archived")).toBeVisible();
  await waitFor(() => expect(actions).toHaveFocus());
});

it("links the review work that blocks archiving from the contact's page", async () => {
  showContactPage();
  save.mockResolvedValueOnce({
    status: "invalid",
    error: "outstanding_requests",
    outstanding: [{ publicId: "workshop", title: "Workshop Saturdays" }],
  });
  const user = userEvent.setup();
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

  expect(
    await screen.findByText(
      "Resolve these outstanding review requests before archiving this contact:",
    ),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Workshop Saturdays" })).toHaveAttribute(
    "href",
    "/applications/workshop?tab=reviews",
  );
  expect(screen.queryByText("Archived")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Actions for Sam Morgan" })).toHaveFocus(),
  );
});

it("shows the conflict alert and refreshes the contact when another change got there first", async () => {
  const change = showContactPage();
  save.mockImplementation(async () => {
    change({ name: "Sam Taylor", revision: 1 });
    return { status: "conflict" };
  });
  const user = userEvent.setup();
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("This contact changed.");
  expect(await screen.findByRole("heading", { level: 1, name: "Sam Taylor" })).toBeVisible();
  expect(screen.queryByText("Archived")).not.toBeInTheDocument();
});

it("shows the error alert when archiving from the page fails", async () => {
  showContactPage();
  save.mockResolvedValueOnce({ status: "unavailable" });
  const user = userEvent.setup();
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save.");
});

it("refreshes the applications list when the contact is saved", async () => {
  showContactPage();
  readApplications.mockResolvedValue({
    entries: [
      {
        publicId: "k7m2p9x4n6rt",
        title: "Community programme",
        roundTitle: "Community grants 2025",
        relationships: ["applicant_contact"],
      },
    ],
    nextCursor: null,
  });
  save.mockResolvedValueOnce({ status: "ok", contact: { ...sam(true), organizationId: "alder" } });
  const user = userEvent.setup();
  expect(await screen.findByRole("link", { name: /Community programme/ })).toBeVisible();
  const reads = readApplications.mock.calls.length;
  await openActions(user, "Sam Morgan");
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

  await waitFor(() => expect(readApplications.mock.calls.length).toBeGreaterThan(reads));
});
