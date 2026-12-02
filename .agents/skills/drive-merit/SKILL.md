---
name: drive-merit
description: Drive Storybook stories and the live Merit demo or workspace application deterministically to verify UI behavior, accessibility, keyboard focus, and user flows. Follows Launch -> Doctor -> Drive -> Evidence -> Cleanup using `vp run services:start`, `vp run ui:verify`, and user-POV feature maps. Use when verifying UI changes, reproducing browser bugs, or inspecting rendered states across desktop and mobile viewports.
---

# Drive Merit

Verify Storybook stories and live Merit application flows deterministically from a user's
point of view. Pair this skill with [UI verification](../../../docs/guides/ui-verification.md#verification).

## 1. Launch

Choose the smallest surface that proves the changed behavior:

- **Storybook:** Use a story to check a component in a specific state.
- **Live routes:** Start services with `vp run services:start` and check the route
  when navigation, access, or persistence matters. The runner provisions an isolated database.
- **Interactive multi-step exploration:** When a workflow requires multi-step interaction
  (creating records, switching personas, checking Mailpit), work inside an isolated worktree
  created from the branch or commit under verification (`vp run worktree:create <slug> --base <rev>`,
  not default `origin/main`) and launch `vp run storybook`, `vp run dev`, or
  `vp run dev:workspace`. Because `worktree:create` checks out `<rev>` without uncommitted edits,
  commit or transfer uncommitted changes into the worktree first (or run interactively in the
  current checkout when inspecting uncommitted local changes).

## 2. Doctor

Before debugging an unexpected failure, confirm the runtime environment is healthy:

1. **Playwright engines:** Follow the [browser installation instructions](../../../docs/guides/verification.md#browser-compatibility)
   if Playwright reports a missing browser.
2. **Local services:** For live routes or interactive work, start the services
   with `vp run services:start`. Open Mailpit on `http://127.0.0.1:8025` when
   checking delivery.
3. **Interactive workspace data:** Follow [worktree database initialization](../../../docs/guides/development.md#initialize-the-worktree-database).
   A live `ui:verify` route creates its own database. For an interactive reset,
   use the isolated worktree with any exported `DATABASE_URL` unset. Confirm
   before resetting shared primary-checkout data: its default reset removes
   PostgreSQL and SeaweedFS volumes, including sibling worktree databases.
4. **Fresh Storybook build:** `vp run ui:verify` automatically runs the cached
   `vp run @merit/storybook#build`. Set `MERIT_STORYBOOK_PREBUILT=1` only when reusing a
   just-built `tooling/storybook/dist`.

## 3. Drive

Select the story or route in the [CLI examples and output guide](../../../docs/guides/ui-verification.md#deterministic-cli-verification-uiverify).
Use separate output directories when runs overlap. For a pixel comparison, follow
the [visual baseline procedure](../../../docs/guides/ui-verification.md#review-visual-changes).

When driving interactive flows in Playwright or a browser:

- **Query by accessible role and name only** (`getByRole`, `getByLabel`, `getByText`). Never
  rely on CSS module hashes, DOM structure, or pixel coordinates.
- **Switch local personas in `workspace` mode** via the **Open TanStack Devtools** button ->
  **Merit** tab (`Dana Reed`, `Robin Ellis`, `Merit operator`, `Invitation recipient`) or the
  `merit-local-person` cookie (`manager`, `reviewer`, `operator`, `recipient`).
- **Wait on observable readiness:** wait for `main` focus on route transitions,
  `[data-story-ready="true"]` on Storybook iframes, and absence of `[data-entering]` /
  `[data-exiting]` rather than fixed sleeps.
- **Compact navigation:** on mobile (`<= 600px`), open the navigation drawer with button
  `Open navigation` and close it with `Close navigation`.

### Feature maps (user POV)

Read the matching map before driving an area so routes, ARIA handles, and gotchas stay exact:

| Area                                            | Feature map                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| Rounds, criteria, budget, workspace activity    | [Grantmaking and rounds](features/grantmaking-and-rounds.md)     |
| Applications intake, reviews, reviewer work     | [Applications and reviews](features/applications-and-reviews.md) |
| Funding recommendations, drafts, budget preview | [Recommendations](features/recommendations.md)                   |
| Shared contacts, team membership, invitations   | [Contacts and team](features/contacts-and-team.md)               |
| Marketing site, docs, demo entry, sign-in       | [Public demo and access](features/public-demo-and-access.md)     |
| Operator console, org provisioning, Mailpit     | [Admin and provisioning](features/admin-and-provisioning.md)     |
| Demo Merit AI panel and assistant HTTP API      | [Merit AI assistant](features/merit-ai-assistant.md)             |

## 4. Evidence

Open the current report, confirm the destination and checks completed for each
target, and inspect its screenshots beside the named precedent at the same viewport.
Record the comparison and any gaps. After an interrupted run or an output lock
failure, rerun before relying on files left in that directory. For container
comparisons, inspect the container result and its image differences.

## 5. Cleanup

- Check the terminal for cleanup errors from the runner.
- Stop any interactive development servers you started.
- Before [cleaning up a temporary worktree](../../../docs/guides/development.md#clean-up-or-recover-a-worktree),
  preserve the changes or commits you need.
