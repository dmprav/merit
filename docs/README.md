# Documentation

Start with the [project overview](../README.md) to see what Merit does and run it
locally. For a product change, read the relevant foundation and workflow; for an
implementation or operating task, use the practical guides. They lead to contracts
and examples maintained beside the code.

- **Run and change Merit:** [local setup](guides/development.md),
  [feature ownership](guides/web-features.md), and [coding conventions](guides/coding-conventions.md).
- **Verify a change:** [commands and runtime checks](guides/verification.md),
  [test design and coverage](guides/testing.md), and [UI review](guides/ui-verification.md).
- **Design a screen:** [experience principles](foundations/experience.md), the
  [design system in Storybook](../foundation/ui/src/overview.mdx), and [UI development](guides/ui.md).
- **Understand a product task:** [workflows](workflows/README.md), supported by
  [domain concepts](domain/concepts.md) and [foundations](foundations/README.md).
- **Deploy or provision access:** [deployment](guides/deployment.md) and
  [organization operations](guides/organizations.md).
- **Use agent workflows:** [feature building](../.agents/skills/build-feature/SKILL.md),
  [feature slicing](../.agents/skills/slice-feature/SKILL.md),
  [bug fixing](../.agents/skills/fix-bug/SKILL.md),
  [proposal implementation](../.agents/skills/implement-proposal/SKILL.md), with their shared
  [grilling](../.agents/skills/grill/SKILL.md) and [diagnosis](../.agents/skills/diagnose/SKILL.md) steps. Use [drive-merit](../.agents/skills/drive-merit/SKILL.md) to verify a user flow and
  [handoff](../.agents/skills/handoff/SKILL.md) to transfer work between sessions. In the
  [autonomous maintenance loop](decisions/0017-autonomous-maintenance-loop.md),
  the [maintenance scout](../.agents/tasks/scout.md) claims and audits its own
  runs on any scheduled agent provider, and the [check](../.agents/tasks/check.md)
  starts one [work session](../.agents/tasks/work-session.md) per ready issue.
  The [Tier 1 review policy](decisions/0017-autonomous-maintenance-loop.md#review-the-result-not-the-proposal)
  explains when documentation and test changes qualify for `agent:skim`.

| Area                                 | What it covers                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| [Foundations](foundations/README.md) | Product direction, experience principles, architecture, and engineering principles. |
| [Domain](domain/README.md)           | Grant-management concepts, people, and journeys.                                    |
| [Workflows](workflows/README.md)     | Current business behavior, with future design marked separately.                    |
| [Guides](guides/README.md)           | Developing, verifying, operating, and documenting Merit.                            |
| [Decisions](decisions/README.md)     | Reasons and trade-offs behind consequential project choices.                        |

[Project overview and quick start](../README.md)
