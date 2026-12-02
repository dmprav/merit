# Merit

Merit is a grant-management prototype that helps program managers keep applications,
evidence, reviewer judgments, and funding recommendations connected. It is a
portfolio and learning project, with a fictional demo for exploring the product.

## Try it locally

Install Docker with Compose and start the Docker daemon. Install the
[Vite+ global CLI](https://viteplus.dev/guide/global-cli) (`vp`),
enable its environment management, and open a new shell. Vite+ provisions the
workspace's pinned Node.js and pnpm versions. Run these commands from the repository root:

```sh
vp install
docker compose up -d --wait
vp run @merit/db#db:migrate
vp run dev
```

Open [the local demo](http://localhost:3000/demo). No Clerk account or API keys are
needed. It runs in Node.js, using PostgreSQL for each
visitor's isolated workspace.

## Available today

- **Browser demo:** explore fictional grant work in an isolated workspace. Try
  `/demo/workshop-saturdays` for guidance through changed evidence and a funding
  recommendation. See [demo behavior](docs/workflows/public-demo-and-access.md)
  for saved progress and limits.
- **Grant work:** program managers prepare rounds, record and revise applications,
  maintain contacts, track review requests, record assessments received elsewhere,
  attach submitted PDFs, save funding recommendations, and record committee decisions. Once the funding outcomes are settled,
  a manager can end the round and keep its applications, reviews, and decisions as a read-only record.
  Search finds rounds and applications, and Activity shows who changed them.
  [Grantmaking workflows](docs/workflows/review-and-decide.md) explain each task.
- **Merit AI:** program managers in configured, opted-in workspaces can request a
  [cited AI review](docs/workflows/review-applications.md#ask-merit-ai-for-another-perspective).
  The [live chat](docs/guides/merit-ai.md) answers questions about workspace records with citations and previews proposed changes. Demo visitors can enable the same chat and reviews on first use.
- **Reviewer participation:** invite reviewers into a workspace, where My work
  lists their assigned applications, with private autosaved drafts, attributable
  submissions, and amendments. See the
  [reviewer workflow](docs/workflows/participate-in-review.md).
- **Team management:** workspace owners and administrators invite colleagues,
  change grant access, and remove membership. See
  [team responsibilities](docs/workflows/manage-team.md) for roles and permissions.
- **Operator administration:** create organizations, invite their first owners,
  and review requests to explore the prototype. See
  [provisioning](docs/guides/organizations.md) for setup and procedures.
- **MCP:** connect an assistant to start a fictional demo, work on grants as a
  program manager, or complete your own assigned reviews. The
  [connection guide](docs/guides/mcp.md) explains discovery, permissions, and
  attribution.

Demo submissions, evidence, and AI examples are hand-authored fiction.
Applicant-facing submission, OCR, reviewer discussions,
committee briefs and publication are not implemented.
[Future committee design](docs/workflows/committee-decisions.md) records the intended
behavior; GitHub issues and milestones track delivery.

## Documentation

The website’s `/docs` page is the starting point for user guides and examples.
For contributions, read [Contributing to Merit](CONTRIBUTING.md), then use the
[documentation overview](docs/README.md) to find the relevant guidance.
For supported security scope and private reporting, see the
[security policy](SECURITY.md).

## Code organization

`app/` assembles the Node.js application. `interfaces/` owns product, site, admin,
MCP, and email integration. Substantial capabilities in `capabilities/` own their
business operations and reusable web workflows; `foundation/` holds technical
libraries and UI primitives, and `tooling/` holds development infrastructure.
The [architecture guide](docs/foundations/architecture.md) explains these boundaries;
the [web feature guide](docs/guides/web-features.md) maps changes to their owner.

## Development

To develop in a protected workspace, use a
[seeded identity without Clerk](docs/guides/development.md#protected-workspace).

Start the local services with `vp run services:start` before running `vp run ready` for
the full build, formatting, lint, type, migration, security, and test checks.
Follow [local development](docs/guides/development.md)
for setup and [verification](docs/guides/verification.md) for targeted checks.

## License

Copyright © 2026 Dmitrii Pravotorov.

All rights reserved. No general reuse license is granted for Merit's original
source code or documentation. Third-party components remain subject to their
respective licenses. Rights granted by applicable law or the repository host's
terms are unaffected.
