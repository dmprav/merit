import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { afterEach, assert, beforeEach, expect, it, vi } from "vite-plus/test";

import { readDraftStorage, seedDraftStorage } from "@merit/drafts/testing";
import { fromMinorUnits } from "@merit/money";
import { createQueryClient } from "@merit/query";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { Toasts } from "@merit/ui/toast";

import type { PreparationTransport } from "../../contracts/preparation";
import { DraftContext, usePreparationDraftStore } from "../../controllers/preparation/drafts";
import { preparationDraft } from "../../controllers/preparation/preparation-state";
import { createPreparationData } from "../../data/preparation/workspace-data";
import { makePreparationRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { RoundPreparation } from "./preparation-content";
import { RoundDate } from "./round-preparation";

const editRound = vi.fn<PreparationTransport["editRound"]>();
const deleteRound = vi.fn<PreparationTransport["deleteRound"]>();
beforeEach(() => {
  editRound.mockReset();
  deleteRound.mockReset();
});

const round = makePreparationRound({
  title: "Community grants",
  purpose: "Support local activities.",
  meetingDate: "2027-04-15",
  budget: fromMinorUnits(6000000n),
  manager: "",
});

const RoundDrafts = ({ children, scope }: { children: ReactNode; scope?: string }) => {
  const drafts = usePreparationDraftStore(scope);
  return <DraftContext value={drafts.value}>{children}</DraftContext>;
};

const renderPreparation = ({
  client = createQueryClient(),
  repeatActions = false,
  scope,
  current = round,
  revision = 0,
  beside,
}: {
  client?: ReturnType<typeof createQueryClient>;
  repeatActions?: boolean;
  scope?: string;
  current?: typeof round;
  revision?: number;
  beside?: ReactNode;
} = {}) => {
  const data = createPreparationData(
    client,
    {
      workspaceSlug: "alder",
      publicId: "k7m2p9x4n6rt",
      state: {
        revision,
        managers: [{ userId: "dana", name: "Dana Reed", email: "dana@example.test" }],
        budgetHistory: [],
      },
    },
    { editRound, deleteRound, round: { queryKey: ["round"] }, grantWorkScope: ["grantWork"] },
  );

  const page = (currentRevision: number) => (
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <RoundDrafts scope={scope}>
          <RoundPreparation
            round={current}
            session={{
              data: { ...data, state: { ...data.state, revision: currentRevision } },
              onDeleted: vi.fn(),
            }}
          >
            {({ title, actions, feedback, overview, properties }) => (
              <>
                {title}
                {actions}
                {repeatActions && actions}
                {feedback}
                {overview}
                {properties}
              </>
            )}
          </RoundPreparation>
          {beside}
          <Toasts />
        </RoundDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>
  );

  const result = render(page(revision));
  return { ...result, updateRevision: (next: number) => result.rerender(page(next)) };
};

it("only offers Resume for changed drafts and explicitly discards them", async () => {
  renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));

  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();

  await user.click(screen.getByRole("button", { name: "Close" }));

  expect(screen.getByRole("button", { name: "Edit purpose" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  await user.type(screen.getByRole("textbox", { name: "Purpose" }), " New detail.");

  expect(screen.getByRole("button", { name: "Discard changes" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Close" }));
  await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));

  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue(
    `${round.purpose} New detail.`,
  );

  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));

  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue(round.purpose);
});

it("keeps another tab's open editor working when an untouched editor closes", async () => {
  const scope = "two-tabs";
  const first = renderPreparation({ scope });
  const second = renderPreparation({ scope });
  const user = userEvent.setup();
  await user.click(within(first.container).getByRole("button", { name: "Edit purpose" }));
  // The first editor is modal, so the second tab's page is reached without pointer events.
  fireEvent.click(
    within(second.container).getByRole("button", { name: "Edit purpose", hidden: true }),
  );
  await waitFor(() =>
    expect(screen.getAllByRole("textbox", { name: "Purpose", hidden: true })).toHaveLength(2),
  );

  await user.click(screen.getAllByRole("button", { name: "Close", hidden: true }).at(-1)!);
  await waitFor(() =>
    expect(screen.getAllByRole("textbox", { name: "Purpose", hidden: true })).toHaveLength(1),
  );

  const other = screen.getByRole("textbox", { name: "Purpose" });
  await user.type(other, " Still here.");
  expect(other).toHaveValue(`${round.purpose} Still here.`);
  expect(screen.getByRole("button", { name: "Discard changes" })).toBeVisible();
  // The other tab's writing is still saved, not rejected as a conflict with the closed editor.
  await waitFor(async () =>
    expect(JSON.stringify(await readDraftStorage(scope, "rounds"))).toContain("Still here."),
  );
});

it("shows the latest saved purpose after an untouched editor was closed and the page reloaded", async () => {
  const scope = "clean-close-reload";
  const user = userEvent.setup();
  const first = renderPreparation({ scope });
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  await screen.findByRole("textbox", { name: "Purpose" });
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(async () =>
    expect(await readDraftStorage(scope, "rounds")).not.toHaveProperty(
      "alder/k7m2p9x4n6rt/purpose",
    ),
  );
  first.unmount();

  renderPreparation({ scope, current: { ...round, purpose: "Updated elsewhere" }, revision: 1 });
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));

  expect(await screen.findByRole("textbox", { name: "Purpose" })).toHaveValue("Updated elsewhere");
});

afterEach(() => vi.useRealTimers());

/** Fake timers that keep running, so a failed refresh can exhaust its quiet retries on demand. */
const useRetryTimers = () => {
  // Only timeouts are faked, so draft storage keeps its own scheduling.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};

it("does not report a successful save when deletion and its refresh fail", async () => {
  const client = createQueryClient();
  const refresh = vi.spyOn(client, "fetchQuery").mockRejectedValue(new Error("Offline"));
  deleteRound.mockResolvedValue({ status: "conflict" });
  renderPreparation({ client });
  const user = useRetryTimers();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete round" }));
  await user.click(screen.getByRole("button", { name: "Delete round" }));

  await waitFor(() => expect(refresh).toHaveBeenCalled());

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  expect(
    await waitForWithTimers(() =>
      screen.getByRole("alertdialog", { name: "The latest round could not be loaded." }),
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("alertdialog", { name: "Saved, but the latest round could not be loaded." }),
  ).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "More actions" })).toHaveFocus());
});

it("renders one delete confirmation even when actions appear in more than one place", async () => {
  renderPreparation({ repeatActions: true });
  const user = userEvent.setup();
  await user.click(
    screen.getAllByRole("button", { name: "More actions" })[0] ??
      assert.fail('Expected screen.getAllByRole("button", { name: "More actions" })[0]'),
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete round" }));

  expect(screen.getAllByRole("dialog", { name: "Delete this empty round?" })).toHaveLength(1);
});

it("commits a typed date with Enter and sends its exact revision when undoing", async () => {
  editRound
    .mockResolvedValueOnce({ status: "ok", revision: 1 })
    .mockResolvedValueOnce({ status: "conflict" });
  renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Edit committee date:/ }));
  const date = screen.getByRole("textbox", { name: "Committee date" });
  fireEvent.change(date, { target: { value: "2027-04-20" } });
  await user.keyboard("{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(editRound.mock.calls[0]?.[0]?.change).toMatchObject({
    meetingDate: "2027-04-20",
  });

  await user.click(screen.getByRole("button", { name: "Undo" }));

  await waitFor(() => expect(editRound).toHaveBeenCalledTimes(2));
  expect(editRound.mock.calls[1]?.[0]).toMatchObject({
    expectedRevision: 1,
    change: { meetingDate: round.meetingDate },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("changed");
});

it("expires a quick-edit Undo when a newer revision arrives", async () => {
  editRound.mockResolvedValueOnce({ status: "ok", revision: 1 });
  const { updateRevision } = renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Edit committee date:/ }));
  await user.click(screen.getByRole("button", { name: "Friday, 16 April 2027" }));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();
  updateRevision(2);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument(),
  );
  expect(editRound).toHaveBeenCalledOnce();
});

it("keeps a failed calendar choice in the date field for retry", async () => {
  editRound
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "ok", revision: 1 });
  renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Edit committee date:/ }));
  await user.click(screen.getByRole("button", { name: "Friday, 16 April 2027" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t save this round");
  expect(screen.getByRole("textbox", { name: "Committee date" })).toHaveValue("2027-04-16");

  await user.click(screen.getByRole("button", { name: "Save date" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(editRound).toHaveBeenCalledTimes(2);
  expect(editRound.mock.calls.at(-1)?.[0]).toMatchObject({
    expectedRevision: 0,
    change: { meetingDate: "2027-04-16" },
  });
});

it("cancels a typed date through its single dismissal control and restores focus", async () => {
  renderPreparation();
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: /^Edit committee date:/ });
  await user.click(trigger);
  const dialog = within(screen.getByRole("dialog", { name: "Edit committee date" }));
  await user.clear(dialog.getByRole("textbox", { name: "Committee date" }));
  await user.type(dialog.getByRole("textbox", { name: "Committee date" }), "2027-05-20");

  expect(dialog.queryByRole("button", { name: "Close dialog" })).not.toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(trigger).toHaveFocus());
  expect(editRound).not.toHaveBeenCalled();
  await user.click(trigger);
  expect(screen.getByRole("textbox", { name: "Committee date" })).toHaveValue(round.meetingDate);
});

it("returns focus to the section's edit button after its editor saves", async () => {
  editRound.mockResolvedValue({ status: "ok", revision: 1 });
  renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  await user.type(screen.getByRole("textbox", { name: "Purpose" }), " New detail.");
  // A frame may run before React commits the edit button that the save re-enables.
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 0;
  });
  try {
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(editRound).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Purpose" })).not.toBeInTheDocument(),
    );
  } finally {
    frame.mockRestore();
  }

  await waitFor(() => expect(screen.getByRole("button", { name: "Edit purpose" })).toHaveFocus());
});

it("leaves focus where the person moved it while a section save was pending", async () => {
  renderPreparation({ beside: <button type="button">Reference material</button> });
  let finish!: (value: { status: "ok"; revision: number }) => void;
  editRound.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  await user.type(screen.getByRole("textbox", { name: "Purpose" }), " New detail.");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(editRound).toHaveBeenCalled());

  // While the save is pending, the person moves on to material outside the editor.
  const elsewhere = screen.getByRole("button", { name: "Reference material" });
  await user.click(elsewhere);
  expect(elsewhere).toHaveFocus();

  await act(async () => finish({ status: "ok", revision: 1 }));
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Purpose" })).not.toBeInTheDocument(),
  );
  // Let the scheduled focus restoration frame run.
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  expect(elsewhere).toHaveFocus();
});

it("opens a searchable person picker and keeps failures visible", async () => {
  editRound.mockResolvedValue({ status: "unavailable" });
  renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Assign manager:/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Assign manager" }));
  await user.click(dialog.getByRole("option", { name: /Dana Reed/ }));

  expect(await dialog.findByRole("alert")).toHaveTextContent("We couldn’t save this round");
  expect(dialog.getByRole("textbox", { name: "Search people" })).toBeVisible();

  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: /^Assign manager:/ }));

  expect(screen.getByRole("option", { name: /Dana Reed/ })).toBeVisible();
});

it("keeps the picker open and blocks dismissal while saving", async () => {
  let finish!: (value: { status: "unavailable" }) => void;
  editRound.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  renderPreparation();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Assign manager:/ }));
  await user.click(screen.getByRole("option", { name: /Dana Reed/ }));
  await user.keyboard("{Escape}");

  expect(screen.getByRole("dialog", { name: "Assign manager" })).toBeVisible();
  await user.click(document.body);
  expect(screen.getByRole("dialog", { name: "Assign manager" })).toBeVisible();

  finish({ status: "unavailable" });

  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t save this round");
});

it("recovers a purpose draft, saves only that section, and preserves another draft across reload", async () => {
  const scope = "round-recovery";
  const baseline = preparationDraft("purpose", round, 0).baseline;
  await seedDraftStorage(scope, "rounds", {
    "alder/k7m2p9x4n6rt/purpose": {
      ...preparationDraft("purpose", round, 0),
      value: { purpose: "Unfinished purpose" },
    },
    "alder/k7m2p9x4n6rt/budget": {
      ...preparationDraft("budget", round, 0),
      value: { amount: baseline.amount, reason: "An unfinished explanation" },
    },
  });
  editRound.mockResolvedValue({ status: "ok", revision: 1 });
  const client = createQueryClient();
  vi.spyOn(client, "invalidateQueries").mockRejectedValue(new Error("Offline"));
  const mounted = renderPreparation({ client, scope });
  const user = useRetryTimers();
  await user.click(await screen.findByRole("button", { name: "Continue editing purpose" }));

  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");

  await user.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Purpose" })).not.toBeInTheDocument(),
  );
  expect(editRound.mock.calls[0]?.[0]).toMatchObject({
    expectedRevision: 0,
    change: {
      section: "details",
      purpose: "Unfinished purpose",
    },
  });
  expect(
    await waitForWithTimers(() =>
      screen.getByRole("alertdialog", {
        name: "Saved, but the latest round could not be loaded.",
      }),
    ),
  ).toBeVisible();
  expect(screen.queryByText(/We couldn’t save this round/)).not.toBeInTheDocument();

  const stored = await readDraftStorage(scope, "rounds");

  expect(stored).not.toHaveProperty("alder/k7m2p9x4n6rt/purpose");
  expect(stored).toMatchObject({
    "alder/k7m2p9x4n6rt/budget": {
      revision: 0,
      value: { reason: "An unfinished explanation" },
    },
  });

  mounted.unmount();
  renderPreparation({ client, scope });
  await user.click(await screen.findByRole("button", { name: /^Resume budget:/ }));

  expect(screen.getByRole("textbox", { name: "Reason for change" })).toHaveValue(
    "An unfinished explanation",
  );
});

it("retains a failed form draft and reports a failed conflict read separately", async () => {
  const client = createQueryClient();
  vi.spyOn(client, "fetchQuery").mockRejectedValue(new Error("Offline"));
  editRound.mockResolvedValue({ status: "conflict" });
  renderPreparation({ client });
  const user = useRetryTimers();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  await user.type(screen.getByRole("textbox", { name: "Purpose" }), " Keep this work.");
  await user.click(screen.getByRole("button", { name: "Save changes" }));

  expect(await screen.findByRole("button", { name: "Refresh" })).toBeEnabled();
  expect(
    await waitForWithTimers(() =>
      screen.getByRole("alertdialog", { name: "The latest round could not be loaded." }),
    ),
  ).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue(
    `${round.purpose} Keep this work.`,
  );
});

it.each(["ok", "conflict"] as const)(
  "removes an earlier quick-edit Undo after a form save returns %s",
  async (status) => {
    editRound
      .mockResolvedValueOnce({ status: "ok", revision: 1 })
      .mockResolvedValueOnce(status === "ok" ? { status, revision: 2 } : { status });
    renderPreparation();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Assign manager:/ }));
    await user.click(screen.getByRole("option", { name: /Dana Reed/ }));

    expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Edit purpose" }));
    await user.type(screen.getByRole("textbox", { name: "Purpose" }), " New purpose.");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument(),
    );
  },
);

it("rebases a recovered purpose draft past an unrelated round title change on save", async () => {
  const scope = "round-rebase";
  await seedDraftStorage(scope, "rounds", {
    "alder/k7m2p9x4n6rt/purpose": {
      ...preparationDraft("purpose", round, 0),
      value: { purpose: "My revised purpose" },
    },
  });
  editRound.mockResolvedValue({ status: "ok", revision: 2 });
  const updatedRound = { ...round, title: "Renamed elsewhere" };
  renderPreparation({ scope, current: updatedRound, revision: 1 });

  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Continue editing purpose" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(editRound).toHaveBeenCalledOnce());
  expect(editRound.mock.calls[0]?.[0]).toMatchObject({
    expectedRevision: 1,
    change: { section: "details", purpose: "My revised purpose" },
  });
});

it("saves a conflicting section once against the reviewed revision", async () => {
  const scope = "round-conflict-banner";
  await seedDraftStorage(scope, "rounds", {
    "alder/k7m2p9x4n6rt/purpose": {
      ...preparationDraft("purpose", round, 0),
      value: { purpose: "My conflicting purpose" },
    },
  });
  editRound.mockResolvedValue({ status: "ok", revision: 2 });
  const updatedRound = { ...round, purpose: "Colleague saved purpose" };
  renderPreparation({ scope, current: updatedRound, revision: 1 });

  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Continue editing purpose" }));

  expect(await screen.findByRole("alertdialog", { name: /This round changed/ })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("My conflicting purpose");
  await user.click(screen.getByRole("button", { name: "Save my changes over latest" }));
  await waitFor(() => expect(editRound).toHaveBeenCalledOnce());
  expect(editRound.mock.calls[0]?.[0]).toMatchObject({
    expectedRevision: 1,
    requireCurrentRevision: true,
    change: { section: "details", purpose: "My conflicting purpose" },
  });
});

it("shows criteria as title and description entries under the Assessment criteria section", () => {
  renderPreparation({
    current: makePreparationRound({
      purpose: "Support local activities.",
      criteria: [
        {
          id: "7f9c5a52-6a53-4c8a-9a4e-2d5b0b8a1c01",
          title: "Community need",
          description: "Who it serves.",
        },
        { id: "7f9c5a52-6a53-4c8a-9a4e-2d5b0b8a1c02", title: "Deliverability", description: "" },
      ],
    }),
  });

  const criteria = screen.getByRole("region", { name: "Assessment criteria" });
  expect(within(criteria).queryByRole("heading", { name: "Community need" })).toBeNull();
  const need = within(criteria).getByText("Community need");
  expect(need.closest("dt")).not.toBeNull();
  expect(within(criteria).getByText("Who it serves.").closest("dd")).not.toBeNull();
  expect(within(criteria).getByText("Deliverability").closest("dt")?.nextElementSibling).toBeNull();
});

it("keeps the purpose textbox named while its label is hidden under the section heading", async () => {
  const user = userEvent.setup();
  renderPreparation({ current: makePreparationRound({ purpose: "Support local activities." }) });

  await user.click(screen.getByRole("button", { name: "Edit purpose" }));

  expect(screen.getByRole("textbox", { name: "Purpose" })).toBeVisible();
  expect(screen.getByText("Purpose", { selector: "label" })).toHaveAttribute("data-hidden");
});

it("heads a quick editor's picker with its title while saved drafts load", () => {
  render(
    <GrantmakingMessagesProvider>
      <RoundDate
        preparation={{
          round,
          ready: false,
          editing: "meetingDate",
          pending: false,
          error: null,
          draftFor: () => undefined,
          open: vi.fn(),
          close: vi.fn(),
          registerEditTrigger: vi.fn(),
          changeMeetingDate: vi.fn(),
        }}
      />
    </GrantmakingMessagesProvider>,
  );

  const picker = within(screen.getByRole("dialog", { name: "Edit committee date" }));
  const title = picker.getByRole("heading", { name: "Edit committee date", level: 3 });
  expect(title).toBeVisible();
  // The loading picker is a section of the dialog, so the frame sets the title's level.
  expect(title.closest("[data-section]")).not.toBeNull();
});
