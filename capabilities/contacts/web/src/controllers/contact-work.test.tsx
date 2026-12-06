import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Contact, ContactsData } from "../contracts";
import { useContactWork } from "./contact-work";
import { ContactDraftProvider } from "./drafts";

const sam: Contact = {
  id: "sam",
  publicId: "k7m2p9x4n6rt",
  name: "Sam Morgan",
  email: "sam@example.test",
  affiliation: "",
  archived: false,
  revision: 0,
};

const buttons: HTMLButtonElement[] = [];

const addButton = (label: string) => {
  const button = document.createElement("button");
  button.textContent = label;
  document.body.append(button);
  buttons.push(button);
  return button;
};

beforeEach(() => {
  buttons.length = 0;
});
afterEach(() => buttons.forEach((button) => button.remove()));

const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));

/** Long enough for a requested focus restore to have run, were it going to. */
const settle = async () => {
  await act(async () => {
    await frame();
    await frame();
  });
};

const setup = (data: Partial<ContactsData> = {}) => {
  const target = addButton("Actions");
  const focusTarget = vi.fn<(contactId: string | null) => HTMLElement | null>(() => target);
  const full: ContactsData = {
    contacts: [sam],
    readFailed: false,
    save: vi.fn().mockResolvedValue({ status: "ok", contact: { ...sam, archived: true } }),
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
    ...data,
  };
  const hook = renderHook(
    () => useContactWork({ workspaceSlug: "alder", data: full, focusTarget }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ContactDraftProvider>{children}</ContactDraftProvider>
      ),
    },
  );
  return { ...hook, target, focusTarget, data: full };
};

/** Like `setup`, with the contact's own control and a second one standing in for Add contact. */
const setupWithOther = () => {
  const other = addButton("Add contact");
  const hook = setup();
  hook.focusTarget.mockImplementation((contactId) => (contactId ? hook.target : other));
  return { ...hook, other };
};

it("returns focus to the edited contact's target when the editor closes with focus on the page body", async () => {
  const { result, target, focusTarget } = setup();
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());

  await waitFor(() => expect(target).toHaveFocus());
  expect(focusTarget).toHaveBeenCalledWith("sam");
});

it("returns focus once a saved contact has refreshed, and not before", async () => {
  let finishRefresh!: () => void;
  const { result, target } = setup({
    refresh: vi.fn(
      () =>
        new Promise<void>((done) => {
          finishRefresh = done;
        }),
    ),
  });
  act(() => result.current.edit(sam));
  act(() => result.current.saved());
  await settle();

  expect(target).not.toHaveFocus();

  await act(async () => finishRefresh());

  await waitFor(() => expect(target).toHaveFocus());
});

it("asks for the contact's own target after a failed archive and for no contact after a committed one", async () => {
  const save = vi
    .fn<ContactsData["save"]>()
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "ok", contact: { ...sam, organizationId: "alder" } });
  const { result, focusTarget, target } = setup({ save });

  await act(async () => result.current.archive(sam));
  await waitFor(() => expect(focusTarget).toHaveBeenLastCalledWith("sam"));
  target.blur();

  await act(async () => result.current.archive(sam));
  await waitFor(() => expect(focusTarget).toHaveBeenLastCalledWith(null));
});

it("waits for a refresh in flight before taking focus back", async () => {
  let finishRefresh!: () => void;
  const { result, target } = setup({
    refresh: vi.fn(
      () =>
        new Promise<void>((done) => {
          finishRefresh = done;
        }),
    ),
  });
  act(() => void result.current.outcomes.retryRefresh());
  await waitFor(() => expect(result.current.saving).toBe(true));
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());
  await settle();

  expect(target).not.toHaveFocus();

  await act(async () => finishRefresh());

  await waitFor(() => expect(target).toHaveFocus());
});

it("leaves focus where a person moved it instead of taking it back", async () => {
  const { result, target } = setup();
  const elsewhere = addButton("Elsewhere");
  elsewhere.focus();
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());
  await settle();

  expect(elsewhere).toHaveFocus();
  expect(target).not.toHaveFocus();
});

it("takes focus back from a control that was disabled while saving", async () => {
  const { result, target, focusTarget } = setup();
  const disabled = addButton("Disabled");
  disabled.focus();
  disabled.disabled = true;
  expect(disabled).toHaveFocus();
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());

  await waitFor(() => expect(target).toHaveFocus());
  expect(focusTarget).toHaveBeenCalledWith("sam");
});

it("takes focus back from the control the work started from, where a closing menu leaves it", async () => {
  const { result, target, other, focusTarget } = setupWithOther();
  target.focus();

  await act(async () => result.current.archive(sam));

  await waitFor(() => expect(other).toHaveFocus());
  expect(focusTarget).toHaveBeenCalledWith("sam");
  expect(focusTarget).toHaveBeenLastCalledWith(null);
});

it("leaves focus on another contact control a person moved to during the work", async () => {
  const { result, target, other } = setupWithOther();
  act(() => result.current.edit(sam));
  other.focus();
  act(() => result.current.closeEditor());
  await settle();

  expect(other).toHaveFocus();
  expect(target).not.toHaveFocus();
});

/** A surface on the page that is not this work's: a filter popover, another menu, a sheet or a toast. */
const surface = (attributes: Record<string, string>) => {
  const element = document.createElement("div");
  Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
  const input = document.createElement("input");
  element.append(input);
  document.body.append(element);
  return { element, input };
};

it.each([{ role: "dialog" }, { role: "menu" }, { role: "alertdialog" }])(
  "leaves focus inside an unrelated open $role",
  async (attributes) => {
    const { result, target } = setup();
    const { element, input } = surface(attributes);
    input.focus();
    act(() => result.current.edit(sam));
    act(() => result.current.closeEditor());
    await settle();

    expect(input).toHaveFocus();
    expect(target).not.toHaveFocus();
    element.remove();
  },
);

it("takes focus back from a menu or dialog that is closing", async () => {
  const { result, target } = setup();
  const { element, input } = surface({ role: "menu", "data-exiting": "" });
  input.focus();
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());

  await waitFor(() => expect(target).toHaveFocus());
  element.remove();
});
