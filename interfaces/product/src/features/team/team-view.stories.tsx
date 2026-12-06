import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, mocked, spyOn, waitFor, within } from "storybook/test";

import type { AssistantCommand } from "@merit/assistant/wire";
import { teamFixture } from "@merit/organizations-web/testing";
import { WorkflowRefreshRetryDelays } from "@merit/query/refresh";
import { ApplicationPage, ApplicationStage } from "@merit/ui/application-shell";

import { StoryEnvironment } from "../../../tests/storybook";
import { MeritAiSettings } from "../workspace/merit-ai-settings";
import {
  readTeam,
  inviteMember,
  changeMember,
  removeMember,
  revokeMemberInvitation,
  resendMemberInvitation,
} from "./data/server/team.functions";
import { TeamView } from "./team-view";

const meta = {
  title: "Features/Team/Manage team",
  tags: ["!autodocs"],
  component: TeamView,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: { initial: teamFixture },
  decorators: [
    (Story) => (
      <StoryEnvironment path="/app/alder/settings/members">
        <ApplicationStage>
          <ApplicationPage
            width="full"
            locationKey="team"
            breadcrumb={null}
            breadcrumbLabel="Breadcrumb"
          >
            <Story />
          </ApplicationPage>
        </ApplicationStage>
      </StoryEnvironment>
    ),
  ],
  beforeEach: ({ args }) => {
    let team = structuredClone(args.initial);
    mocked(readTeam)
      .mockReset()
      .mockImplementation(async () => ({ status: "ok", value: team }));
    mocked(inviteMember)
      .mockReset()
      .mockImplementation(async ({ data }) => {
        team = {
          ...team,
          invitations: [
            ...team.invitations,
            {
              id: data.requestId,
              email: data.email,
              administration: data.administration,
              role: data.role,
              invitedBy: team.subject.userId,
              delivery: "sent",
              expiresAt: new Date("2099-11-16T10:00:00Z"),
            },
          ],
        };

        return { status: "ok", value: { invitationId: data.requestId } };
      });
    mocked(changeMember)
      .mockReset()
      .mockImplementation(async ({ data }) => {
        team = {
          ...team,
          members: team.members.map((member) =>
            member.userId === data.userId
              ? {
                  ...member,
                  administration: data.administration,
                  role: data.role,
                  version: member.version + 1,
                }
              : member,
          ),
          invitations:
            data.administration === "none"
              ? team.invitations.filter((invitation) => invitation.invitedBy !== data.userId)
              : team.invitations,
        };

        return {
          status: "ok",
          value: {
            userId: data.userId,
            membershipId: data.expectedMembershipId,
            membershipVersion: data.expectedMembershipVersion + 1,
            removed: false,
          },
        };
      });
    mocked(removeMember)
      .mockReset()
      .mockImplementation(async ({ data }) => {
        team = {
          ...team,
          members: team.members.filter((member) => member.userId !== data.userId),
          invitations: team.invitations.filter(
            (invitation) => invitation.invitedBy !== data.userId,
          ),
        };
        return {
          status: "ok",
          value: {
            userId: data.userId,
            membershipId: data.expectedMembershipId,
            membershipVersion: null,
            removed: true,
          },
        };
      });
    mocked(revokeMemberInvitation)
      .mockReset()
      .mockImplementation(async ({ data }) => {
        team = {
          ...team,
          invitations: team.invitations.filter((invitation) => invitation.id !== data.invitationId),
        };
        return { status: "ok", value: { invitationId: data.invitationId } };
      });
    mocked(resendMemberInvitation)
      .mockReset()
      .mockImplementation(async ({ data }) => {
        team = {
          ...team,
          invitations: team.invitations.map((invitation) =>
            invitation.id === data.invitationId
              ? { ...invitation, delivery: "sent", expiresAt: new Date("2099-11-16T10:00:00Z") }
              : invitation,
          ),
        };

        return {
          status: "ok",
          value: { invitationId: data.invitationId, replacesInvitationId: data.invitationId },
        };
      });
  },
} satisfies Meta<typeof TeamView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Owner: Story = {
  args: { settings: <MeritAiSettings slug="alder" /> },
  beforeEach: () => {
    let enabled = false;
    const original = globalThis.fetch;
    const mock = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input !== "/api/assistant/alder" || typeof init?.body !== "string") {
        return original(input, init);
      }
      const command = JSON.parse(init.body) as AssistantCommand;
      if (command.action === "set_consent") {
        enabled = command.enabled;
      }
      return Response.json({ configured: true, enabled, provider: "Anthropic", model: null });
    });
    return () => mock.mockRestore();
  },
  play: async ({ canvas }) => {
    const settings = within(canvas.getByRole("region", { name: "Merit AI" }));
    const directory = within(canvas.getByRole("region", { name: "Workspace directory" }));
    await expect(settings.getByRole("heading", { name: "Merit AI", level: 2 })).toBeVisible();
    await expect(await settings.findByRole("button", { name: "Enable Merit AI" })).toBeEnabled();
    await expect(
      directory.getByRole("heading", { name: "Workspace directory", level: 2 }),
    ).toBeVisible();
    await expect(directory.getByRole("tab", { name: /^Members/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(directory.getByRole("tab", { name: /^Invitations/ })).toBeVisible();
  },
};
export const OwnerAccess: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Dana Reed" }));
    await userEvent.click(body.getByRole("menuitem", { name: "Edit access" }));
    const dialog = within(await body.findByRole("dialog"));
    const responsibility = dialog.getByRole("textbox", { name: "Organization responsibility" });
    await expect(responsibility).toHaveValue("Owner");
    await expect(responsibility).toHaveAttribute("readonly");
    await expect(responsibility).toHaveAccessibleDescription(
      "Contact the Merit operator for ownership changes.",
    );
    await userEvent.click(responsibility);
    await expect(responsibility).toHaveFocus();
  },
};
export const DisabledAccount: Story = {
  args: {
    initial: {
      ...teamFixture,
      members: teamFixture.members.map((member, index) =>
        index === 1 ? { ...member, active: false } : member,
      ),
    },
  },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("row", { name: /Morgan Lee/ });
    const cells = within(row).getAllByRole("cell");
    await expect(cells[0]).not.toHaveTextContent("Account disabled");
    await expect(cells[3]).toHaveTextContent("Account disabled");
  },
};
export const LongAndMissingIdentity: Story = {
  parameters: {
    docs: {
      description: {
        story:
          "Boundary case for nullable identity data. Normal invitation acceptance records an email; this fixture deliberately omits both name and email to exercise the fallback.",
      },
    },
  },
  args: {
    initial: {
      ...teamFixture,
      members: [
        {
          ...teamFixture.members[0]!,
          name: "Alexandria Montgomery-Worthington",
          email: "alexandria.montgomery-worthington@community-partnerships.example.org",
        },
        { ...teamFixture.members[1]!, name: null, email: null },
      ],
    },
  },
};
export const Invitations: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("table", { name: "Members" })).toBeVisible();
    await userEvent.click(canvas.getByRole("tab", { name: /Invitations/ }));
    await expect(canvas.queryByRole("table", { name: "Members" })).not.toBeInTheDocument();
    await expect(canvas.getByRole("table", { name: "Invitations" })).toBeVisible();
  },
};
const baseInvitation = teamFixture.invitations[0]!;
export const DeliveryStates: Story = {
  args: {
    initial: {
      ...teamFixture,
      invitations: [
        { ...baseInvitation, id: "sent", delivery: "sent" },
        {
          ...baseInvitation,
          id: "unconfirmed",
          email: "pending@example.test",
          delivery: "pending",
        },
        {
          ...baseInvitation,
          id: "failed",
          email: "alexandria.montgomery-worthington@community-partnerships.example.org",
          delivery: "failed",
        },
        {
          ...baseInvitation,
          id: "expired",
          email: "morgan@example.test",
          expiresAt: new Date("2020-01-01"),
          delivery: "pending",
        },
      ],
    },
  },
  play: async (context) => {
    await Invitations.play!(context);
    const { canvas } = context;
    await expect(canvas.getByText("Awaiting acceptance", { exact: true })).toBeVisible();
    await expect(canvas.getByText("Sending unconfirmed", { exact: true })).toBeVisible();
    await expect(canvas.getByText("Email sending failed", { exact: true })).toBeVisible();
    await expect(canvas.getByText("Expired", { exact: true })).toBeVisible();
  },
};
export const FailedAndExpired: Story = {
  args: {
    initial: {
      ...teamFixture,
      invitations: [{ ...baseInvitation, delivery: "failed", expiresAt: new Date("2020-01-01") }],
    },
  },
  play: async (context) => {
    await Invitations.play!(context);
    const { canvas } = context;
    await expect(canvas.queryByText("Email sending failed")).not.toBeInTheDocument();
    await expect(canvas.getByText("Expired", { exact: true })).toBeVisible();
    await expect(canvas.queryByText("Awaiting acceptance")).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: /Actions for invitation/ })).toBeVisible();
  },
};
export const SendingUnconfirmed: Story = {
  args: {
    initial: {
      ...teamFixture,
      invitations: [{ ...baseInvitation, delivery: "pending" }],
    },
  },
  play: async (context) => {
    await Invitations.play!(context);
    const { canvas } = context;
    await expect(canvas.getByText("Sending unconfirmed")).toBeVisible();
    await expect(canvas.queryByText("Awaiting acceptance")).not.toBeInTheDocument();
  },
};
export const RestrictedAdministration: Story = {
  args: {
    initial: {
      ...teamFixture,
      subject: {
        ...teamFixture.subject,
        userId: "admin",
        administration: "administrator",
        role: "member",
      },
      invitations: [{ ...baseInvitation, administration: "administrator" }],
    },
  },
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByRole("table", { name: "Members" })).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Actions for Dana Reed" }),
    ).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Actions for Morgan Lee" })).toBeVisible();
    await Invitations.play!(context);
    await expect(
      canvas.queryByRole("button", { name: /Actions for invitation/ }),
    ).not.toBeInTheDocument();
  },
};
export const EmptyInvitations: Story = {
  args: { initial: { ...teamFixture, invitations: [] } },
  play: Invitations.play,
};
export const ReadOnly: Story = {
  args: {
    initial: {
      ...teamFixture,
      subject: { ...teamFixture.subject, administration: "none" },
      invitations: [],
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("table", { name: "Members" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Invite member" })).not.toBeInTheDocument();
  },
};
export const InviteMember: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole("button", { name: "Invite member" }, { timeout: 3000 }),
    );
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(
      await body.findByRole("dialog", { name: "Invite member" }, { timeout: 3000 }),
    );
    await userEvent.click(dialog.getByRole("textbox", { name: "Email address" }));
    await userEvent.paste("leah@example.test");
  },
};
export const InviteReviewer: Story = {
  args: {
    initial: {
      ...teamFixture,
      subject: {
        ...teamFixture.subject,
        userId: "admin",
        administration: "administrator",
        role: "member",
      },
    },
  },
  play: async (context) => {
    await InviteMember.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await context.userEvent.click(body.getByRole("button", { name: /Grant-work access/ }));
    await context.userEvent.click(body.getByRole("option", { name: /^Reviewer/ }));
    await expect(body.getByRole("button", { name: /Reviewer Grant-work access/ })).toBeVisible();
  },
};
export const InvitationValidation: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Invite member" }));
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Invite member" }));

    await expect(dialog.getByRole("textbox", { name: "Email address" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  },
};
export const InvitationFailure: Story = {
  beforeEach: () => {
    mocked(inviteMember).mockResolvedValueOnce({ status: "unavailable" });
  },
  play: async (context) => {
    await InviteMember.play!(context);
    const dialog = within(
      await within(context.canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Invite member" }));

    await expect(await dialog.findByRole("alert")).toHaveTextContent("Your entries are preserved");
    await expect(dialog.getByRole("textbox", { name: "Email address" })).toHaveValue(
      "leah@example.test",
    );
  },
};
export const EditingAccess: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Actions for Morgan Lee" }));
    await userEvent.click(body.getByRole("menuitem", { name: "Edit access" }));

    await waitFor(async () =>
      expect(body.getByRole("dialog", { name: "Edit access for Morgan Lee" })).toBeVisible(),
    );
  },
};
export const DemotionConsequences: Story = {
  play: async (context) => {
    await EditingAccess.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole("dialog"));
    await context.userEvent.click(
      dialog.getByRole("button", { name: /Organization responsibility/ }),
    );
    await context.userEvent.click(body.getByRole("option", { name: /^Member/ }));

    await expect(dialog.getByText("Saving revokes 1 invitation.")).toBeVisible();
    await expect(dialog.queryByText("colleague@example.test")).not.toBeInTheDocument();
  },
};
export const ManyAffectedInvitations: Story = {
  args: {
    initial: {
      ...teamFixture,
      invitations: Array.from({ length: 30 }, (_, index) => ({
        ...teamFixture.invitations[0]!,
        id: `invitation-${index}`,
        email: `colleague-${index + 1}@example.test`,
      })),
    },
  },
  play: async (context) => {
    await EditingAccess.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    const parent = within(body.getByRole("dialog", { name: "Edit access for Morgan Lee" }));
    await context.userEvent.click(
      parent.getByRole("button", { name: /Organization responsibility/ }),
    );
    await context.userEvent.click(body.getByRole("option", { name: /^Member/ }));
    await expect(parent.getByText("Saving revokes 30 invitations.")).toBeVisible();
    await expect(parent.queryByRole("list")).not.toBeInTheDocument();
    await expect(parent.queryByRole("tooltip")).not.toBeInTheDocument();
  },
};

export const StaleAccess: Story = {
  beforeEach: () => {
    mocked(changeMember).mockResolvedValueOnce({ status: "conflict" });
  },
  play: async (context) => {
    await EditingAccess.play!(context);
    const dialog = within(
      await within(context.canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Save access" }));

    await expect(await dialog.findByRole("alert")).toHaveTextContent("Check the current details");
  },
};
export const RemovalConsequences: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Actions for Morgan Lee" }));
    await userEvent.click(body.getByRole("menuitem", { name: "Remove from organization" }));

    await expect(await body.findByRole("dialog")).toHaveTextContent(
      "This also revokes 1 invitation they sent",
    );
  },
};
export const Removing: Story = {
  beforeEach: () => {
    mocked(removeMember).mockImplementation(() => new Promise(() => {}));
  },
  play: async (context) => {
    await RemovalConsequences.play!(context);
    const dialog = within(
      await within(context.canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Remove from organization" }));

    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  },
};
export const RemovalFailure: Story = {
  beforeEach: () => {
    mocked(removeMember).mockResolvedValueOnce({ status: "unavailable" });
  },
  play: async (context) => {
    await RemovalConsequences.play!(context);
    const dialog = within(
      await within(context.canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Remove from organization" }));

    await waitFor(async () => expect(await dialog.findByRole("alert")).toBeVisible());
    await expect(dialog.getByText(/This also revokes 1 invitation they sent/)).toBeVisible();
  },
};
export const SavedButRefreshFailed: Story = {
  decorators: [
    (Story) => (
      <WorkflowRefreshRetryDelays value={[0, 0]}>
        <Story />
      </WorkflowRefreshRetryDelays>
    ),
  ],
  beforeEach: () => {
    // The first read and both quiet retries fail, so the failure is reported.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      mocked(readTeam).mockRejectedValueOnce(new Error("Preview refresh failure"));
    }
  },
  play: async (context) => {
    await InviteMember.play!(context);
    const dialog = within(
      await within(context.canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Invite member" }));

    const toast = await within(context.canvasElement.ownerDocument.body).findByRole(
      "alertdialog",
      { name: "Saved, but the latest team could not be loaded." },
      { timeout: 3000 },
    );
    await expect(mocked(readTeam)).toHaveBeenCalledTimes(3);
    await expect(within(toast).getByRole("button", { name: "Refresh" })).toBeEnabled();
    await expect(context.canvas.getByRole("button", { name: "Invite member" })).toBeEnabled();
  },
};

export const RoleChoices: Story = {
  play: async (context) => {
    await OwnerAccess.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await context.userEvent.click(body.getByRole("button", { name: /Grant-work access/ }));
    await expect(body.getByRole("option", { name: /^Program manager/ })).toHaveAccessibleName(
      "Program manager Can view and edit all grant work.",
    );
    await expect(body.getByRole("option", { name: /^No grant-work access/ })).toHaveAccessibleName(
      "No grant-work access Cannot view or edit grant work.",
    );
  },
};
export const ResumeAccess: Story = {
  play: async (context) => {
    await EditingAccess.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await context.userEvent.click(body.getByRole("button", { name: /Grant-work access/ }));
    await context.userEvent.click(body.getByRole("option", { name: /^Program manager/ }));
    await context.userEvent.click(
      within(await body.findByRole("dialog")).getByRole("button", { name: "Close" }),
    );
    const trigger = context.canvas.getByRole("button", { name: "Actions for Morgan Lee" });
    await expect(trigger).toHaveAttribute("data-draft");
    await context.userEvent.click(trigger);
    await waitFor(() =>
      expect(body.getByRole("menuitem", { name: "Resume editing access" })).toBeVisible(),
    );
    await expect(
      context.canvas.queryByRole("button", { name: "Resume editing access" }),
    ).not.toBeInTheDocument();
  },
};

const reviewerTeam = {
  ...teamFixture,
  members: teamFixture.members.map((member) =>
    member.userId === "admin" ? { ...member, role: "reviewer" as const } : member,
  ),
};

export const ReviewAccessLoss: Story = {
  args: { initial: reviewerTeam },
  play: async (context) => {
    await EditingAccess.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await context.userEvent.click(body.getByRole("button", { name: /Grant-work access/ }));
    await context.userEvent.click(body.getByRole("option", { name: /^No grant-work access/ }));
    await expect(body.getByText(/Saving ends their review assignments/)).toBeVisible();
  },
};

export const ReviewerRemoval: Story = {
  args: { initial: reviewerTeam },
  play: RemovalConsequences.play,
};

export const CommitteeReaderAccess: Story = {
  args: {
    initial: {
      ...teamFixture,
      members: teamFixture.members.map((member) =>
        member.userId === "admin" ? { ...member, role: "committee_reader" as const } : member,
      ),
    },
  },
  play: async (context) => {
    await EditingAccess.play!(context);
    const body = within(context.canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole("dialog"));
    const role = dialog.getByRole("button", { name: /Grant-work access/ });
    await context.userEvent.click(role);
    await expect(body.getByRole("option", { name: /^Committee reader/ })).toHaveAccessibleName(
      "Committee reader Can view the team, not grant work. Team can’t give this role to others.",
    );
    await context.userEvent.keyboard("{Escape}");
    await expect(role).toHaveTextContent("Committee reader");
  },
};
