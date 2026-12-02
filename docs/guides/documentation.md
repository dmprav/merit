# Writing useful documentation

Documentation helps readers act and make informed choices. Organize it around
the questions they bring, with enough context to apply the answer.

## Start with the reader's purpose

Give each document a clear question to answer. Lead with the answer, then explain
what the reader needs to understand or do next. Group related ideas under headings
that make those answers easy to find.

Choose detail by its value to that task. Foundations explain direction and design;
workflows explain behavior; practical guides include prerequisites, commands,
expected results, and ways to continue when something needs attention. Link to
code and configuration for implementation details readers can verify there.

## Write guidance that carries forward

State the desired property, why it matters, and how it guides a choice. A useful
principle helps a contributor reason about a new situation. Examples make that
principle concrete; sources support claims and establish where they apply.

When a section teaches a reusable decision principle, give it a descriptive
heading and a short, bold opening statement that a reader can apply on its own.
Use the following prose for reasoning, examples, and links to detailed contracts.
Where a document also describes the current implementation, group
principles and system descriptions under separate headings so readers can
distinguish enduring guidance from the choices that currently fulfill it.

Use familiar language, consistent terms, and concrete actors, actions, and outcomes.
Explain constraints and uncertainty where they affect a reader's decision.

## Give knowledge a clear home

Choose a home by who needs the information, where they will look, and what change
would make it outdated. Keep project-wide understanding and tasks that span
packages in `docs/`. Keep local contracts and examples beside the code they explain.

| Home                               | Owns                                                                                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/foundations/`                | Direction and guidance across Merit: strategy, experience, architecture, and engineering principles.                                             |
| `docs/workflows/`                  | Business behavior: people, actions, rules, and outcomes; future design is explicitly separated.                                                  |
| `docs/domain/`                     | Grant-management concepts and practices, with supporting evidence.                                                                               |
| `docs/guides/`                     | Instructions for development and operating tasks.                                                                                                |
| `docs/decisions/`                  | Reasons and trade-offs behind consequential project choices.                                                                                     |
| Public guides in `interfaces/site` | Concepts, supported workflows, and examples for people using Merit.                                                                              |
| Package or module README           | How to use or extend that part of the codebase, when it needs an explanation.                                                                    |
| Public API JSDoc                   | Caller obligations, callback semantics, lifecycle behavior, and constraints types cannot express.                                                |
| Colocated MDX                      | Component selection, composition guidance, trade-offs, and embedded live examples.                                                               |
| Colocated stories                  | Executable fixtures, component states, interaction setup, and assertions.                                                                        |
| Implementation comments            | Reasons for nonobvious implementation choices.                                                                                                   |
| Agent instructions                 | `AGENTS.md` routes agents to guidance. `.agents/skills/` owns procedures and feature maps, and `.agents/tasks/` owns autonomous task protocols.  |
| `verifications/<pr>.md`            | Checks, gaps, and dismissed findings for one PR. See [Record verification](verification.md#record-verification).                                 |
| Contributor entry points           | `CONTRIBUTING.md` explains how to contribute, `SECURITY.md` how to report a vulnerability, and GitHub templates what to include in a submission. |
| GitHub issues and milestones       | Proposals, implementation work, sequencing, and progress.                                                                                        |

Add a local README when it answers a coherent reader task.
Use existing types, configuration, and examples for details they already explain.

Public guides explain customer tasks; operator procedures such as
[organization provisioning](organizations.md) belong in internal guides.
The [public-guide authoring instructions](../../interfaces/site/src/features/docs/README.md)
cover page composition, navigation, examples, and verification.

Use numbered steps for actions, tables for comparisons, and visible notes for
consequences. Give sections stable anchors for contextual links. Worked examples
can link to the fictional demo so readers can see and try the interface. Public
guides combine readable text and tables with focused, live component examples
rather than product screenshots; keep their instructions accurate as the interface
changes. Interactive examples use fictional data and clearly explain their local
state, as described in the public-guide authoring instructions.

Public guides teach the work people can carry out in the product. Link to relevant
sections from the interface and explain concepts in the terms people see there.
Keep requirements and consequences visible where people act, even when a guide
explains them more fully. Contributor workflows own agreed business behavior;
check implementation before describing that behavior as available in a user guide.

Contributor workflows own business prerequisites, authority, saved outcomes, and
recovery guarantees across interfaces. Keep detailed screen composition, control
placement, and example states beside the feature's components or stories, with a
link from the workflow. Public guides explain the current controls as steps for
the person doing the work. A layout change should not require rewriting the
business rules that it presents.

For UI components, guidance explains choices, JSDoc defines contracts, and stories
show behavior. MDX imports stories and generated API descriptions rather than
copying examples or prop lists. Story descriptions may briefly explain a scenario;
long-form conventions belong in MDX. Keep shared principles and business behavior
in their existing project-wide homes and link to them. The
[confirmation dialog guidance](../../foundation/ui/src/patterns/confirmation-dialog/confirmation-dialog.mdx)
demonstrates this split. Add MDX only when a reader needs authored guidance;
Autodocs remains sufficient for simple components. The [design-system export](../../tooling/storybook/design-system/README.md#keep-it-accurate)
generates card READMEs from export doc comments, props, and CSS. Edit the card
previews and brand book in `tooling/storybook/design-system/content/`.

The [documentation index](../README.md) is the starting map. Area indexes and
guides link to relevant local documentation, which can link back to project-wide
principles. Link each sibling Markdown document from its area index. Readers should be able to follow their task across these locations.

The [project README](../../README.md) introduces Merit and summarizes what readers
can try; workflow pages own the detailed rules. Strategy owns product direction;
milestones define delivery scope. Keep future design separate and explicitly marked
where readers might otherwise mistake it for available behavior.

State what readers need for the decision or step in front of them, including its
prerequisites and immediate consequences. Link to the owning document for the
full rule, state table, or command reference so contributors maintain it in one
place. Incorporate research findings into the concepts or decisions they support,
keeping the relevant evidence and uncertainty.

Decision records open with an H1 title. Begin the following paragraph with the
status (Proposed, Accepted, Rejected, Deprecated, or Superseded) and date, for
example “Accepted 7 November 2026.” Explain the choice, reasons, and consequences.
As choices evolve, update current guidance and connect earlier decisions to their
replacements so the rationale remains available.

## Edit and review the whole explanation

Read the complete document and relevant linked guidance before editing. Identify
what changes for its reader, then revise the affected section as a coherent
explanation. Resolve differences between intended and implemented behavior before
presenting either as authoritative. Consolidate related material and remove
superseded content; create or split a page when a distinct reader task warrants it.

Read the finished document from the reader's starting point. Check its accuracy,
sequence, terminology, and level of detail. Verify links and consistency with
related documents. The result should give readers a clear answer and enough
understanding to use it in their next decision or task.

## Before merging a change

Review the changed code's API documentation, comments, and examples. Use these
questions to find other instructions the change could make inaccurate.

- **What can someone do, and with what consequences?** Check the affected
  workflows, including any existing task whose prerequisites or outcome changed.
  Check the public guide and its `messages.en.ts` when it teaches that task,
  and the root README when its summary of what people can try changes.
- **How does someone find or operate a control?** When a route, accessible name,
  or interaction changes, check the public instructions and the relevant
  [drive-merit feature map](../../.agents/skills/drive-merit/SKILL.md#feature-maps-user-pov).
- **Which contracts changed?** Check the [MCP guide](mcp.md) for affected tools,
  scopes, or guarantees, the [architecture](../foundations/architecture.md) for
  ownership or boundary changes, and capability READMEs whose callers rely on the contract.
- **Did a shared component change?** Check its JSDoc, stories, and MDX, and any
  design-system card preview that demonstrates the affected behavior.

## Verify the affected documentation

Run `vp run check:docs` after changing documentation, moving a linked file, or
renaming a heading. Remark checks Markdown links and images in `.md` and `.mdx`
files against local files and heading anchors, including links between documents.
In the root README and practical guides it checks concrete `vp run` task names
and local `vpx` script paths in inline code and shell blocks. It also checks
area indexes and decision record openings. The command runs offline, respects
`.gitignore`, and reports the source location of each broken link.

- Run `vp run test:docs` when changing the [Remark validator](verification-tooling.md#check-documentation-validation),
  root `AGENTS.md`, the [build-feature review rubric](../../.agents/skills/build-feature/review.md), or reviewer guide mappings.
  The tests check the two agent documents' size budgets and compare guide paths
  and scopes in `.greptile/files.json` and `.coderabbit.yaml`.
  [Greptile's review instructions](../../.greptile/rules.md) point reviewers to the rubric and mappings.
- When renaming or removing a heading referenced by the [mechanism registry](../../tooling/verification/architecture/mechanisms.config.ts),
  update its reference and run `vpx tooling/verification/architecture/mechanisms.ts --check`.
- For Storybook MDX links, run `vp run test:design-system`. The catalog test
  checks literal `?path=` links against story and docs IDs. Verify fragments,
  arguments, and interactive examples in the rendered story or docs page.

Review external links at their destinations. For public routes such as
`/docs/applications`, follow the [public-guide verification steps](../../interfaces/site/src/features/docs/README.md).
[Pull-request verification](repository-maintenance.md#pull-request-verification)
lists the checks CI runs on documentation-only changes, including `vp fmt --check`.
