# Shared primitives

Check this index before writing a helper or defining a contract that another layer
or capability could already use. Follow the links to the owning package or
implementation, then inspect its callers and tests for the behavior to preserve.
For UI composition and live examples, use the
[Storybook catalog](ui.md#compose-and-style-a-feature).

## Foundation packages

Package links open the manifest and its public entry points. A path such as
`/schema` is a subpath of the package in that row. When adding a package, add a
row that links its manifest so `vp run check:docs` can verify coverage.

### Identity and boundary values

| Package                                                       | Primary exports                                                                            | Replaces hand-written                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| [`@merit/auth`](../../foundation/auth/package.json)           | `/request` `withActor`, `/session` `currentAccount`, `/server` `resolveGuestSession`       | Request actor lookup, signed-in accounts, and guest identity resolution |
| [`@merit/crypto`](../../foundation/crypto/package.json)       | `sha256Hex`, `/node` `sha256HexSync`                                                       | Async SHA-256 text digests and synchronous text or byte digests in Node |
| [`@merit/dates`](../../foundation/dates/package.json)         | `calendarDateSchema`, `calendarDateInputSchema`, `parseCalendarDate`, `formatCalendarDate` | Timezone-free date validation, parsing, and display                     |
| [`@merit/http`](../../foundation/http/package.json)           | `readCookie`, `isLoopbackHostname`                                                         | Cookie header parsing and loopback hostname checks                      |
| [`@merit/identity`](../../foundation/identity/package.json)   | `Actor`, `Identity`, `Provenance`, `actorProvenance`                                       | Actor, identity, and attribution contracts across interfaces            |
| [`@merit/money`](../../foundation/money/package.json)         | `Money`, `parseMoney`, `formatMoney`, `encodeMoney`, `decodeMoney`                         | Exact euro amounts, formatting, and serialization                       |
| [`@merit/public-id`](../../foundation/public-id/package.json) | `publicIdSchema`, `publicIdFromRef`                                                        | Public record ID validation and reference parsing                       |

### Persistence, runtime, and instrumentation

| Package                                                       | Primary exports                                                                                             | Replaces hand-written                                                |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@merit/ai`](../../foundation/ai/package.json)               | `defineActorTool`, `/contracts` `writeErrorSchema`, `cursorPage`, `revisionPage`                            | Actor-scoped assistant and MCP tool definitions and result contracts |
| [`@merit/analytics`](../../foundation/analytics/package.json) | `AnalyticsProvider`, `useAnalytics`, `/posthog` `createPostHogAnalytics`, `/server` `createServerAnalytics` | Product event tracking on client and server                          |
| [`@merit/db`](../../foundation/db/package.json)               | `createDatabasePool`, `createRequestDatabase`, `withDatabase`, `/paging` `pageOf`, `/schema`, `/search`     | Database lifecycles, keyset paging, constraints, and search SQL      |
| [`@merit/storage`](../../foundation/storage/package.json)     | `createFileStorage`, `FileReference`, `fileByteLength`, `orphanedFileKeys`                                  | Bounded object storage, file metadata, and orphan cleanup            |
| [`@merit/telemetry`](../../foundation/telemetry/package.json) | `withSpan`, `instrumentService`, `/errors` `reportError`, `/routes` `describeHttpRoute`                     | Tracing, error reporting, and normalized route labels                |
| [`@merit/workflows`](../../foundation/workflows/package.json) | `createWorker`, `/client` `createWorkflowClient`, `createWorkflowStarter`, `waitForOutcome`                 | Temporal worker startup, workflow dispatch, and outcome waiting      |

### Web state and presentation

| Package                                                 | Primary exports                                                                                           | Replaces hand-written                                               |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`@merit/drafts`](../../foundation/drafts/package.json) | `useDrafts`, `useDraftEditor`, `createRecordDrafts`, `createKeyedDrafts`                                  | Draft editing, retention, and restoration                           |
| [`@merit/forms`](../../foundation/forms/package.json)   | `useForm`, `Form`, `FormDialog`, `FormTextField`, `RetainedDraftNotice`                                   | Form state, fields, translated validation, and recovery notices     |
| [`@merit/i18n`](../../foundation/i18n/package.json)     | `createMessages`, `MessagesProvider`, `useLocaleSettings`, `/format` `useFormat`                          | Message lookup and locale-aware formatting                          |
| [`@merit/query`](../../foundation/query/package.json)   | `createQueryClient`, `privateKey`, `/pages` `usePagedContent`, `/refresh` `useWorkflowRefresh`            | Query cache setup, private keys, paging state, and workflow refresh |
| [`@merit/tables`](../../foundation/tables/package.json) | `DataTable`, `TableColumn`, `TableSort`                                                                   | Accessible data tables, column definitions, and sort contracts      |
| [`@merit/ui`](../../foundation/ui/package.json)         | `/button` `Button`, `/dialog` `ModalDialog`, `/page-header` `PageHeader`, `/paged-content` `PagedContent` | Design system controls and page composition patterns                |

Use [the viewport helpers](../../foundation/ui/src/foundations/viewport.ts) for
media queries in shared UI. `useMediaQuery` keeps rendering in sync with a query,
`matchesMedia` reads its current value in a callback, and
`subscribeMediaQuery` returns the cleanup for an imperative listener.

## Tooling helpers

| Helper                                                                  | Replaces hand-written                                                                                                  |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`parseCliArgs`, `parseWholeNumber`](../../tooling/cli.ts)              | CLI flag parsing and whole-number validation                                                                           |
| [`REPO_ROOT`](../../tooling/paths.ts)                                   | Repository path discovery tied to the caller's working directory                                                       |
| [`runGit`](../../tooling/git.ts)                                        | Git subprocess setup and output capture                                                                                |
| [`readChangedFiles`](../../tooling/verification/verification-record.ts) | Git diff status parsing, including renames                                                                             |
| [`createGitHubRestClient`](../../tooling/agents/github.ts)              | GitHub REST calls for issues, pull requests, and checks                                                                |
| [`@merit/test-support`](../../tooling/testing/package.json)             | Test setup and checks such as `/database` `databaseTest`, `/browser` `checkPage`, and `/ui/timers` `waitForWithTimers` |

## Cross-capability contracts

### Server, persistence, and authority

| Primitive                                                                                                                                                           | Replaces hand-written                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [`productLinks`](../../interfaces/product/src/links.ts)                                                                                                             | Product URL assembly in web and server callers. Import from `@merit/product/links`.                                      |
| [`pageOf`](../../foundation/db/src/paging.ts)                                                                                                                       | Trimming `limit + 1` keyset results and deriving the next cursor. Import from `@merit/db/paging`.                        |
| [`enumCheck`, `nonBlankCheck`, `provenanceCheck`](../../foundation/db/src/schema-helpers.ts)                                                                        | SQL checks for allowed values, nonblank text, and provenance. Import from `@merit/db/schema`.                            |
| [`readBoundedBody`](../../app/src/server/http/bounded-body.server.ts)                                                                                               | Byte limits and abort handling for streamed HTTP bodies.                                                                 |
| [`createToolOperations`](../../app/src/server/services.server.ts), formerly `toolOperations`                                                                        | Wiring actor-scoped operations and product links separately in the assistant and MCP hosts.                              |
| [`membershipScope`](../../capabilities/organizations/business/src/server/persistence/scope.ts), [`assess_grants`](../../capabilities/access/src/domain/policies.ts) | Membership and role predicates for grant assessment. Compile the shared policy to SQL with `@merit/organizations/scope`. |

### Editors and stories

| Primitive                                                                                       | Replaces hand-written                                                                                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [`RetainedDraftNotice`](../../foundation/forms/src/form/retained-draft.tsx)                     | Recovery UI for an unsaved draft, with clipboard copy and optional discard. Import from `@merit/forms`.   |
| [`StoryControlsFrame`](../../foundation/ui/src/patterns/application-shell/application-page.tsx) | Placing synthetic Storybook controls around the product frame. Import from `@merit/ui/application-shell`. |
| [`createRecordDrafts`](../../foundation/drafts/src/editor/record-drafts.ts)                     | Adapting saved records to draft editors while preserving the record type. Import from `@merit/drafts`.    |
