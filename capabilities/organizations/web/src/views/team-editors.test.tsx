import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { MessagesProvider } from "@merit/i18n";

import { teamFixture } from "../../tests/team.fixtures";
import { en } from "../messages";
import { EditForm, InviteForm } from "./team-editors";

it("uses the common email translation before sending a team invitation", async () => {
  const save = vi.fn().mockResolvedValue(null);
  render(
    <MessagesProvider
      messages={{ team: en, common: { validation: { email: "Translated invitation email" } } }}
    >
      <InviteForm
        draft={{
          email: "invalid",
          requestId: crypto.randomUUID(),
          administration: "none",
          role: "program_manager",
        }}
        canAppoint={false}
        onChange={vi.fn()}
        onSave={save}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
      />
    </MessagesProvider>,
  );
  expect(screen.getByRole("button", { name: /Grant-work access/ })).toBeVisible();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: en.invite }));
  const email = screen.getByRole("textbox", { name: en.email });

  expect(email).toHaveAccessibleDescription("Translated invitation email");
  expect(save).not.toHaveBeenCalled();

  await user.clear(email);
  await user.type(email, "sam@example.test");
  await user.click(screen.getByRole("button", { name: /Grant-work access/ }));
  await user.click(screen.getByRole("option", { name: /^Reviewer/ }));
  await user.click(screen.getByRole("button", { name: en.invite }));

  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ role: "reviewer", email: "sam@example.test" }),
  );
});

it.each(["reviewer", "program_manager"] as const)(
  "explains assignment loss before saving %s as a member and clears it when retaining eligibility",
  async (role) => {
    const save = vi.fn().mockResolvedValue(null);
    render(
      <MessagesProvider messages={{ team: en }}>
        <EditForm
          member={{ ...teamFixture.members[1]!, role }}
          team={teamFixture}
          onSave={save}
          onCancel={vi.fn()}
          onDiscard={vi.fn()}
          onChange={vi.fn()}
          conflict={false}
        />
      </MessagesProvider>,
    );
    const user = userEvent.setup();
    expect(screen.queryByText(en.savingEndsReviewAssignments)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Grant-work access/ }));
    await user.click(screen.getByRole("option", { name: /^No grant-work access/ }));
    expect(screen.getByText(en.savingEndsReviewAssignments)).toBeVisible();
    expect(save).not.toHaveBeenCalled();

    for (const label of [/^Reviewer/, /^Program manager/]) {
      await user.click(screen.getByRole("button", { name: /Grant-work access/ }));
      await user.click(screen.getByRole("option", { name: label }));
      expect(screen.queryByText(en.savingEndsReviewAssignments)).not.toBeInTheDocument();
    }
  },
);

it("renders ConflictBanner with View latest and recovery actions when member access conflicts", async () => {
  const onKeepDraft = vi.fn();
  const onLoadLatest = vi.fn();
  render(
    <MessagesProvider messages={{ team: en }}>
      <EditForm
        member={{
          ...teamFixture.members[1]!,
          administration: "administrator",
          role: "program_manager",
        }}
        team={teamFixture}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onChange={vi.fn()}
        onKeepDraft={onKeepDraft}
        onLoadLatest={onLoadLatest}
        conflict
      />
    </MessagesProvider>,
  );

  const user = userEvent.setup();
  expect(screen.getByRole("alert")).toHaveTextContent(en.draftConflictTitle);
  expect(screen.getByRole("button", { name: en.save })).toBeDisabled();

  await user.click(screen.getByRole("button", { name: en.viewLatest }));
  const latest = screen.getByRole("region", { name: en.latestSavedAccess });
  expect(latest).toHaveTextContent(en.administrator);
  expect(latest).toHaveTextContent(en.program_manager);

  await user.click(screen.getByRole("button", { name: en.keepDraft }));
  expect(onKeepDraft).toHaveBeenCalledOnce();

  await user.click(screen.getByRole("button", { name: en.loadLatest }));
  expect(onLoadLatest).toHaveBeenCalledOnce();
});

it("shows and keeps a committee reader's role unless another role is chosen", async () => {
  const save = vi.fn().mockResolvedValue(null);
  render(
    <MessagesProvider messages={{ team: en }}>
      <EditForm
        member={{ ...teamFixture.members[1]!, administration: "none", role: "committee_reader" }}
        team={teamFixture}
        onSave={save}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onChange={vi.fn()}
        conflict={false}
      />
    </MessagesProvider>,
  );
  const user = userEvent.setup();
  expect(screen.getByRole("button", { name: /Grant-work access/ })).toHaveTextContent(
    en.committee_reader,
  );

  await user.click(screen.getByRole("button", { name: /Organization responsibility/ }));
  await user.click(screen.getByRole("option", { name: /^Administrator/ }));
  await user.click(screen.getByRole("button", { name: en.save }));
  expect(save).toHaveBeenLastCalledWith({
    administration: "administrator",
    role: "committee_reader",
  });

  await user.click(screen.getByRole("button", { name: /Grant-work access/ }));
  await user.click(screen.getByRole("option", { name: /^Reviewer/ }));
  await user.click(screen.getByRole("button", { name: en.save }));
  expect(save).toHaveBeenLastCalledWith({ administration: "administrator", role: "reviewer" });
});

it("offers committee readership only to a member who holds it", async () => {
  render(
    <MessagesProvider messages={{ team: en }}>
      <EditForm
        member={{ ...teamFixture.members[1]!, role: "reviewer" }}
        team={teamFixture}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onChange={vi.fn()}
        conflict={false}
      />
    </MessagesProvider>,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: /Grant-work access/ }));
  const options = screen.getAllByRole("option");
  expect(options).toHaveLength(3);
  [en.program_manager, en.reviewer, en.member].forEach((label, index) =>
    expect(options[index]).toHaveAccessibleName(new RegExp(`^${label} `)),
  );
});

it("shows a conflicting draft's committee readership without offering it", async () => {
  render(
    <MessagesProvider messages={{ team: en }}>
      <EditForm
        member={{ ...teamFixture.members[1]!, administration: "none", role: "reviewer" }}
        team={teamFixture}
        draft={{ administration: "none", role: "committee_reader" }}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onChange={vi.fn()}
        onKeepDraft={vi.fn()}
        onLoadLatest={vi.fn()}
        conflict
      />
    </MessagesProvider>,
  );
  const role = screen.getByRole("button", { name: /Grant-work access/ });
  expect(role).toHaveTextContent(en.committee_reader);
  await userEvent.setup().click(role);
  expect(screen.getByRole("option", { name: /^Committee reader/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});
