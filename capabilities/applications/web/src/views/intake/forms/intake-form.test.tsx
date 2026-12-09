import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { intakeContent } from "@merit/applications/domain";
import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";
import { WorkflowRefreshRetryDelays } from "@merit/query/refresh";
import { Toasts } from "@merit/ui/toast";

import type { IntakeData } from "../../../contracts/intake";
import type { IntakeSection } from "../../../controllers/intake/intake-state";
import { useApplicationIntake } from "../../../controllers/intake/use-application-intake";
import { GrantmakingMessagesProvider } from "../../../testing/providers";
import { GrantmakingDrafts } from "../../../testing/providers";
import { ApplicationIntake } from "../intake-content";
import { IntakeForm } from "./intake-form";

vi.mock("@merit/contacts-web/contacts", () => ({
  ContactPicker: () => null,
}));

const application = makeApplication({
  intakeStatus: "ready",
  summary: "Original staff summary",
  submission: { version: 1, contact: "Sam", answers: [] },
});
const working = {
  kind: "revision" as const,
  content: {
    title: "Original title",
    applicant: "Original applicant",
    requested: "24000.00",
    projectPeriod: "Spring",
    answers: [
      {
        questionId: "01bdd6c5-dab0-534c-927f-19fcc61540bc",
        question: "Project plan",
        response: "Original response",
      },
    ],
  },
  reason: "Original explanation",
};
const latest = {
  ...working,
  content: {
    title: "Saved title",
    applicant: "Saved applicant",
    requested: "28000.00",
    projectPeriod: "Summer",
    answers: [
      {
        questionId: "95cdb46c-6d9e-5667-a5a8-8a4c87707bab",
        question: "Updated project plan",
        response: "Saved response",
      },
    ],
  },
  reason: "Saved explanation",
};

const Session = ({
  section,
  data,
  current = application,
}: {
  section: IntakeSection;
  data: IntakeData;
  current?: typeof application;
}) => {
  const intake = useApplicationIntake({
    activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
    application: current,
    data,
    onDeleted: async () => {},
  });
  return (
    <>
      <button onClick={() => intake.open(section)}>Edit</button>
      <button>Read application reference</button>
      <IntakeForm editor={intake.editor} onClose={intake.close} />
    </>
  );
};

const renderForm = (section: IntakeSection, initialWorking = working) => {
  const data: IntakeData = {
    draftKey: "conflicting-intake",
    workspaceSlug: "alder",
    publicId: "b8q3w5j7c2df",
    state: { revision: 1, workingRevision: initialWorking, history: [] },
    save: vi.fn<IntakeData["save"]>().mockResolvedValue({ status: "ok", revision: 3 }),
    refresh: async () => {},
    refreshCurrent: async () => {},
  };
  const client = createQueryClient();
  const view = render(<Session section={section} data={data} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <GrantmakingMessagesProvider>
          <GrantmakingDrafts>
            {children}
            <Toasts />
          </GrantmakingDrafts>
        </GrantmakingMessagesProvider>
      </QueryClientProvider>
    ),
  });
  return { ...view, data, user: userEvent.setup() };
};

const sections = [
  {
    section: "title",
    field: "Project title",
  },
  {
    section: "metadata",
    field: "Applicant",
  },
  {
    section: "content",
    field: "Applicant’s response",
  },
] as const;

const conflictedForm = async (
  section: (typeof sections)[number]["section"],
  readingReference = false,
) => {
  const rendered = renderForm(section);
  const { user, data, rerender } = rendered;
  const field = sections.find((item) => item.section === section)!.field;
  await user.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: field }), {
    target: { value: "My unfinished changes" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "What changed and why" }), {
    target: { value: "My explanation" },
  });
  if (readingReference) {
    await user.click(screen.getByRole("button", { name: "Read application reference" }));
  }
  rerender(
    <Session
      section={section}
      data={{ ...data, state: { ...data.state, revision: 2, workingRevision: latest } }}
      current={{
        ...application,
        summary: "Saved summary",
        contactId: "leah",
        submission: { version: 1, contact: "Leah", answers: [] },
      }}
    />,
  );
  return { ...rendered, field };
};

it.each(sections)(
  "keeps the $section editor in place and offers a guarded save",
  async ({ section, field }) => {
    const { data } = await conflictedForm(section);
    expect(screen.getByRole("textbox", { name: field })).toHaveValue("My unfinished changes");
    expect(screen.getByRole("button", { name: "Save my changes over latest" })).toBeEnabled();
    expect(screen.getByRole("alertdialog", { name: /This application changed/ })).toBeVisible();
    expect(data.save).not.toHaveBeenCalled();
  },
);

it("saves staff summary (details) directly without conflict when application revision advances", async () => {
  const rendered = renderForm("details");
  const { user, data, rerender } = rendered;
  await user.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Staff summary" }), {
    target: { value: "Updated staff summary" },
  });
  rerender(
    <Session
      section="details"
      data={{ ...data, state: { ...data.state, revision: 2, workingRevision: latest } }}
      current={{ ...application, summary: "Summary updated elsewhere" }}
    />,
  );

  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(data.save).toHaveBeenCalledOnce());
  expect(vi.mocked(data.save).mock.calls[0]?.[0]).toEqual({
    action: "details",
    summary: "Updated staff summary",
  });
});

it("saves changed fields over the reviewed revision in one action, preserving untouched values", async () => {
  const { user, data } = await conflictedForm("metadata");
  await user.click(screen.getByRole("button", { name: "Save my changes over latest" }));
  await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
  expect(vi.mocked(data.save).mock.calls).toMatchObject([
    [
      {
        action: "save_revision",
        draft: {
          content: { applicant: "My unfinished changes", requested: "28000.00" },
          reason: "My explanation",
        },
        contactId: "leah",
      },
      2,
    ],
  ]);
});

it("requires a fresh revision after a racing replacement and retries only the read", async () => {
  const { user, data } = await conflictedForm("metadata");
  vi.mocked(data.save).mockResolvedValue({ status: "conflict" });
  await user.click(screen.getByRole("button", { name: "Save my changes over latest" }));
  await user.click(await screen.findByRole("button", { name: "Refresh" }));
  expect(data.save).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("textbox", { name: "Applicant" })).toHaveValue("My unfinished changes");
});

it("limits entered money precision while retaining invalid recovered amounts for validation", async () => {
  const { user, data, rerender } = renderForm("metadata");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const amount = screen.getByRole("textbox", { name: "Requested amount" });
  await user.clear(amount);
  await user.type(amount, "24,001");
  expect(amount).toHaveValue("24.00");

  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  rerender(
    <Session
      section="metadata"
      data={{
        ...data,
        state: {
          ...data.state,
          workingRevision: { ...working, content: { ...working.content, requested: "24.001" } },
        },
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("textbox", { name: "Requested amount" })).toHaveValue("24.001");
  await user.click(screen.getByRole("button", { name: "Save working revision" }));
  expect(
    screen.getByText("Enter a nonnegative amount with at most two decimal places."),
  ).toBeVisible();
  expect(data.save).not.toHaveBeenCalled();
});

it("keeps invalid recovered amounts exact in the mounted form when conflicted", async () => {
  const { user, data, rerender } = renderForm("metadata", {
    ...working,
    content: { ...working.content, requested: "24.001" },
  });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  rerender(
    <Session
      section="metadata"
      data={{ ...data, state: { ...data.state, revision: 2, workingRevision: latest } }}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Requested amount" })).toHaveValue("24.001");
  expect(screen.getByRole("alertdialog", { name: /This application changed/ })).toHaveTextContent(
    "This application changed while you were editing",
  );
  expect(data.save).not.toHaveBeenCalled();
});

it.each([{ section: "details", field: "Staff summary" }, ...sections] as const)(
  "focuses the retained $section draft when withdrawal removes the editor",
  async ({ section, field }) => {
    const { user, data, rerender } = renderForm(section);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = await screen.findByRole("textbox", { name: field });
    await user.type(editor, " Unsaved edit.");
    expect(editor).toHaveFocus();

    rerender(
      <Session
        section={section}
        data={data}
        current={{
          ...application,
          withdrawal: {
            withdrawnOn: "2026-11-14",
            reason: "Withdrawn",
            recorder: { name: "Dana", userId: "d", recordedAt: "2026-11-14" },
          },
        }}
      />,
    );

    const notice = await screen.findByRole("region", { name: "Unsaved application edits" });
    expect(notice).toHaveFocus();
    await user.tab();
    expect(within(notice).getByRole("button", { name: "Copy draft" })).toHaveFocus();
  },
);

it("keeps focus unchanged when a conflict arrives while reading reference or editing", async () => {
  await conflictedForm("metadata", true);
  expect(screen.getByRole("alertdialog", { name: /This application changed/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "Read application reference" })).toHaveFocus();
});

it("closes an unresolved conflict with Escape and retains the draft for reopening", async () => {
  const { user, data } = await conflictedForm("metadata");
  screen.getByRole("textbox", { name: "Applicant" }).focus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("textbox", { name: "Applicant" })).toHaveValue("My unfinished changes");
  expect(screen.getByRole("alertdialog", { name: /This application changed/ })).toBeVisible();
  expect(data.save).not.toHaveBeenCalled();
});

it("keeps withdrawn application writing available to copy or discard", async () => {
  const { user, data, rerender } = renderForm("details");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Staff summary" }), {
    target: { value: "Local notes" },
  });
  rerender(
    <Session
      section="details"
      data={data}
      current={{
        ...application,
        withdrawal: {
          withdrawnOn: "2026-11-14",
          reason: "Withdrawn",
          recorder: { name: "Dana", userId: "d", recordedAt: "2026-11-14" },
        },
      }}
    />,
  );
  expect(screen.getByText("Unsaved application edits")).toBeVisible();
  expect(screen.getByRole("button", { name: "Copy draft" })).toBeEnabled();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(data.save).not.toHaveBeenCalled();
});

it("keeps the entered correction title editable through a failed refresh and retry", async () => {
  const user = userEvent.setup();
  const current = makeApplication({ title: "Lanterns", intakeStatus: "ready" });
  let rejectRead!: (error: Error) => void;
  const read = new Promise<void>((_, reject) => {
    rejectRead = reject;
  });
  const refresh = vi
    .fn<IntakeData["refresh"]>()
    .mockReturnValueOnce(read)
    .mockRejectedValue(new Error("Offline"));
  const data: IntakeData = {
    draftKey: "title-correction",
    workspaceSlug: "alder",
    publicId: current.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn<IntakeData["save"]>().mockResolvedValue({ status: "ok", revision: 2 }),
    refresh,
    refreshCurrent: vi.fn(),
  };

  const recordedTitle = (data: IntakeData) => (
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
          {content.evidence}
        </>
      )}
    </ApplicationIntake>
  );

  const client = createQueryClient();
  const { rerender } = render(recordedTitle(data), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <GrantmakingMessagesProvider>
          <GrantmakingDrafts>
            <WorkflowRefreshRetryDelays value={[0, 0]}>{children}</WorkflowRefreshRetryDelays>
            <Toasts />
          </GrantmakingDrafts>
        </GrantmakingMessagesProvider>
      </QueryClientProvider>
    ),
  });

  await user.click(await screen.findByRole("button", { name: "Lanterns" }));
  const inline = screen.getByRole("textbox", { name: "Correct application title" });
  await user.clear(inline);
  await user.type(inline, "Harbor Lanterns{Enter}");

  const title = await screen.findByRole("textbox", { name: "Project title" });
  expect(title).toHaveValue("Harbor Lanterns");
  expect(data.save).toHaveBeenCalledExactlyOnceWith(
    { action: "start_revision", kind: "correction" },
    1,
  );
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

  await act(async () => rejectRead(new Error("Offline")));
  const retry = await screen.findByRole("button", { name: "Refresh" });
  expect(title).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  await user.type(title, " Festival");

  refresh.mockImplementationOnce(async () => {
    rerender(
      recordedTitle({
        ...data,
        state: {
          ...data.state,
          revision: 2,
          workingRevisionStart: 2,
          workingRevision: { kind: "correction", reason: "", content: intakeContent(current) },
        },
      }),
    );
  });
  await user.click(retry);

  expect(screen.getByRole("textbox", { name: "Project title" })).toBe(title);
  expect(title).toHaveValue("Harbor Lanterns Festival");
  expect(screen.getByRole("button", { name: "Save working revision" })).toBeEnabled();
  expect(data.save).toHaveBeenCalledOnce();
});

it("shows RetainedDraftNotice with copy/discard when the working revision disappears", async () => {
  const { user, data, rerender } = renderForm("content");
  const writeText = vi.fn<Clipboard["writeText"]>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Applicant’s response" }), {
    target: { value: "Important unsaved paragraph" },
  });

  rerender(
    <Session
      section="content"
      data={{ ...data, state: { ...data.state, revision: 2, workingRevision: null } }}
    />,
  );

  expect(
    screen.getByRole("region", { name: "Working revision no longer available" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Copy draft" }));
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Important unsaved paragraph"));
  await user.click(screen.getByRole("button", { name: "Discard draft" }));
  expect(
    screen.queryByRole("region", { name: "Working revision no longer available" }),
  ).not.toBeInTheDocument();
});

it("adds, reorders, and removes applicant submission sections", async () => {
  const { user } = renderForm("content");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  const first = screen.getByRole("group", { name: "Section 1" });
  expect(first.querySelector(":scope > legend")).toHaveTextContent("Section 1");
  expect(within(first).getByRole("textbox", { name: "Heading or question" })).toHaveValue(
    "Project plan",
  );
  await user.click(screen.getByRole("button", { name: "Add section" }));
  expect(screen.getByRole("group", { name: "Section 2" })).toBeVisible();
  await user.type(screen.getAllByRole("textbox", { name: "Heading or question" })[1]!, "Budget");
  await user.click(screen.getByRole("button", { name: "Section 2 actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Move up" }));

  expect(screen.getAllByRole("textbox", { name: "Heading or question" })[0]).toHaveValue("Budget");

  await user.click(screen.getByRole("button", { name: "Section 1 actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove section" }));

  expect(screen.getByRole("textbox", { name: "Heading or question" })).toHaveValue("Project plan");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Section 1 actions" })).toHaveFocus(),
  );

  await user.keyboard("{Enter}");
  await user.keyboard("{Enter}");

  expect(screen.queryByRole("group", { name: "Section 1" })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Add section" })).toHaveFocus());
});
