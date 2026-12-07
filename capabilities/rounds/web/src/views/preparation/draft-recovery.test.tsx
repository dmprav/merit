import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode, type SetStateAction } from "react";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import type { PreparationData } from "../../contracts/preparation";
import { DraftContext } from "../../controllers/preparation/drafts";
import {
  preparationDraft,
  type PreparationDraft,
} from "../../controllers/preparation/preparation-state";
import { useRoundPreparation } from "../../controllers/preparation/use-round-preparation";
import { makePreparationRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { RoundPreparation } from "./preparation-content";

const round = makePreparationRound({
  title: "Saved round",
  purpose: "Saved purpose",
});
const recovered = {
  ...preparationDraft("purpose", round, 1),
  value: { purpose: "Unfinished purpose" },
};

const dataFixture = (): PreparationData => ({
  draftKey: "round",
  state: { revision: 2, budgetHistory: [], managers: [] },
  save: vi.fn().mockResolvedValue({ status: "ok", revision: 3 }),
  delete: vi.fn().mockResolvedValue({ status: "ok" }),
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshCurrent: vi.fn().mockResolvedValue(undefined),
});

const show = (managers: PreparationData["state"]["managers"] = []) => {
  const data = dataFixture();
  data.state.managers = managers;
  const client = createQueryClient();
  const setEdit =
    vi.fn<(key: string, value: SetStateAction<PreparationDraft | undefined>) => void>();

  let stored: Record<string, PreparationDraft | undefined> = {};
  let current = round;

  const page = (ready: boolean) => (
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <DraftContext
          value={{
            ready,
            drafts: stored,
            setDraft: setEdit,
          }}
        >
          <RoundPreparation round={current} session={{ data, onDeleted: vi.fn() }}>
            {(content) => (
              <>
                <h1>{content.title}</h1>
                {content.actions}
                {content.feedback}
                {content.overview}
                {content.properties}
              </>
            )}
          </RoundPreparation>
        </DraftContext>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>
  );

  const view = render(page(false));

  const publish = (edits: typeof stored) => {
    stored = edits;
    view.rerender(page(true));
  };

  setEdit.mockImplementation((key, next) => {
    publish({ ...stored, [key]: typeof next === "function" ? next(stored[key]) : next });
  });
  return {
    data,
    setEdit,
    recover: (draft: PreparationDraft = recovered) =>
      publish({ [`round/${draft.section}`]: draft }),
    clear: () => publish({}),
    endRound: () => {
      current = { ...current, endedAt: "2027-02-01T10:00:00.000Z" };
      publish(stored);
    },
  };
};

it("keeps an open draft visible and discardable when another manager ends the round", async () => {
  const user = userEvent.setup();
  const { endRound, recover } = show();
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  recover();
  await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");

  endRound();

  const retained = within(screen.getByRole("region", { name: "Unsaved round changes" }));
  expect(retained.getByText("Unfinished purpose")).toBeVisible();
  expect(screen.getByText("Saved purpose")).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit criteria" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  await user.click(retained.getByRole("button", { name: "Copy draft" }));
  expect(copy).toHaveBeenCalledWith("Unfinished purpose");
  await user.click(retained.getByRole("button", { name: "Discard draft" }));
  expect(screen.queryByText("Unfinished purpose")).not.toBeInTheDocument();
  expect(screen.getByText("Saved round")).toHaveFocus();
  endRound();
  expect(screen.queryByRole("region", { name: "Unsaved round changes" })).not.toBeInTheDocument();
});

it.each<{ draft: PreparationDraft; text: string }>([
  {
    draft: {
      ...preparationDraft("criteria", round, 1),
      value: {
        criteria: [
          {
            key: "criterion-participation",
            id: "00000000-0000-4000-8000-000000000001",
            title: "Local participation",
            description: "Include residents in planning",
          },
          {
            key: "criterion-delivery",
            id: "00000000-0000-4000-8000-000000000002",
            title: "Feasible delivery",
            description: "",
          },
        ],
      },
    },
    text: "Local participation\nInclude residents in planning\n\nFeasible delivery",
  },
  {
    draft: {
      ...preparationDraft("budget", round, 1),
      value: { amount: "3500", reason: "Allow for travel costs" },
    },
    text: "3500\n\nAllow for travel costs",
  },
  {
    draft: { ...preparationDraft("meetingDate", round, 1), value: { meetingDate: "2027-03-02" } },
    text: "2027-03-02",
  },
  {
    draft: { ...preparationDraft("manager", round, 1), value: { userId: "dana" } },
    text: "dana@example.test",
  },
])("copies the retained $draft.section draft after the round ends", async ({ draft, text }) => {
  const user = userEvent.setup();
  const { endRound, recover } = show([{ userId: "dana", name: null, email: "dana@example.test" }]);
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  recover(draft);
  endRound();

  const retained = within(screen.getByRole("region", { name: "Unsaved round changes" }));
  await user.click(retained.getByRole("button", { name: "Copy draft" }));
  expect(copy).toHaveBeenCalledWith(text);
});

it("shows the ended-round refusal beside the retained writing before the page refreshes", async () => {
  const user = userEvent.setup();
  const { data, recover } = show();
  vi.mocked(data.save).mockResolvedValue({ status: "invalid", error: "round_ended" });
  recover();
  await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));

  const retained = within(await screen.findByRole("region", { name: "Unsaved round changes" }));
  expect(retained.getByText("This funding round has ended.")).toBeVisible();
  expect(retained.getByText("Unfinished purpose")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit criteria" })).not.toBeInTheDocument();
  expect(data.save).toHaveBeenCalledOnce();
});

it("keeps a quick rename that could not be saved because the round ended", async () => {
  const user = userEvent.setup();
  const { data, clear } = show();
  vi.mocked(data.save).mockResolvedValue({ status: "invalid", error: "round_ended" });
  clear();
  await user.click(screen.getByRole("button", { name: "Saved round" }));
  const title = screen.getByRole("textbox", { name: "Edit round name" });
  await user.clear(title);
  await user.type(title, "Unfinished title{Enter}");

  const retained = within(await screen.findByRole("region", { name: "Unsaved round changes" }));
  expect(retained.getByText("Unfinished title")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Saved round" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it("keeps saved round content readable and restores an early-open purpose editor with its original revision", async () => {
  const user = userEvent.setup();
  const { data, setEdit, recover } = show();
  expect(screen.getByRole("heading", { name: "Saved round" })).toBeVisible();
  expect(screen.getByText("Saved purpose")).toBeVisible();
  expect(screen.getByRole("button", { name: "More actions" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  expect(screen.getByRole("group", { name: "Edit purpose" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Purpose" })).toBeVisible();
  expect(screen.getByText("Preparing editor…")).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
  expect(setEdit).not.toHaveBeenCalled();
  recover();
  expect(await screen.findByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  expect(setEdit).not.toHaveBeenCalled();
  expect(data.save).not.toHaveBeenCalled();
});

it("closes an open purpose editor when the shared draft is cleared in another tab", async () => {
  const user = userEvent.setup();
  const { setEdit, recover, clear } = show();
  recover();
  await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");
  clear();
  expect(screen.queryByRole("textbox", { name: "Purpose" })).not.toBeInTheDocument();
  expect(setEdit).not.toHaveBeenCalled();
});

it("keeps the budget dialog title and close control while recovery is pending", async () => {
  const user = userEvent.setup();
  const { setEdit, recover } = show();
  await user.click(screen.getByRole("button", { name: /^Edit budget:/ }));
  const dialog = screen.getByRole("dialog", { name: "Edit budget" });
  expect(within(dialog).getByText("Preparing editor…")).toBeVisible();
  expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
  recover();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(setEdit).not.toHaveBeenCalled();
});

it("cancels an inline opening without initializing or discarding the recovered draft", async () => {
  const user = userEvent.setup();
  const { setEdit, recover } = show();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  await user.keyboard("{Escape}");
  recover();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByText("Saved purpose")).toBeVisible();
  expect(setEdit).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");
});

const renderController = () => {
  const data = dataFixture();
  const setEdit = vi.fn();
  const client = createQueryClient();
  const store = {
    ready: false,
    drafts: {} as Record<string, PreparationDraft | undefined>,
    setDraft: setEdit,
  };
  const hook = renderHook(
    () => useRoundPreparation({ round, data, onDeleted: vi.fn(), onRestoreFocus: vi.fn() }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <DraftContext value={{ ...store }}>{children}</DraftContext>
        </QueryClientProvider>
      ),
    },
  );

  const ready = () => {
    store.ready = true;
    hook.rerender();
  };

  return { ...hook, data, setEdit, ready };
};

it("reports quick writes as busy until the round store is ready", async () => {
  const { result, data, setEdit } = renderController();

  await act(async () => {
    expect(await result.current.renameRound("Changed title")).toEqual({ status: "busy" });
    expect(await result.current.changeMeetingDate("2027-03-02")).toEqual({ status: "busy" });
    expect(await result.current.assignManager("manager")).toEqual({ status: "busy" });
  });
  expect(data.save).not.toHaveBeenCalled();
  expect(setEdit).not.toHaveBeenCalled();
});

it("defers deletion until the round store is ready, then deletes at the current revision", async () => {
  const { result, data, setEdit, ready } = renderController();
  act(() => result.current.setDeleting(true));
  await act(() => result.current.confirmDelete());

  expect(data.delete).not.toHaveBeenCalled();
  expect(setEdit).not.toHaveBeenCalled();

  ready();
  await act(() => result.current.confirmDelete());

  expect(data.delete).toHaveBeenCalledOnce();
  expect(vi.mocked(data.delete).mock.calls[0]?.[0]).toBe(2);
  expect(setEdit).toHaveBeenCalledWith("round/purpose", undefined);
});

const statefulDraftWrapper =
  (
    client: ReturnType<typeof createQueryClient>,
    initialEdits: Record<string, PreparationDraft | undefined>,
  ) =>
  ({ children }: { children: ReactNode }) => {
    const [edits, setEdits] = useState(initialEdits);

    const setEdit = (draftKey: string, next: SetStateAction<PreparationDraft | undefined>) => {
      setEdits((current) => ({
        ...current,
        [draftKey]: typeof next === "function" ? next(current[draftKey]) : next,
      }));
    };

    return (
      <QueryClientProvider client={client}>
        <DraftContext
          value={{
            ready: true,
            drafts: edits,
            setDraft: setEdit,
          }}
        >
          {children}
        </DraftContext>
      </QueryClientProvider>
    );
  };

it("blocks saving or rebasing an untouched stale purpose draft over a newer saved value", async () => {
  const staleDraft = preparationDraft("purpose", round, 1);
  const updatedRound = { ...round, purpose: "Updated elsewhere" };
  const data = dataFixture();

  const { result } = renderHook(
    () =>
      useRoundPreparation({
        round: updatedRound,
        data,
        onDeleted: vi.fn(),
        onRestoreFocus: vi.fn(),
      }),
    {
      wrapper: statefulDraftWrapper(createQueryClient(), { "round/purpose": staleDraft }),
    },
  );

  await act(async () => {
    expect(await result.current.saveDraft(staleDraft)).toBeNull();
  });

  expect(data.save).not.toHaveBeenCalled();
  expect(result.current.draftFor("purpose")).toEqual(staleDraft);
});

it.each([false, true])(
  "clears only the submitted revision after a delayed save (another edit: %s)",
  async (changed) => {
    const editedDraft = recovered;
    let resolveSave: ((value: { status: "ok"; revision: number }) => void) | undefined;
    const data: PreparationData = {
      ...dataFixture(),
      save: vi.fn(
        () =>
          new Promise<{ status: "ok"; revision: number }>((resolve) => {
            resolveSave = resolve;
          }),
      ),
    };

    const { result } = renderHook(
      () => useRoundPreparation({ round, data, onDeleted: vi.fn(), onRestoreFocus: vi.fn() }),
      {
        wrapper: statefulDraftWrapper(createQueryClient(), { "round/purpose": editedDraft }),
      },
    );

    let savePromise: Promise<unknown> | undefined;
    act(() => {
      savePromise = result.current.saveDraft(editedDraft);
    });
    await waitFor(() => expect(data.save).toHaveBeenCalledOnce());
    expect(result.current.pending).toBe(true);

    act(() => result.current.discard("purpose"));
    expect(result.current.draftFor("purpose")?.value).toEqual(editedDraft.value);

    const later = { ...editedDraft, value: { purpose: "Keep writing entered during the save" } };
    if (changed) {
      act(() => result.current.updateDraft(later));
    }
    await act(async () => {
      resolveSave?.({ status: "ok", revision: 3 });
      await savePromise;
    });
    expect(result.current.draftFor("purpose")).toEqual(changed ? later : undefined);
  },
);

it("sends requireCurrentRevision on Undo while keeping ordinary quick saves last-write-wins", async () => {
  const data = dataFixture();
  const { result } = renderHook(
    () => useRoundPreparation({ round, data, onDeleted: vi.fn(), onRestoreFocus: vi.fn() }),
    { wrapper: statefulDraftWrapper(createQueryClient(), {}) },
  );

  await act(async () => {
    expect(await result.current.renameRound("Updated title")).toBeNull();
  });
  expect(data.save).toHaveBeenLastCalledWith(
    { section: "details", title: "Updated title" },
    2,
    undefined,
  );
  expect(result.current.undo?.revision).toBe(3);

  await act(async () => {
    expect(await result.current.undoSave()).toBeNull();
  });
  expect(data.save).toHaveBeenLastCalledWith({ section: "details", title: "Saved round" }, 3, {
    requireCurrentRevision: true,
  });
});

it.each([false, true])(
  "resumes the preserved purpose after a failed save (later peer edit: %s)",
  async (peerEdited) => {
    const user = userEvent.setup();
    const { data, recover, clear } = show();
    let resolve!: (value: { status: "unavailable" }) => void;
    const promise = new Promise<{ status: "unavailable" }>((done) => {
      resolve = done;
    });
    vi.mocked(data.save).mockReturnValue(promise);
    recover();
    await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
    await act(async () => {
      screen.getByRole("button", { name: "Save changes" }).click();
      await vi.waitFor(() => expect(data.save).toHaveBeenCalledOnce());
    });
    clear();
    expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");
    const latestPurpose = peerEdited ? "A later purpose from another tab" : recovered.value.purpose;
    if (peerEdited) {
      recover({ ...recovered, value: { purpose: latestPurpose } });
    }
    await act(async () => resolve({ status: "unavailable" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
    expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue(latestPurpose);
  },
);
