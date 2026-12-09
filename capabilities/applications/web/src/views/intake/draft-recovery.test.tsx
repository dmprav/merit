import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode, type SetStateAction } from "react";
import { expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";
import { Toasts } from "@merit/ui/toast";

import type { IntakeData } from "../../contracts/intake";
import { DraftContext } from "../../controllers/intake/drafts";
import {
  intakeSnapshot,
  newIntakeDraft,
  type IntakeDraft,
} from "../../controllers/intake/intake-state";
import { useApplicationIntake } from "../../controllers/intake/use-application-intake";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ApplicationIntake } from "./intake-content";

vi.mock("@merit/contacts-web/contacts", () => ({ ContactPicker: () => null }));

const application = makeApplication({ title: "Saved application", summary: "Saved staff summary" });
const recovered = {
  ...newIntakeDraft("details", intakeSnapshot(application, null), 1),
  value: { summary: "Unfinished staff summary" },
};

const RetainedDrafts = ({
  ready,
  initial,
  onSet,
  children,
}: {
  ready: boolean;
  initial: Record<string, IntakeDraft>;
  onSet: (key: string, value: SetStateAction<IntakeDraft | undefined>) => void;
  children: ReactNode;
}) => {
  const [changes, setChanges] = useState<Record<string, IntakeDraft | undefined>>({});
  const drafts = Object.fromEntries(
    Object.entries({ ...initial, ...changes }).filter(([, value]) => value !== undefined),
  ) as Record<string, IntakeDraft>;
  return (
    <DraftContext
      value={{
        ready,
        drafts,
        setDraft: (key, value) => {
          onSet(key, value);
          setChanges((current) => ({
            ...current,
            [key]: typeof value === "function" ? value(drafts[key]) : value,
          }));
        },
      }}
    >
      {children}
    </DraftContext>
  );
};

const show = (
  revision = 2,
  draft: IntakeDraft = recovered,
  shown: typeof application = application,
) => {
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision, history: [], workingRevision: null },
    save: vi.fn().mockResolvedValue({ status: "unavailable" }),
    selectContact: vi.fn(),
    refresh: vi.fn(),
    refreshCurrent: vi.fn(),
  };
  const setApplicationEdit = vi.fn();
  const client = createQueryClient();

  const page = (ready: boolean, current = shown) => (
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <RetainedDrafts
          ready={ready}
          initial={ready ? { [`application:${draft.section}`]: draft } : {}}
          onSet={setApplicationEdit}
        >
          <ApplicationIntake
            application={current}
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
                {content.feedback}
                {content.menu.items.map((item) => (
                  <button key={item.id} onClick={() => content.menu.onAction(item.id)}>
                    {item.label}
                  </button>
                ))}
              </>
            )}
          </ApplicationIntake>
          <Toasts />
        </RetainedDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>
  );

  const view = render(page(false));
  return {
    data,
    setApplicationEdit,
    recover: () => view.rerender(page(true)),
    withdraw: () =>
      view.rerender(
        page(true, {
          ...shown,
          withdrawal: {
            withdrawnOn: "2026-11-14",
            reason: "Applicant withdrew.",
            recorder: { userId: "d", name: "Dana", recordedAt: "2026-11-14T10:00:00Z" },
          },
        }),
      ),
  };
};

const original = intakeSnapshot(application, null);
const recoveredContent = {
  ...newIntakeDraft(
    "metadata",
    { ...original, content: { ...original.content, applicant: "Original applicant" } },
    1,
  ),
  value: {
    ...newIntakeDraft("metadata", intakeSnapshot(application, null), 1).value,
    applicant: "Unfinished applicant",
  },
};

it("keeps the application readable while restoring and preserves an early-open editor's recovered conflict baseline", async () => {
  const user = userEvent.setup();
  const { data, setApplicationEdit, recover } = show(2, recoveredContent);
  expect(screen.getByRole("heading", { name: "Saved application" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Edit application details" }));
  expect(screen.getByRole("heading", { name: "Edit application details" })).toBeVisible();
  expect(screen.getByText("Preparing editor…")).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
  expect(setApplicationEdit).not.toHaveBeenCalled();
  recover();
  expect(await screen.findByRole("textbox", { name: "Applicant" })).toHaveValue(
    "Unfinished applicant",
  );
  expect(screen.getByRole("alertdialog", { name: /This application changed/ })).toHaveTextContent(
    "This application changed while you were editing",
  );
  expect(screen.getByRole("button", { name: "Save my changes over latest" })).toBeEnabled();
  expect(setApplicationEdit).not.toHaveBeenCalled();
  expect(data.save).not.toHaveBeenCalled();
});

it("closes an intake editor during restoration without losing or reopening recovered writing", async () => {
  const user = userEvent.setup();
  const { setApplicationEdit, recover } = show();
  await user.click(screen.getByRole("button", { name: "Edit summary" }));
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  await user.keyboard("{Escape}");
  recover();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByText("Saved staff summary")).toBeVisible();
  expect(setApplicationEdit).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Continue editing summary" }));
  expect(screen.getByRole("textbox", { name: "Staff summary" })).toHaveValue(
    "Unfinished staff summary",
  );
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});

it("reaches the retained-draft notice from the pencil after the working revision is gone", async () => {
  const user = userEvent.setup();
  const ready = makeApplication({ title: "Saved application", intakeStatus: "ready" });
  const { recover } = show(2, recoveredContent, ready);
  recover();
  expect(screen.getByText("Unsaved edits")).toBeVisible();
  // Sections without a changed draft stay closed outside preparation or a working revision.
  expect(
    screen.queryByRole("button", { name: "Edit applicant submission" }),
  ).not.toBeInTheDocument();
  await user.click(
    await screen.findByRole("button", { name: "Continue editing application details" }),
  );
  expect(
    screen.getByRole("region", { name: "Working revision no longer available" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Copy draft" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard draft" }));
  expect(screen.queryByText("Unsaved edits")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Continue editing application details" }),
  ).not.toBeInTheDocument();
  // The trigger is gone, so focus lands on the title rather than dropping to the page.
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: /Saved application/ }).querySelector("span"),
    ).toHaveFocus(),
  );
});

it.each([
  { draft: recovered, editor: "Continue editing summary" },
  { draft: recoveredContent, editor: "Continue editing application details" },
])(
  "focuses the withdrawn application title when discarding a retained $draft.section draft",
  async ({ draft, editor }) => {
    const user = userEvent.setup();
    const { recover, withdraw } = show(1, draft);
    recover();
    await user.click(screen.getByRole("button", { name: editor }));

    withdraw();
    const notice = await screen.findByRole("region", { name: "Unsaved application edits" });
    const discard = within(notice).getByRole("button", { name: "Discard draft" });
    discard.focus();
    await user.keyboard("{Enter}");

    expect(notice).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Saved application")).toHaveFocus());
  },
);

it("focuses the applicant submission heading when discarding its retained draft removes the pencil", async () => {
  const user = userEvent.setup();
  const ready = makeApplication({ intakeStatus: "ready" });
  const draft = newIntakeDraft("content", intakeSnapshot(ready, null), 1);
  const { recover } = show(
    2,
    {
      ...draft,
      value: {
        ...draft.value,
        answers: [
          {
            questionId: "10000000-0000-4000-8000-000000000001",
            question: "Project",
            response: "Unfinished submission",
          },
        ],
      },
    },
    ready,
  );
  recover();

  const pencil = screen.getByRole("button", { name: "Continue editing applicant submission" });
  await user.click(pencil);
  await user.click(screen.getByRole("button", { name: "Discard draft" }));

  expect(pencil).not.toBeInTheDocument();
  const heading = screen.getByRole("heading", { name: "Applicant submission" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(heading).toHaveAttribute("tabindex", "-1");
});

it("reaches a closed title draft from the menu after the working revision is gone", async () => {
  const user = userEvent.setup();
  const ready = makeApplication({ title: "Saved application", intakeStatus: "ready" });
  const titleDraft = {
    ...newIntakeDraft("title", intakeSnapshot(ready, null), 1),
    value: { title: "Unfinished application title" },
  };
  const { recover } = show(2, titleDraft, ready);
  recover();
  expect(await screen.findByText("Unsaved edits")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Continue correcting application title" }));
  expect(
    screen.getByRole("region", { name: "Working revision no longer available" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard draft" }));
  expect(screen.queryByText("Unsaved edits")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Working revision no longer available" }),
  ).not.toBeInTheDocument();
});

it("saves recovered intake writing against its original revision once recovery is ready", async () => {
  const user = userEvent.setup();
  const { data, recover } = show(1);
  await user.click(screen.getByRole("button", { name: "Edit summary" }));
  recover();
  await user.click(await screen.findByRole("button", { name: "Save" }));
  expect(data.save).toHaveBeenCalledWith(
    { action: "details", summary: "Unfinished staff summary" },
    1,
  );
});

it("cancels an early title opening when recovery reveals existing unfinished content", async () => {
  const user = userEvent.setup();
  const titleDraft = {
    ...newIntakeDraft("title", intakeSnapshot(application, null), 1),
    value: { title: "Unfinished application title" },
  };
  const { data, setApplicationEdit, recover } = show(1, titleDraft);
  await user.click(screen.getByRole("button", { name: "Saved application" }));
  expect(screen.getByRole("status")).toHaveTextContent("Preparing editor…");
  expect(screen.getByRole("textbox")).toHaveAttribute("readonly");
  recover();
  const title = await screen.findByRole("button", { name: "Saved application" });
  expect(title).toBeDisabled();
  await user.click(title);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(setApplicationEdit).not.toHaveBeenCalled();
  expect(data.save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Continue correcting application title" }));
  expect(screen.getByRole("textbox", { name: "Project title" })).toHaveValue(
    "Unfinished application title",
  );
  expect(setApplicationEdit).not.toHaveBeenCalled();
});

const restoringController = (withdrawn = false) => {
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn().mockResolvedValue({ status: "ok", revision: 2 }),
    refresh: vi.fn(),
    refreshCurrent: vi.fn(),
  };
  const setApplicationEdit = vi.fn();
  const client = createQueryClient();
  const rendered = renderHook(
    () =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application: withdrawn
          ? {
              ...application,
              withdrawal: {
                withdrawnOn: "2026-11-14",
                reason: "Applicant request",
                recorder: { userId: "d", name: "Dana", recordedAt: "2026-11-14T10:00:00Z" },
              },
            }
          : application,
        data,
        onDeleted: vi.fn(),
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <DraftContext value={{ ready: false, drafts: {}, setDraft: setApplicationEdit }}>
            {children}
            <Toasts />
          </DraftContext>
        </QueryClientProvider>
      ),
    },
  );
  return { ...rendered, data, setApplicationEdit };
};

it.each(["withdraw", "reinstate"] as const)(
  "allows %s while recovery is pending without changing unseen drafts",
  async (action) => {
    const { result, data, setApplicationEdit } = restoringController(action === "reinstate");
    act(() => result.current.setConfirmation(action));
    await act(() =>
      result.current.confirm({ reason: "Applicant request", withdrawnOn: "2026-11-14" }),
    );
    expect(data.save).toHaveBeenCalledWith(
      action === "withdraw"
        ? { action, reason: "Applicant request", withdrawnOn: "2026-11-14" }
        : { action, reason: "Applicant request" },
      1,
    );
    expect(setApplicationEdit).not.toHaveBeenCalled();
  },
);

it("blocks finalizing intake while recovery may still contain unfinished writing", async () => {
  const { result, data, setApplicationEdit } = restoringController();
  await act(async () => {
    expect(await result.current.markReady()).toEqual({ status: "busy" });
    expect(await result.current.publishRevision()).toEqual({ status: "busy" });
  });
  expect(data.save).not.toHaveBeenCalled();
  expect(setApplicationEdit).not.toHaveBeenCalled();
});
