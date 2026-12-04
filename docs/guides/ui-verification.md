# Verify interface changes

Check the interaction in its surrounding task as well as in isolation.
[UI development](ui.md) covers composition; [Storybook](storybook.md) explains
how to prepare examples; [workspace verification](verification.md) lists the
checks for the rest of the application.

## Verification

Use Storybook's accessibility panel and viewport controls alongside keyboard and
touch and small-screen checks. Check focus, validation, pending states, text zoom,
reduced motion, and high-contrast preferences. Then complete the task in the
application, including navigation into and out of the feature, to verify context,
scrolling, and unfinished work. For browser-dependent changes, follow
[browser compatibility verification](verification.md#browser-compatibility);
for changes to loading or responsiveness, use
[performance verification](verification.md#performance-verification).

For new or substantially changed UI, identify the closest established component
or pattern and compare their rendered states at the same viewport and theme.
Check hierarchy, typography, density, framing, alignment, and selection and focus
treatments. Explain differences through the person's task; shared tokens alone
do not establish consistency. Record the reference story or screen and any
intentional differences in the change's [verification record](verification.md#record-verification). When no suitable
pattern exists, use the relevant foundations to assess the new shared pattern.

Inspect the states where the interaction happens: open menus and dialogs,
selected and focused choices, editing, and feedback. Include long and missing
content and narrow screens where relevant. Correct awkward layouts, redundant
controls, and unclear labels alongside interaction failures before considering
the change complete.

Read action labels together with their heading, fields, and nearby explanation.
Remove repetition while keeping consequences clear before commitment. Check the
action group at narrow widths, including pending labels. Preserve useful context
in accessible names for repeated or icon-only controls, and when compacting a
header keep its primary next action visibly labeled and full destination context
reachable via keyboard and touch without duplicate navigation.

Check that navigation popups close on browser history changes, delayed saves
preserve focus when the person has moved elsewhere, and disappearing controls
move focus cleanly to a remaining target regardless of menu or popup teardown
order. Verify that invitation, withdrawn, access-ended, and recovery states each
present one clear outcome heading, a distinct preserved draft when needed, and
one action hierarchy across desktop and narrow screens.

Check that someone can complete the task and understand its consequences without
opening optional help. Verify that supporting explanations are discoverable with
keyboard and touch, that help links reach the relevant topic, and that consulting
help preserves unfinished work.

Choose checks for the behavior you changed:

| Change                                                  | Check                                    |
| ------------------------------------------------------- | ---------------------------------------- |
| Shared controls                                         | `vp run @merit/ui#test`                  |
| Grantmaking components and controllers                  | `vp run @merit/grantmaking-web#test`     |
| Rounds components and controllers                       | `vp run @merit/rounds-web#test`          |
| Applications components and controllers                 | `vp run @merit/applications-web#test`    |
| Reviews components and controllers                      | `vp run @merit/reviews-web#test`         |
| Recommendations components and controllers              | `vp run @merit/recommendations-web#test` |
| Committee decision components and controllers           | `vp run @merit/decisions-web#test`       |
| Contact components and controllers                      | `vp run @merit/contacts-web#test`        |
| Team components and controllers                         | `vp run @merit/organizations-web#test`   |
| Product routes and connected feature composition        | `vp run @merit/product#test`             |
| Organization administration behavior                    | `vp run @merit/admin#test`               |
| Public landing page preview data                        | `vp run @merit/site#test`                |
| Shared table behavior                                   | `vp run @merit/tables#test`              |
| Shared form behavior                                    | `vp run @merit/forms#test`               |
| Story rendering, interaction, accessibility             | `vp run test:stories`                    |
| Story tests while editing                               | `vp run test:stories:watch`              |
| Storybook layout, docs, and interactions                | `vp run test:browser:stories`            |
| Storybook visual regression                             | `vp run test:browser:stories:container`  |
| Application navigation and browser behavior             | `vp run test:browser:app`                |
| Shared browser checks, Storybook, and application flows | `vp run test:browser`                    |
| Deterministic UI sweep, a11y, focus, and screenshots    | `vp run ui:verify`                       |
| Storybook configuration or packaging                    | `vp run @merit/storybook#build`          |

For a host run that stops at the visual checks, [recover the skipped suites](verification.md#while-developing)
and [compare the screenshots in the container](#review-visual-changes).

Run the suite belonging to the changed code. Capability component tests and
product integration tests cover different boundaries; the product command does
not run capability suites. For a component-only change in a capability web package, product, or admin, append
`--project ui` to select its component suites. Run the package command as shown for
changes that also touch controllers or data logic. To verify public guides in the
browser, follow the [site guide checks](../../interfaces/site/src/features/docs/README.md#illustrate-and-verify).

Query visible behavior by role, label, and text. Story tests discover every story
and run its rendering, `play` assertions, and accessibility checks in Chromium.
The test addon also exposes results and reruns inside Storybook. Use
`vp run test:stories button.stories.tsx` to focus on a component.

Component tests cover the larger matrix of data and failure cases. Keep story
assertions focused on the demonstrated state. Put geometry, scrolling, theme, and
viewport checks in [the Storybook browser suite](../../tooling/storybook/tests/browser);
put navigation and complete tasks in [the application suite](../../app/tests/browser/application.demo.spec.ts).
Each browser suite starts only its own server. Component tests run with Clerk
disabled, so check live sign-in in the application when affected.

Browser commands default to desktop Chromium. Use the [browser matrix](verification.md#browser-compatibility)
to select other engines and viewports. [Install the Playwright engines](verification.md#browser-compatibility)
before the first run and after a Playwright upgrade.

The Storybook browser suite uses four workers. Use `vp run test:browser:stories --workers 2`
when other work needs the CPU. The suite serves the cached static build with React's
development checks enabled and defaults to reduced motion. Tests that exercise animation
explicitly opt in with `page.emulateMedia({ reducedMotion: "no-preference" })`.
Use `vp run storybook` for live editing. Find browser
artifacts in the operating system's temporary directory under `merit-storybook-results-*`,
`merit-demo-browser-*`, or `merit-workspace-browser-*`.

### Deterministic CLI verification (`ui:verify`)

For repeatable screenshot, accessibility, overflow, error, and keyboard focus checks on
Storybook stories or live routes without managing servers manually, run `vp run ui:verify`
(see the [drive-merit skill](../../.agents/skills/drive-merit/SKILL.md) for user-POV feature
maps and persona workflows):

```sh
# Curated Storybook sweep (desktop 1440x1000 + mobile 390x844, Postgres-free)
vp run ui:verify

# Targeted stories (substring or glob, e.g. components-button*)
vp run ui:verify --story components-button--overview,patterns-form-dialog--with-context

# Live app routes (isolated ephemeral database + app server; one mode per run).
# Start PostgreSQL first so the run can create its ephemeral database.
vp run services:start
vp run ui:verify --route /demo --viewport both --json
vp run ui:verify --route /app/alder/rounds --viewport both --json
```

Use `vp run ui:verify --help` for filters, viewports, and mode overrides. The host runner
starts an isolated server for each surface. Live routes use a temporary database.
An `/app` or `/admin` route selects workspace mode with local fixture identities.
Run demo and workspace targets separately when both modes matter.
After a redirect, check the final URL in the report to confirm the intended page was reached.

An audit checks WCAG 2 A/AA and 2.1 AA violations, horizontal overflow, browser
errors, and visible focus as Tab moves between controls. An incomplete traversal
counts as a focus failure. If a target fails before the audit starts, the report marks
those checks as unchecked. Consult the [result schema](../../tooling/storybook/ui-verify/results.ts)
when consuming the JSON.

Read `report.md` and `results.json` in `.tmp/ui-verify/` (or the chosen `--out`
directory), including after a failed target. Inspect the screenshots named by the
current run. Earlier captures can remain in the directory. On a host run, `--update`
clears previous captures for the selected targets and viewports.

Give concurrent runs separate output directories. A run that cannot acquire the output
lock exits before reporting. An interrupt tears down the host servers and temporary
database and releases the directory. If reporting had not finished, rerun the check
to obtain current evidence. Check the terminal for cleanup failures.

A container run writes a delegation report and JSON with the container exit code.
With `--container`, story filters must match at least one curated baseline. Inspect
image differences in the container's Playwright output. Host screenshots
already in the output directory belong to earlier runs.

### Review visual changes

The [visual suite](../../tooling/storybook/tests/browser/visual.spec.ts) compares a small set of
focus, dialog, field, table, recommendation, reviewer writing, and open workspace-switcher screenshots.
[`visual-targets.ts`](../../tooling/storybook/visual-targets.ts) lists those stories once;
the suite registers a test for each, and `ui:verify` checks the same stories by default.
Add or remove a baseline there. Baselines live in `tooling/storybook/snapshots` and standardize on Linux snapshots
matching the Ubuntu 24.04 PR workflow. Run visual comparisons and baseline updates
inside the pinned Playwright container so macOS and Linux development environments
produce identical pixels:

```sh
vp run ui:verify --container
# Equivalent direct container runner:
vp run test:browser:stories:container
```

To accept an intentional visual change, update the Linux baselines through the container
and rerun the comparison cleanly:

```sh
vp run ui:verify --container --update
vp run ui:verify --container
```

Review a new baseline against the established reference before accepting it;
screenshots detect later changes but cannot judge whether the initial design fits.
Keep the demonstrated state open in its story so people can inspect and try it.
The shell's workspace-switcher stories cover ordinary and long names on desktop
and mobile; interaction tests separately protect navigation and keyboard behavior.

Inspect each changed image before committing it. Never update baselines just to
clear a failure. Keep dates, data, and asynchronous outcomes deterministic; use
explicit assertions for behavior a screenshot cannot establish.

See the [verification guide](verification.md#verification) for workspace-wide checks.
