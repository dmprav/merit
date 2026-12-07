import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps, type ReactNode } from "react";
import { assert, expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { readDraftStorage } from "@merit/drafts/testing";
import { encodeMoney, fromMinorUnits } from "@merit/money";

import type {
  RecommendationApplication,
  RecommendationData,
  RecommendationDraft,
} from "../../contracts/recommendations";
import {
  DraftContext,
  useRecommendationDraftStore,
} from "../../controllers/recommendations/recommendation-drafts";
import { application, roundForRecommendation } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { ApplicationRecommendation } from "./application-recommendation";
import { RecommendationEditor } from "./recommendation-editor";

const round = roundForRecommendation(application.managerRecommendation);

const budgetFigure = (preview: HTMLElement) => ({
  label: within(preview).getByRole("term").textContent,
  amount: within(preview).getByRole("definition").textContent,
});

const EditableRecommendation = ({
  onSave,
  application: selected = application,
  draft: initialDraft,
  ...props
}: Pick<ComponentProps<typeof RecommendationEditor>, "onSave"> &
  Partial<
    Pick<
      ComponentProps<typeof RecommendationEditor>,
      | "application"
      | "round"
      | "ready"
      | "draft"
      | "conflict"
      | "disabled"
      | "showActionLabel"
      | "children"
    >
  >) => {
  const [draft, setDraft] = useState<RecommendationDraft | undefined>(initialDraft);

  return (
    <RecommendationEditor
      application={selected}
      round={roundForRecommendation(selected.managerRecommendation)}
      disabled={false}
      {...props}
      draft={draft}
      onDraftChange={setDraft}
      onSave={onSave}
    />
  );
};

it.each([
  {
    saved: true,
    preparing: false,
    retained: false,
    label: "Edit recommendation",
    name: "Edit recommendation for",
  },
  {
    saved: false,
    preparing: false,
    retained: false,
    label: "Add recommendation",
    name: "Add recommendation for",
  },
  {
    saved: false,
    preparing: true,
    retained: false,
    label: "Defer application",
    name: "Defer application:",
  },
  {
    saved: true,
    preparing: true,
    retained: false,
    label: "Edit recommendation",
    name: "Edit recommendation for",
  },
  {
    saved: true,
    preparing: false,
    retained: true,
    label: "Resume editing",
    name: "Resume editing recommendation for",
  },
  {
    saved: false,
    preparing: false,
    retained: true,
    label: "Resume editing",
    name: "Resume editing recommendation for",
  },
  {
    saved: false,
    preparing: true,
    retained: true,
    label: "Resume editing",
    name: "Resume editing recommendation for",
  },
])(
  "presents $label (saved: $saved, preparing: $preparing, retained: $retained)",
  async ({ saved, preparing, retained, label, name }) => {
    const user = userEvent.setup();
    render(
      <EditableRecommendation
        application={{
          ...application,
          managerRecommendation: saved ? application.managerRecommendation : null,
          intakeStatus: preparing ? "in_preparation" : "ready",
        }}
        draft={
          retained ? { position: "Defer", amount: "", reasoning: "Keep this draft." } : undefined
        }
        showActionLabel
        disabled
        onSave={vi.fn()}
      />,
      { wrapper: GrantmakingMessagesProvider },
    );
    const action = screen.getByRole("button", { name: `${name} Community meals` });

    expect(action).toHaveTextContent(label);
    expect(action).toBeDisabled();
    if (retained) {
      expect(action).toHaveAttribute("data-draft", "true");
    } else {
      expect(action).not.toHaveAttribute("data-draft");
    }
    await user.click(action);
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
  },
);

it.each(["default", "slots"])(
  "retains a closed draft and restores focus after close and discard in the %s composition",
  async (composition) => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <EditableRecommendation onSave={onSave}>
        {composition === "slots"
          ? ({ editor, action, closeAction }) =>
              editor ? (
                <>
                  {closeAction}
                  {editor}
                </>
              ) : (
                action
              )
          : undefined}
      </EditableRecommendation>,
      { wrapper: GrantmakingMessagesProvider },
    );
    await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
    const reasoning = screen.getByRole("textbox", { name: "Reasoning" });
    await user.clear(reasoning);
    await user.type(reasoning, "Retain this unfinished recommendation.");
    await user.click(
      screen.getByRole("button", {
        name: composition === "slots" ? "Close recommendation" : "Close",
      }),
    );

    const resume = screen.getByRole("button", { name: /Resume editing recommendation for/ });
    expect(resume).toHaveAttribute("data-draft", "true");
    expect(resume).toHaveFocus();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();

    await user.click(resume);
    expect(screen.getByRole("textbox", { name: "Reasoning" })).toHaveValue(
      "Retain this unfinished recommendation.",
    );
    await user.click(screen.getByRole("button", { name: "Discard changes" }));

    const edit = screen.getByRole("button", { name: /Edit recommendation for/ });
    expect(edit).toHaveFocus();
    expect(edit).not.toHaveAttribute("data-draft");
    await user.click(edit);
    expect(screen.getByRole("textbox", { name: "Reasoning" })).toHaveValue(
      application.managerRecommendation!.reasoning,
    );
    expect(onSave).not.toHaveBeenCalled();
  },
);

it("closes an untouched new recommendation without leaving a resumable draft", async () => {
  const user = userEvent.setup();
  render(
    <EditableRecommendation
      application={{ ...application, managerRecommendation: null }}
      onSave={vi.fn()}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );
  await user.click(screen.getByRole("button", { name: /Add recommendation for/ }));
  await user.click(screen.getByRole("button", { name: "Close" }));

  const add = screen.getByRole("button", { name: /Add recommendation for/ });
  expect(add).toHaveFocus();
  expect(add).not.toHaveAttribute("data-draft");
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
});

const Store = ({ children }: { children: ReactNode }) => (
  <GrantmakingMessagesProvider>
    <DraftContext value={useRecommendationDraftStore("scout-account").value}>
      {children}
    </DraftContext>
  </GrantmakingMessagesProvider>
);

const page = (selected: RecommendationApplication, data: RecommendationData) => (
  <Store>
    <ApplicationRecommendation
      applicationKey="alder/application"
      application={selected}
      round={roundForRecommendation(selected.managerRecommendation)}
      data={data}
    />
  </Store>
);

it("leaves no draft indicator after closing an untouched editor while the recommendation changed", async () => {
  const user = userEvent.setup();
  const save = vi.fn<RecommendationData["save"]>();
  const refresh = vi.fn<RecommendationData["refresh"]>(async () => undefined);
  const view = render(page(application, { revision: 1, save, refresh }));

  await user.click(await screen.findByRole("button", { name: /Edit recommendation for/ }));
  await screen.findByRole("form");

  // A colleague saves a different recommendation while this editor is open and untouched.
  const changed: RecommendationApplication = {
    ...application,
    managerRecommendation: {
      position: "Fund",
      allocation: fromMinorUnits(1200000n),
      reasoning: "Halved after the panel.",
    },
  };
  view.rerender(page(changed, { revision: 2, save, refresh }));
  expect(await screen.findByRole("button", { name: "Replace saved recommendation" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Close" }));

  const action = await screen.findByRole("button", { name: /recommendation for/ });
  expect(action).not.toHaveAttribute("data-draft");
  await waitFor(async () =>
    expect((await readDraftStorage("scout-account", "recommendations"))["alder/application"]).toBe(
      undefined,
    ),
  );
});

it("keeps the editor disabled while saving and restores edit-button focus after success", async () => {
  const user = userEvent.setup();
  let finishSave!: (value: null) => void;
  const onSave = vi.fn(
    () =>
      new Promise<null>((resolve) => {
        finishSave = resolve;
      }),
  );
  render(
    <GrantmakingMessagesProvider>
      <EditableRecommendation onSave={onSave} />
    </GrantmakingMessagesProvider>,
  );
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));

  expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /Recommendation/ })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Proposed allocation" })).toBeDisabled();
  expect(screen.getByLabelText(/Reasoning/)).toBeDisabled();

  const { position, allocation, reasoning } = application.managerRecommendation!;

  expect(onSave).toHaveBeenCalledExactlyOnceWith({ position, allocation, reasoning });

  await act(async () => finishSave(null));

  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Edit recommendation for/ })).toHaveFocus(),
  );
});

it.each([
  {
    error: "application_not_ready",
    message:
      "Mark the application ready before recommending funding. You can record a deferral while information is missing.",
  },
  {
    error: "allocation_total_too_large",
    message: "The total proposed allocation is too large.",
  },
] as const)(
  "presents $error, retains the edited recommendation, and retries it",
  async ({ error, message }) => {
    const user = userEvent.setup();
    const onSave = vi
      .fn<ComponentProps<typeof RecommendationEditor>["onSave"]>()
      .mockResolvedValueOnce({ status: "invalid", error })
      .mockResolvedValueOnce(null);
    render(<EditableRecommendation onSave={onSave} />, { wrapper: GrantmakingMessagesProvider });
    await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
    const reasoning = screen.getByLabelText(/Reasoning/);
    await user.clear(reasoning);
    await user.type(reasoning, "Preserve this reasoning through a failed save.");
    await user.click(screen.getByRole("button", { name: "Save recommendation" }));

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(reasoning).toHaveValue("Preserve this reasoning through a failed save.");
    expect(reasoning).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save recommendation" }));

    await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
    expect(onSave.mock.calls[1]).toEqual(onSave.mock.calls[0]);
  },
);

it("previews replacement allocations, deferrals and invalid amounts without saving", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(
    (
      _recommendation: Parameters<
        NonNullable<ComponentProps<typeof RecommendationEditor>["onSave"]>
      >[0],
    ) => null,
  );
  render(<EditableRecommendation onSave={onSave} />, { wrapper: GrantmakingMessagesProvider });
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  const amount = screen.getByRole("textbox", { name: "Proposed allocation" });
  const preview = screen.getByRole("status", { name: "Budget preview" });

  expect(
    screen.queryByText("Saving records a recommendation, not a funding commitment."),
  ).not.toBeInTheDocument();
  expect(amount).toHaveAccessibleDescription("Euros");
  expect(amount).toBeRequired();
  expect(budgetFigure(preview)).toEqual({ label: "Remaining with draft", amount: "€8,000" });

  await user.clear(amount);
  await user.type(amount, "20000");

  expect(budgetFigure(preview)).toEqual({ label: "Remaining with draft", amount: "€12,000" });

  await user.click(screen.getByRole("button", { name: /Recommendation$/ }));
  await user.click(screen.getByRole("option", { name: "Fund with a condition" }));

  expect(amount).toHaveAccessibleDescription("Euros Counts in full toward proposed funding.");
  expect(amount).toBeRequired();

  await user.clear(amount);
  await user.type(amount, "40000");

  expect(budgetFigure(preview)).toEqual({ label: "Over budget with draft", amount: "€8,000" });

  await user.clear(amount);

  expect(budgetFigure(preview)).toEqual({ label: "Remaining with draft", amount: "—" });

  await user.click(screen.getByRole("button", { name: /Recommendation$/ }));
  await user.click(screen.getByRole("option", { name: "Defer" }));

  expect(screen.queryByRole("textbox", { name: "Proposed allocation" })).not.toBeInTheDocument();
  expect(budgetFigure(preview)).toEqual({ label: "Remaining with draft", amount: "€32,000" });

  await user.click(screen.getByRole("button", { name: "Close" }));

  expect(onSave).not.toHaveBeenCalled();
});

it("keeps a recommendation editable and focuses its missing reasoning without saving", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn().mockResolvedValue(null);
  render(<EditableRecommendation onSave={onSave} />, { wrapper: GrantmakingMessagesProvider });
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  const reasoning = screen.getByRole("textbox", { name: "Reasoning" });
  await user.clear(reasoning);
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));

  expect(reasoning).toHaveFocus();
  expect(reasoning).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("button", { name: "Save recommendation" })).toBeEnabled();
  expect(onSave).not.toHaveBeenCalled();
});

it("requires an allocation for funding but saves a deferral after an empty allocation error", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn().mockResolvedValue(null);
  render(<EditableRecommendation onSave={onSave} />, { wrapper: GrantmakingMessagesProvider });
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  const amount = screen.getByRole("textbox", { name: "Proposed allocation" });
  const reasoning = screen.getByRole("textbox", { name: "Reasoning" });

  expect(screen.getByRole("button", { name: /Recommendation$/ })).toHaveAccessibleDescription(
    "Required",
  );
  expect(screen.getAllByText("Required")).toHaveLength(3);

  await user.clear(amount);
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));

  expect(amount).toHaveFocus();
  expect(amount).toHaveAttribute("aria-invalid", "true");
  expect(amount).toHaveAccessibleDescription(/Enter an amount/);
  expect(reasoning).toHaveValue(application.managerRecommendation!.reasoning);
  expect(onSave).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: /Recommendation$/ }));
  await user.click(screen.getByRole("option", { name: "Defer" }));

  expect(screen.queryByRole("textbox", { name: "Proposed allocation" })).not.toBeInTheDocument();
  expect(reasoning).toBeRequired();
  expect(screen.getAllByText("Required")).toHaveLength(2);

  await user.click(screen.getByRole("button", { name: "Save recommendation" }));

  await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    position: "Defer",
    allocation: fromMinorUnits(0n),
    reasoning: application.managerRecommendation!.reasoning,
  });
});

it("formats allocations on blur and saves the same cents shown in the budget preview", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(
    (
      _recommendation: Parameters<
        NonNullable<ComponentProps<typeof RecommendationEditor>["onSave"]>
      >[0],
    ) => null,
  );
  render(<EditableRecommendation onSave={onSave} />, { wrapper: GrantmakingMessagesProvider });
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  const amount = screen.getByRole("textbox", { name: "Proposed allocation" });
  await user.clear(amount);
  await user.type(amount, "20000.005");

  expect(budgetFigure(screen.getByRole("status", { name: "Budget preview" }))).toEqual({
    label: "Remaining with draft",
    amount: "€12,000",
  });
  expect(amount).toHaveValue("20000.00");

  await user.tripleClick(amount);
  await user.paste("1.005");

  expect(amount).toHaveValue("20000.00");
  expect(screen.getByText(/Amount unchanged/)).toBeVisible();

  await user.tab();

  expect(amount).toHaveValue("20000.00");

  await user.click(screen.getByRole("button", { name: "Save recommendation" }));

  expect(
    encodeMoney(
      (onSave.mock.calls[0] ?? assert.fail("Expected onSave.mock.calls[0]"))[0].allocation,
    ).minorUnits,
  ).toBe("2000000");
});

it("focuses the retained draft when access ends during a save", async () => {
  const user = userEvent.setup();
  render(<EditableRecommendation onSave={async () => ({ status: "not_found" })} />, {
    wrapper: GrantmakingMessagesProvider,
  });
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  await user.type(screen.getByRole("textbox", { name: "Reasoning" }), "New reasoning");
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));
  expect(await screen.findByRole("region", { name: "Recommendation draft" })).toHaveFocus();
  // With the form gone, the saved recommendation is back as the summary.
  expect(screen.getByText(application.managerRecommendation!.reasoning)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard draft" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Edit recommendation for/ })).toHaveFocus(),
  );
});

it("keeps the saved recommendation visible while the editor is loading", async () => {
  const user = userEvent.setup();
  render(<EditableRecommendation ready={false} onSave={vi.fn()} />, {
    wrapper: GrantmakingMessagesProvider,
  });
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));

  expect(screen.getByText("Preparing editor…")).toBeVisible();
  expect(screen.getByText(application.managerRecommendation!.reasoning)).toBeVisible();
});

it("shows the form, not a stale retained notice, when reopened after another tab cleared the draft", async () => {
  const user = userEvent.setup();

  const Tabs = () => {
    const [draft, setDraft] = useState<RecommendationDraft | undefined>({
      position: "Fund",
      amount: "20000",
      reasoning: "Keep this.",
    });
    return (
      <>
        <button onClick={() => setDraft(undefined)}>Clear from another tab</button>
        <RecommendationEditor
          application={application}
          round={round}
          disabled={false}
          draft={draft}
          onDraftChange={setDraft}
          onSave={async () => ({ status: "signed_out" })}
        />
      </>
    );
  };

  render(<Tabs />, { wrapper: GrantmakingMessagesProvider });
  await user.click(screen.getByRole("button", { name: /Resume editing recommendation for/ }));
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));
  expect(await screen.findByText(/Sign in again/)).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Clear from another tab" }));
  expect(screen.queryByText(/Sign in again/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));

  expect(screen.getByRole("button", { name: "Save recommendation" })).toBeVisible();
  expect(screen.queryByText(/Sign in again/)).not.toBeInTheDocument();
});

it("recovers a withdrawn application's retained recommendation without offering a save", async () => {
  const user = userEvent.setup();
  const withdrawn = {
    ...application,
    withdrawal: {
      withdrawnOn: "2027-01-10",
      reason: "The applicant withdrew.",
      recorder: { userId: "dana", name: "Dana Reed", recordedAt: "2027-01-11T09:00:00Z" },
    },
  };
  render(
    <EditableRecommendation
      application={withdrawn}
      draft={{ position: "Fund", amount: "24000", reasoning: "Unsaved" }}
      onSave={vi.fn()}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );

  expect(screen.getByText(application.managerRecommendation!.reasoning)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Recover recommendation draft for/ }));
  await user.click(screen.getByRole("button", { name: "Copy draft" }));
  expect(await navigator.clipboard.readText()).toContain("Reasoning\nUnsaved");
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
});

it("focuses the recommendation heading after discarding a draft in an ended round", async () => {
  const user = userEvent.setup();
  render(
    <EditableRecommendation
      round={{ ...round, endedAt: "2027-02-01T00:00:00.000Z" }}
      draft={{ position: "Fund", amount: "24000", reasoning: "Unsaved recommendation." }}
      onSave={vi.fn()}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );

  await user.click(screen.getByRole("button", { name: /Recover recommendation draft for/ }));
  await user.click(screen.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("region", { name: "Recommendation draft" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Edit recommendation for/ })).toBeDisabled();
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Manager recommendation" })).toHaveFocus(),
  );
});

it("keeps an invalid recovered amount until corrected without rounding or saving it", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn().mockResolvedValue(null);
  render(
    <EditableRecommendation
      draft={{ position: "Fund", amount: "1.005", reasoning: "Recovered recommendation." }}
      onSave={onSave}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );
  await user.click(screen.getByRole("button", { name: /Resume editing recommendation for/ }));
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));

  const amount = screen.getByRole("textbox", { name: "Proposed allocation" });
  expect(amount).toHaveFocus();
  expect(amount).toHaveValue("1.005");
  expect(amount).toHaveAccessibleDescription(/Enter a valid amount\./);
  expect(onSave).not.toHaveBeenCalled();

  await user.clear(amount);
  await user.type(amount, "1.00");
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    position: "Fund",
    allocation: fromMinorUnits(100n),
    reasoning: "Recovered recommendation.",
  });
});

it.each([
  [0, null],
  [1, "1 withdrawn application not counted."],
  [2, "2 withdrawn applications not counted."],
])(
  "discloses %s withdrawn applications beside the budget that leaves them out",
  async (count, text) => {
    const user = userEvent.setup();
    render(
      <EditableRecommendation
        round={{ ...round, totals: { ...round.totals, withdrawnApplications: count } }}
        onSave={vi.fn()}
      />,
      { wrapper: GrantmakingMessagesProvider },
    );
    await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));

    expect(screen.getByText("Available before this recommendation")).toBeVisible();
    if (text) {
      expect(screen.getByText(text)).toBeVisible();
    } else {
      expect(screen.queryByText(/withdrawn application/)).not.toBeInTheDocument();
    }
  },
);

it("waits inside the recommendation panel, then mounts recovered writing without initializing defaults", async () => {
  const user = userEvent.setup();
  const onDraftChange = vi.fn();
  const onSave = vi.fn();

  const renderEditor = (ready: boolean, draft?: RecommendationDraft) => (
    <GrantmakingMessagesProvider>
      <RecommendationEditor
        application={application}
        round={round}
        disabled={false}
        ready={ready}
        draft={draft}
        onDraftChange={onDraftChange}
        onSave={onSave}
      />
    </GrantmakingMessagesProvider>
  );

  const view = render(renderEditor(false));
  expect(screen.getByText(application.managerRecommendation!.reasoning)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  expect(screen.getByText("Preparing editor…")).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(onDraftChange).not.toHaveBeenCalled();
  view.rerender(
    renderEditor(true, { position: "Fund", amount: "12,", reasoning: "Recovered judgment" }),
  );
  expect(screen.getByRole("textbox", { name: "Reasoning" })).toHaveValue("Recovered judgment");
  expect(onDraftChange).not.toHaveBeenCalled();
});

it("closing recommendation recovery cancels opening even when the close callback is still pending", async () => {
  const user = userEvent.setup();
  const onDraftChange = vi.fn();
  const onClose = vi.fn(() => new Promise<void>(() => {}));

  const renderEditor = (ready: boolean) => (
    <GrantmakingMessagesProvider>
      <RecommendationEditor
        application={application}
        round={round}
        disabled={false}
        ready={ready}
        onDraftChange={onDraftChange}
        onSave={vi.fn()}
        onClose={onClose}
      />
    </GrantmakingMessagesProvider>
  );

  const view = render(renderEditor(false));
  await user.click(screen.getByRole("button", { name: /Edit recommendation for/ }));
  expect(screen.getByRole("button", { name: "Close recommendation" })).toHaveFocus();
  await user.keyboard("{Escape}");
  view.rerender(renderEditor(true));
  expect(screen.queryByText("Preparing editor…")).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(onDraftChange).not.toHaveBeenCalled();
});

it("passes null rather than false for editor when closed so fallback actions render", () => {
  render(
    <GrantmakingMessagesProvider>
      <EditableRecommendation onSave={vi.fn()}>
        {({ editor, action }) => editor ?? <div>{action}</div>}
      </EditableRecommendation>
    </GrantmakingMessagesProvider>,
  );

  expect(screen.getByRole("button", { name: /Edit recommendation for/ })).toBeVisible();
});

it.each([
  ["record_changed", "Replace saved recommendation"],
  ["basis_changed", "Save for application v2"],
] as const)(
  "offers one explicit save for %s and retains the draft until submitted",
  async (kind, label) => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(null);
    render(
      <EditableRecommendation
        application={{ ...application, version: materialVersionSchema.parse(2) }}
        draft={{ position: "Fund", amount: "19000", reasoning: "My draft reasoning" }}
        conflict={{ kind, revision: "2" }}
        onSave={onSave}
      />,
      { wrapper: GrantmakingMessagesProvider },
    );

    await user.click(screen.getByRole("button", { name: /^Resume editing/ }));
    expect(screen.getByRole("textbox", { name: "Reasoning" })).toHaveValue("My draft reasoning");
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: label }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reasoning: "My draft reasoning" }),
    );
  },
);

it("retries only the read even with invalid input and a keyboard submit", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  const onRetryRefresh = vi.fn().mockResolvedValue(undefined);
  render(
    <EditableRecommendation
      draft={{ position: "Fund", amount: "", reasoning: "" }}
      conflict={{
        kind: "refresh_required",
        revision: "1",
        retry: onRetryRefresh,
        refreshing: false,
      }}
      onSave={onSave}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );
  await user.click(screen.getByRole("button", { name: /^Resume editing/ }));
  expect(screen.getByRole("button", { name: "Retry loading latest" })).toBeEnabled();
  await user.click(screen.getByRole("textbox", { name: "Reasoning" }));
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(onRetryRefresh).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});

it("keeps newer shared writing when a pending save closes the editor", async () => {
  const user = userEvent.setup();
  let finish!: (value: null) => void;
  const onSave = vi.fn(
    () =>
      new Promise<null>((resolve) => {
        finish = resolve;
      }),
  );
  const onDraftChange = vi.fn();

  const editor = (text: string) => (
    <RecommendationEditor
      application={application}
      round={roundForRecommendation(application.managerRecommendation)}
      draft={{ position: "Fund", amount: "250", reasoning: text }}
      onDraftChange={onDraftChange}
      onSave={onSave}
    />
  );

  const view = render(editor("Submitted text"), { wrapper: GrantmakingMessagesProvider });
  await user.click(screen.getByRole("button", { name: /Resume editing/ }));
  await user.click(screen.getByRole("button", { name: "Save recommendation" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  view.rerender(editor("More writing during the save"));
  await act(async () => finish(null));
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(onDraftChange).not.toHaveBeenCalledWith(undefined);
});

const sectionTitles = () =>
  within(screen.getByRole("form"))
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent);

it.each([
  {
    name: "a saved recommendation above the draft and its budget impact when revising",
    saved: true,
    open: /Edit recommendation for/,
    titles: ["Saved recommendation", "Your recommendation", "Budget impact"],
  },
  {
    name: "only the draft and its budget impact for a first recommendation",
    saved: false,
    open: /Add recommendation for/,
    titles: ["Your recommendation", "Budget impact"],
  },
])("sets apart $name as sections", async ({ saved, open, titles }) => {
  const user = userEvent.setup();
  render(
    <EditableRecommendation
      application={{
        ...application,
        managerRecommendation: saved ? application.managerRecommendation : null,
      }}
      onSave={vi.fn()}
    />,
    { wrapper: GrantmakingMessagesProvider },
  );
  await user.click(screen.getByRole("button", { name: open }));

  expect(sectionTitles()).toEqual(titles);
  // The saved recommendation shows once, in its own section, while the form is open.
  const reasoning = application.managerRecommendation!.reasoning;
  expect(screen.queryAllByText(reasoning, { ignore: "textarea" })).toHaveLength(saved ? 1 : 0);
  if (saved) {
    expect(
      within(screen.getByRole("region", { name: "Saved recommendation" })).getByText(reasoning),
    ).toBeVisible();
  }
  expect(
    within(screen.getByRole("region", { name: "Your recommendation" })).getByRole("textbox", {
      name: "Reasoning",
    }),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Budget impact" })).getByRole("status", {
      name: "Budget preview",
    }),
  ).toBeVisible();
});

it("shows the newer saved recommendation after a concurrent change refreshes the record", async () => {
  const user = userEvent.setup();
  const draft = {
    position: "Fund",
    amount: "20000",
    reasoning: "My unfinished reasoning.",
  } as const;

  const editor = (reasoning: string, conflict?: { kind: "record_changed"; revision: string }) => (
    <RecommendationEditor
      application={{
        ...application,
        managerRecommendation: { ...application.managerRecommendation!, reasoning },
      }}
      round={round}
      draft={draft}
      conflict={conflict}
      onDraftChange={vi.fn()}
      onSave={vi.fn()}
    />
  );

  const view = render(editor("The first saved reasoning."), {
    wrapper: GrantmakingMessagesProvider,
  });
  await user.click(screen.getByRole("button", { name: /Resume editing recommendation for/ }));
  expect(screen.getByRole("region", { name: "Saved recommendation" })).toHaveTextContent(
    "The first saved reasoning.",
  );

  view.rerender(editor("Someone else saved this.", { kind: "record_changed", revision: "2" }));

  expect(screen.getByRole("region", { name: "Saved recommendation" })).toHaveTextContent(
    "Someone else saved this.",
  );
  expect(screen.getByRole("textbox", { name: "Reasoning" })).toHaveValue(
    "My unfinished reasoning.",
  );
});
