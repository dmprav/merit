# Merit AI assistant

The [assistant guide](../../../../docs/guides/merit-ai.md) covers provider configuration,
workspace consent, and the authenticated HTTP endpoint. The [demo workflow](../../../../docs/workflows/public-demo-and-access.md#try-merit-ai-beside-a-page)
describes the visitor experience.

## Open a conversation

- In a demo, visit `/demo` and choose **Browse the workspace**. In a signed-in workspace,
  visit the application list. Choose **Ask Merit AI** or press Cmd/Ctrl+J.
- Open an application. Check the removable application chip above **Message to Merit AI**.
  Navigate to a second application and verify the chip follows while the conversation stays open.
- Choose a suggestion or enter a question and press **Send message**. On a demo's first
  request, cancel **Enable Merit AI** to verify nothing is sent, then accept the disclosure
  on a subsequent request. Standard workspaces use the **Merit AI** control in **Workspace settings**.
- Open a cited evidence key. For proposed changes, inspect the affected records and effects
  before approving or declining. A demo reviewer invitation simulates its email.
- Use **Recent chats** to revisit saved conversations and **New chat** for a fresh composer.
  When a spending limit blocks work, check that the existing conversation stays readable.

## Verify the panel

Run `vp run ui:verify --story features-merit-ai-conversation` to check the desktop companion
and mobile overlay with fixtures. The panel state survives the 1400px layout switch.
For a live check, run the web server and worker with the same model configuration.
Use fictional records on an isolated local database. Paid calls share the deployment allowance.

## Run an application review

In **AI review**, open a saved entry to inspect its evidence. **Run AI review** or
**Run again** requests a fresh review from the displayed provider. The demo's first-use consent
covers chat and reviews together. The
[review stories](../../../../interfaces/product/src/features/grantmaking/views/reviews/ai-review.stories.tsx)
cover queued work, cancellation, and recovery.
