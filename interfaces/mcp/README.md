# Developing MCP tools

MCP adapts Merit's shared business operations for authenticated clients. The
[MCP guide](../../docs/guides/mcp.md) describes the public contract, permissions,
and recovery behavior. [MCP operations](../../docs/guides/mcp-operations.md)
covers provider configuration and live access verification.

## Add or change a tool

Define each tool in the owning capability's server-side `ai` package. Keep its
description, input and result schemas, and argument translation together. Inject
the authenticated actor and the operations it uses. For example,
[Applications](../../capabilities/applications/ai/src/tools.ts) adapts application
intake commands, while [Grantmaking](../../capabilities/grantmaking/ai/src/tools.ts)
presents cross-capability queries such as the applications associated with a contact.
The owning business operation checks permissions and revision preconditions.

Use the capability factory directly in a first-party feature. For example,
`createReviewerTools(actor, reviewer)` from `@merit/reviews-ai` exposes the
reviewer's participation tools. Manager review tools have a separate factory.
The MCP SDK and Assistant validate arguments before calling `executeParsed` in
the [tool runtime](../../foundation/ai/src/tool.ts). The runtime projects results
through the published schema and returns safe diagnostics for unexpected
operation failures and invalid results.

For a workspace tool shared with Assistant, include its capability factory in the
[workspace catalog](../../capabilities/grantmaking/ai/src/workspace.ts) and register
its assistant access, typed preview steps, and any description or server-bound
argument in the [assistant policy](../../capabilities/assistant/ai/src/policy.ts).
Describe the records and permissions used by a successful tool in its
[typed receipt projection](../../capabilities/assistant/ai/src/evidence.ts).
The [MCP catalog](src/app/tools.ts) also publishes tools specific to external clients.
Assign each published tool its OAuth scope and client hints in the [publication policy](src/app/publication.ts).
The [MCP server](src/app/server.ts) enforces the scope and formats protocol
responses. Workspace discovery also reports the remote client's granted scopes.
[Application assembly](../../app/src/server/mcp.server.ts) supplies each factory's
operations and the request's verified identity.

## Verify behavior

Run `vp run @merit/mcp#test`. Dispatch tests exercise tools through the TanStack MCP HTTP client
and request handler with injected operations. Assert the intended business action,
original revision, verified actor, and presented result independently of the
registration table. Include payload-bearing commands as well as empty lifecycle
transitions.

Run the owning module's tests when changing shared schemas, and
`vp run architecture` after moving code or changing dependencies. The
[verification guide](../../docs/guides/verification.md#verification) covers type
checks and database integration tests for persisted behavior.

## Evaluate how an assistant uses the catalog

With PostgreSQL running (`docker compose up -d --wait postgres`), run the scripted
scenarios from the repository root. The default uses scripted controls and
consumes no model quota.

```sh
vp run eval mcp
vp run eval mcp --workflow contacts
vp run eval mcp --tool invite_reviewer --list
vp run eval mcp --case track-unassigned --case compose-invite
vp run eval mcp --case compose-invite --trials 3
```

Use `--list` to preview any selection without starting PostgreSQL or a model.
A tool filter includes cases that exercise the tool and related cases where
calling it would be a mistake. Repeat a filter to include multiple values.
Combine different filters to narrow the selection.

For a live run, add the client and a model available with your CLI login, for
example `vp run eval mcp codex MODEL --tool invite_reviewer` or
`vp run eval mcp claude MODEL --workflow contacts`. To use API billing, add
`--api-key` and set `OPENAI_API_KEY` (Codex) or `ANTHROPIC_API_KEY` (Claude).

Claude Code can include the subscription operator’s email in model context.
For subscription trials the runner identifies the fictional user from the
Merit connection in a system instruction. The scenario prompt stays the same.

Each trial starts with fresh data and the actor and scopes from its workflow
definition. `--trials` accepts 1 to 1,000 trials per scenario and defaults to one.
The scripted client discovers records and revisions through the published tools.
The report saves after each trial and grades three things
separately: the observed calls and responses, any checked changes to stored data
or sent messages, and the final reply. A reply can pass its automated checks
and still need human review. The report includes the criterion for that review.

Reports live under `.tmp/evals/mcp/`. To finish an interrupted run, pass its
report path alone with `vp run eval mcp --resume REPORT.json`. The command
reuses the saved selection, trial count, and runner configuration. Run it from
the original revision and worktree contents. For live runs, use the same
installed Codex or Claude client and login. Resume checks the repository source
and recorded runner inputs. The installed CLI binary and account are outside
that check. Completed grades stay in the report and each unsaved trial starts
from a fresh fixture.

For a comparison, use the same case selection, fixtures, grader, and trial count
in two complete runs. Live runs may use different clients, login modes, models,
or versions of Merit's tool descriptions and schemas. Scenario wording belongs
to the case and stays fixed between runs. Run
`vp run eval report mcp BASE.json CANDIDATE.json` for detailed output or add
`--markdown` for summary tables. Older reports still open and compare with
matching older runs.

Pass@1 is the number of fully passed trials divided by saved trials. The
all-trials rate counts cases that passed every trial among cases with all trials
saved. Reports show pending reply assessments and flagged trials separately.

Add scenarios to the owning workflow’s `.cases.ts` file alongside its
[fixtures and graders](../../app/tests/evals/mcp/workflows). Each definition
names a preparer, supplies the prompt and expected outcomes, and lists related
tools. Held-out wording variants share the original preparer and grants. The
[inventory](../../app/tests/evals/mcp/registry.ts) combines the workflows for
selection and reporting.

## Use workspace tools in a Merit AI conversation

The [assistant catalog](../../capabilities/assistant/ai/src/catalog.ts) binds the signed-in actor and
workspace on the server. Discovery returns that workspace, and reviewer lookups
use its slug even when the model omits it. Account-level demo provisioning is
available only through onboarding and MCP. The catalog keeps the permissions
used by each result and includes record and version references for evidence.
The turn runtime stores write previews and presents them for approval. Execute
rebuilds the preview from current records before invoking the capability command.
