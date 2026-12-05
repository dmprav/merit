import type { z } from "zod";

import { sha256Hex } from "@merit/crypto";
import { readTransaction, type Database } from "@merit/db";
import { pageOf } from "@merit/db/paging";
import type { Actor } from "@merit/identity";

import { teamInput, organizationIdInput, invitationTokenInput } from "../../api/identifiers";
import {
  accessRequestPageInput,
  teamPageInput,
  teamHistoryInput,
  invitationPageInput,
  teamEventInput,
  workspacePageInput,
  type Workspace,
} from "../../api/queries";
import type { TeamService, WorkspaceDiscoveryService } from "../../api/service";
import { invitationProblem } from "../../domain/index";
import type { Dependencies } from "../dependencies";
import { createExecution, organizationResult } from "../execution";
import { findInvitation } from "../persistence/invitations";
import { listAccessRequests } from "../persistence/queries/access-requests";
import * as persistence from "../persistence/queries/provisioning";
import { listWorkspaces } from "../persistence/queries/workspaces";
import { readScoped } from "../persistence/tenant";
import { fail } from "../result";
import * as team from "./team";

export const createQueries = (
  dependencies: Pick<Dependencies, "database" | "isOperator" | "verifiedEmails">,
) => {
  const { runAsOperator, canAdminister } = createExecution(dependencies);
  return {
    canAdminister,
    accessRequests: (actor: Actor, input: z.input<typeof accessRequestPageInput> = {}) =>
      runAsOperator(actor, () => {
        const parsed = accessRequestPageInput.safeParse(input);
        if (!parsed.success) {
          return fail("invalid_input");
        }
        return dependencies.database((db) =>
          readTransaction(db, (tx) => listAccessRequests(tx, parsed.data)),
        );
      }),

    list: async (actor: Actor) => {
      if (!(await canAdminister(actor))) {
        return { status: "forbidden" } as const;
      }
      return {
        status: "ok",
        value: await dependencies.database((db) =>
          readScoped(db, { kind: "organization_directory" }, (tx) =>
            persistence.listOrganizations(tx),
          ),
        ),
      } as const;
    },

    read: (actor: Actor, input: { organizationId: string }) =>
      runAsOperator(actor, () => {
        const parsed = organizationIdInput.safeParse(input);
        if (!parsed.success) {
          return fail("invalid_input");
        }

        return dependencies.database((db) =>
          readScoped(
            db,
            { kind: "provision", organizationId: parsed.data.organizationId },
            async (tx) =>
              (await persistence.readOrganization(tx, parsed.data.organizationId)) ??
              fail("not_found"),
          ),
        );
      }),

    invitation: (actor: Actor, input: { token: string }) =>
      organizationResult(() => readInvitation(dependencies, actor, input)),

    ...createOrganizationWorkspaceQueries(dependencies),
    ...createTeamQueries(dependencies),

    workspaces: async (actor: Actor) => ({
      status: "ok" as const,
      value: await dependencies.database((db) =>
        readScoped(db, { kind: "discovery", userId: actor.userId }, (tx) =>
          listWorkspaces(tx, actor.userId),
        ),
      ),
    }),
  };
};

export const createOrganizationWorkspaceQueries = ({
  database,
}: Pick<Dependencies, "database">): Pick<
  WorkspaceDiscoveryService,
  "readWorkspace" | "workspacesPage"
> &
  Pick<TeamService, "membersPage"> => ({
  readWorkspace: (actor, slug) => database((db) => getWorkspace(db, actor, slug)),

  workspacesPage: async (actor, input) => {
    const page = workspacePageInput.parse(input);
    const rows = await database((db) =>
      readScoped(db, { kind: "discovery", userId: actor.userId }, (tx) =>
        listWorkspaces(tx, actor.userId, undefined, page),
      ),
    );
    const { entries, next } = pageOf(rows, page.limit, (row) => row.id);
    return { status: "ok", value: entries, nextCursor: next };
  },

  membersPage: (actor, input) =>
    organizationResult(() =>
      database((db) => team.readMemberPage(db, actor.userId, teamPageInput.parse(input))),
    ),
});

export const getWorkspace = (
  db: Database,
  actor: Actor,
  slug?: string,
): Promise<Workspace | null> =>
  readScoped(
    db,
    slug === undefined
      ? { kind: "discovery", userId: actor.userId }
      : { kind: "workspace", userId: actor.userId, slug },
    async (tx) => (await listWorkspaces(tx, actor.userId, slug))[0] ?? null,
  );

const readInvitation = async (
  dependencies: Pick<Dependencies, "database" | "verifiedEmails">,
  actor: Actor,
  input: { token: string },
) => {
  const parsed = invitationTokenInput.safeParse(input);
  if (!parsed.success) {
    return fail("not_found");
  }

  const hash = await sha256Hex(parsed.data.token);
  const [record, emails] = await Promise.all([
    dependencies.database((db) =>
      readScoped(
        db,
        { kind: "invitation", tokenHash: hash },
        async (tx) => (await findInvitation(tx, hash)) ?? fail("not_found"),
      ),
    ),
    dependencies.verifiedEmails(actor),
  ]);
  const problem = invitationProblem(record.invitation, emails, new Date());
  if (problem) {
    return fail(problem);
  }

  return {
    organization: record.organization,
    accepted: !!record.invitation.acceptedAt,
    administration: record.invitation.administration,
    role: record.invitation.role,
  };
};

const createTeamQueries = (dependencies: Pick<Dependencies, "database">) => {
  return {
    teamOverview: (actor: Actor, input: z.input<typeof teamInput>) =>
      organizationResult(() =>
        dependencies.database((db) =>
          team.readTeamOverview(db, teamInput.parse(input).workspaceSlug, actor.userId),
        ),
      ),

    invitationsPage: (actor: Actor, input: z.input<typeof invitationPageInput>) =>
      organizationResult(() =>
        dependencies.database((db) =>
          team.readInvitationPage(db, actor.userId, invitationPageInput.parse(input)),
        ),
      ),

    teamHistoryPage: (actor: Actor, input: z.input<typeof teamHistoryInput>) =>
      organizationResult(() =>
        dependencies.database((db) =>
          team.readHistoryPage(db, actor.userId, teamHistoryInput.parse(input)),
        ),
      ),

    teamEvent: (actor: Actor, input: z.input<typeof teamEventInput>) =>
      organizationResult(() =>
        dependencies.database((db) =>
          team.readEventContent(db, actor.userId, teamEventInput.parse(input)),
        ),
      ),

    team: (actor: Actor, input: z.infer<typeof teamInput>) =>
      organizationResult(async () => {
        const parsed = teamInput.safeParse(input);
        if (!parsed.success) {
          return fail("invalid_input");
        }
        return dependencies.database((db) =>
          team.readTeam(db, parsed.data.workspaceSlug, actor.userId),
        );
      }),
  };
};
