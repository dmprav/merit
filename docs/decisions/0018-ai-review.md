# Add an AI review of an application

Accepted 26 November 2026. A program manager can ask Merit AI to review one
application against its round's criteria and save the result as a perspective
beside reviewer assessments. The [workflow](../workflows/review-applications.md#ask-merit-ai-for-another-perspective)
describes use; this record explains the choices.

## Why it gives a funding position

An AI review that only summarized the application would leave the manager to do
the judging again. Merit AI therefore states what it can support: cited evidence,
gaps, strengths, weaknesses and concerns for each criterion, questions the manager
could put to the applicant, and an overall position with a proposed amount in the
same vocabulary as an assessment. Managers can compare it with reviewers directly,
and the position is easy to ignore, since it never counts toward anything. It carries
no numeric score and no ranking. Keeping the overall position and amount is one of
the choices to revisit once the demo has been used.

## Why it is not an assessment

An assessment is a judgment received from a person who answers for it. An AI
review is Merit AI's interpretation of the application material. It is its own
kind of record, with its own heading, author and provider. It never appears in
assessment counts, review status summaries, round allocations or budget totals,
and it is not a recommendation. Freshness uses the same
[review basis policy](../workflows/review-applications.md#review-basis-and-freshness-policy)
so managers read both kinds of record the same way.

## Why it reads only material and criteria

The model receives one material version of the application (title, applicant,
requested amount, project period, submitted date and each submitted answer) and the round's
current criteria. It never receives assessments, recommendations, staff summaries
or manager notes, contacts, or other applications. This keeps a review
reproducible from what the manager can see in the application, limits what leaves
the workspace, and stops the model from echoing a reviewer's judgment back as an
independent perspective.

Every quote the model cites must appear, ignoring case and spacing, in the field
it names. A submitted answer's question ID names the applicant's response, not the
funder's question wording, so a quote of the question is not evidence. A review with an unverifiable citation, malformed output or a provider
failure is discarded whole. Nothing partial is saved.

## Why it runs only on demand

Each run sends application material to a provider and takes up to about two
minutes, so a person chooses when it happens. Nothing runs automatically on intake
or revision. Freshness tells the manager when a saved review no longer matches the
application, and **Run again** is available whenever a run is: the workspace has
consented, a provider is configured, the round is ongoing, the application is not withdrawn, and the
workspace is not the public demo. Automatic runs, and any rate
limit or quota, are follow-ups to consider after use shows whether they are needed.

## Why a run is durable

A request can end well before a provider answers. Acceptance creates a workspace-scoped
run in PostgreSQL, pins the application and criteria versions, and records the actor and
interface. Every caller chooses its run ID before submitting. Submitting the same ID for
the same application finds that run. Distinct IDs can produce independent reviews.

Temporal dispatch and reconciliation use the accepted run's identity. The worker commits
its claim, then rechecks permission, workspace consent, round closure, application
withdrawal and run status under the same locks used to change them. It starts the provider request while
it holds those locks and releases them before awaiting the reply. It checks again
before saving. If the application or criteria change meanwhile, the saved review refers
to the accepted versions and its freshness reflects the change. Saving the immutable
review and finishing the run commit together.

If an executing activity expires before it claims a run, settlement marks the run failed
and prevents a late claim. An interruption after the claim can leave the provider outcome
unknown. The run reports that uncertainty so a person can decide whether to send the
material again.

Web, MCP and the assistant can observe an accepted run after disconnection. Explicit
cancellation races with saving in PostgreSQL. A committed review wins, otherwise
cancellation prevents a later save. The worker receives a signal to abort outstanding
provider work. Assistant approval binds the versions the manager saw and the action
observes the same run as the other interfaces. See
[assistant review execution](../guides/merit-ai.md#observe-an-approved-review).

## Consent and availability

Merit AI shares the workspace consent of the
[Merit AI assistant](0015-merit-ai-assistant.md): an organization owner or
administrator turns it on before Merit sends material to the provider. Turning it
off blocks new runs and cancels outstanding ones. Restoring consent permits new submissions. Saved reviews stay readable, because the material was
already shared under consent and the record belongs to the workspace. A run also
needs a configured provider, and a withdrawn application is not reviewed. Public
demo workspaces make no provider calls; each example application carries one
prepared review whose provider is "Example".

Only program managers who work on grants run or read AI reviews. Reviewer
members never receive them in a read model, screen, MCP tool or assistant tool
list, and the database policy refuses their connections.

## What to measure

The server outcome `ai_review_saved` ([analytics](0014-posthog-analytics.md))
counts saved runs. It carries a hashed application key, like the workspace key
and without the application's content or any person, and the freshness of the
latest earlier run (`none`, `current`, `outdated`, or `unknown`). Runs per
application and re-runs after application or criteria changes (`outdated`) show whether managers use it early, to ask the applicant for more,
or later as an additional perspective. Showing AI reviews in committee material is
a decision to revisit with that evidence.
