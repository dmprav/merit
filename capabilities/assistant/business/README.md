# Assistant conversations

Assistant owns a person's private conversation in one workspace. Its turn
operations bind evidence to the versions the model saw, decide which record
reads and writes need a preview, and execute only actions the person approved.
The host supplies an actor-bound tool catalog and model. The same operations
serve the web request and the worker that advances a turn.

Assistant owns the model instructions, clarification, and tool decision
contract. The app translates those requests and the saved messages into the
configured provider's format. History selection preserves recent outcomes and
uses the byte size of that provider's encoded messages.

A tool receipt records every permission used to produce its contents, including
uncited results. Membership or assignment loss invalidates affected conversations
in the transaction that removes access. Reinstatement leaves them unavailable.
Conversation reads and approved writes also check the owner's current authority.
Conversation-only checkpoints lock the chat and share the workspace lock with
ordinary grant edits. Steps that can change grant records or register evidence
dependencies take the exclusive workspace lock before locking the chat, so a
concurrent revocation sees the committed dependencies.

The turn workflow receives a store and operations bound to each held checkpoint.
The PostgreSQL binding uses the existing checkpoint lock and scopes tool execution,
observation reads, and provider admission to that write. A savepoint rolls back a
rejected tool write while leaving the outer transaction open to record its receipt.
Provider admission is released through the workspace even if the chat is gone.

Messages and citation sources keep their positions for the life of the conversation.
The chat list reads authorized summaries. A worker loads the current turn, up to
128 recent messages and up to eight earlier execution or delivery outcomes.
Settled actions contribute their identity and status so a later step can check
prerequisites without loading old previews and results.

An approved grant change and its receipt commit in one transaction. When a reviewer
write queues email, Reviews returns the delivery ticket and Assistant saves it in
the same checkpoint. Notifications run after commit. Stopping a turn ends pending
work while preserving an accepted review or committed delivery that still needs a
receipt. Assistant scans for eligible conversation addresses and asks the worker
to wake each workflow. The workflow reopens the conversation under the owner's
permissions.
Organizations owns consent and provider admission for both Assistant and Reviews.

The [backend guide](../../../docs/guides/merit-ai.md) describes the HTTP interface,
provider calls and worker recovery. The [assistant decision](../../../docs/decisions/0015-merit-ai-assistant.md)
records the approval and access rules.
