import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Contact, ContactsData } from "../contracts";
import { useContactWork, workTrigger } from "./contact-work";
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
  const { result, target, focusTarget } = setup();
  const elsewhere = addButton("Elsewhere");
  elsewhere.focus();
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());
  await settle();

  expect(elsewhere).toHaveFocus();
  expect(target).not.toHaveFocus();
  expect(focusTarget).not.toHaveBeenCalled();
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

it("takes focus back from the work's own trigger, which a closing menu leaves it on", async () => {
  const { result, target, focusTarget } = setup();
  const trigger = addButton("Trigger");
  trigger.toggleAttribute(Object.keys(workTrigger)[0]!, true);
  trigger.focus();
  act(() => result.current.edit(sam));
  act(() => result.current.closeEditor());

  await waitFor(() => expect(target).toHaveFocus());
  expect(focusTarget).toHaveBeenCalledWith("sam");
});
