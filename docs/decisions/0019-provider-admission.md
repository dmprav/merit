# Admit provider calls per workspace

Accepted 29 November 2026. One workspace shares a Merit AI budget, one person has
one running assistant conversation, and reading a conversation does not reload its
checkpoint on every poll or every list row. The
[AI review workflow](../workflows/review-applications.md#ask-merit-ai-for-another-perspective)
and the [Merit AI guide](../guides/merit-ai.md) describe use.

## Why one shared workspace budget

Assistant model steps and AI reviews both send workspace material to the same
provider. A limit on only one of them would leave the other free to fan out. The
budget is therefore one set of rows, counted for the workspace, spent by both
kinds of call. A call counts as soon as it is admitted, whether it later succeeds,
fails, or is stopped.

The numbers, to revisit after real use:

| Limit                           | Value              |
| ------------------------------- | ------------------ |
| Calls in flight                 | 2                  |
| Admissions in the last hour     | 60                 |
| Admissions in the last 24 hours | 300                |
| In-flight and lease window      | 150 seconds        |
| Provider request timeout        | 90 seconds         |
| Review input ceiling            | 400,000 characters |
| Assistant watch stream          | 10 minutes         |

An unfinished row older than 150 seconds no longer holds an in-flight slot, so a
dead process releases its place. Rows older than 24 hours are deleted when the
workspace next admits a call.

A person may have one conversation with status `running`, across workspaces.
`awaiting_approval` does not count. The check happens for every transition into
`running`, including start, approval, and a delivery retry. Row security would hide
another workspace's rows, so the count is a security-definer function.

The assistant records the admission and the attempt, and commits them, before it
sends the request. A checkpoint that does not commit sends nothing. A review is
not sent unless its lease still has the provider timeout left, and the request
aborts when the lease ends.

## Why a run lease instead of holding the case lock

The provider call stays between two short transactions. Holding the application
case lock across the call would pin the case for as long as the model takes. A
lease on `(organization, run identity)` is the claim instead. Two callers with the
same identity take one provider call; the other is told the run is in progress and
sends nothing further, including when the application has changed since that call
started. The lease is deleted in the transaction that saves the
review, and on failure, stop, or a provider error. A retry that finds the saved
review returns it. A retry of a failed run may call the provider again, and that
retry spends another admission. The guarantee is one call in flight for an
identity, not one call ever.

## Why an oversized review is refused whole

A review input longer than 400,000 characters is refused before a lease or an
admission. The material is not truncated, sliced, or summarized, and nothing is
sent. Cutting it would review a different application than the one the manager
asked about.

## Why the watch polls revision and status

The first event is a full snapshot. After that the stream reads only revision and
status, and loads the checkpoint when the revision changes. Ten minutes after the
stream starts it asks the client to reconnect and closes. Clients already reopen a
conversation after the stream ends. List returns one query of summaries. Opening a
conversation is still the full checkpoint. There is no database listen channel.
