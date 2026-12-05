import { grantWorkDocsPages } from "./messages-grant-work.en";

export const docs = {
  label: "Documentation",
  overview: "Overview",
  navigation: "Documentation topics",
  browse: "Browse docs",
  contents: "On this page",
  next: "Continue with",
  sectionLink: "Link to {{title}}",
  groups: {
    start: "Get started",
    work: "Grant work",
    team: "Team and access",
    integrations: "Integrations",
  },
  pages: {
    overview: {
      title: "Merit documentation",
      description:
        "Learn how to prepare grant work, understand evidence, and make funding recommendations.",
      browserTitle: "Docs · Merit",
      start: {
        title: "Explore your first funding round",
        description:
          "A replacement venue changes an application’s request. Follow Workshop Saturdays through the evidence, reviews, and budget.",
        action: "Read the demo walkthrough",
      },
    },
    quickstart: {
      title: "Explore the demo",
      description:
        "Follow a changed application from its evidence to a funding recommendation. No account required.",
      open: {
        title: "Open Workshop Saturdays",
        body: "The guided demo opens a fictional application in Alder Foundation’s Local Connections 2027 round. Use the Demo guide for prompts as you explore. Each application includes a prepared AI review to compare with the reviewers’ assessments.",
      },
      evidence: {
        title: "Find what changed",
        body: "In the applicant submission, read Revised venue and funding request. The free venue is no longer available, so the request has risen from €18,000 to €22,000. The replacement venue has not yet been booked.",
      },
      review: {
        title: "Compare the review with the evidence",
        body: "Select Sam Morgan in the review overview to read his assessment beside the submission. It refers to version 1 and relies on the free venue. Jules’s assessment is still awaited. Use the current evidence to decide what needs an answer; Back to overview returns to the recommendation and review summaries.",
      },
      recommend: {
        title: "Try a recommendation",
        body: "Edit the Manager recommendation, choose a position, and explain your reasoning. Watch the budget preview as you change the allocation. Save recommendation records your proposal in your demo workspace.",
      },
      return: {
        title: "Return to the example",
        body: "Your demo workspace saves changes for seven days. Guided and free exploration share the same copy. Reset demo in the Demo guide replaces the whole workspace with a fresh example.",
        limitations:
          "You can also prepare rounds, add and revise applications, maintain contacts, and record assessments received from reviewers. Adding a review request sends no message. In standard workspaces, Invite reviewer separately sends an invitation for private drafts and independent submission. Applicants cannot submit their own applications in Merit yet.",
      },
    },
    workspaces: {
      title: "Join a workspace",
      description: "Accept your invitation and find your organization’s grant work.",
      joining: {
        title: "Accept your invitation",
        steps: {
          first: "Open the invitation sent to your email address.",
          second: "Sign in with the invited email and verify it.",
          third: "Review the responsibilities and accept the invitation.",
        },
      },
      navigation: {
        title: "Find and pin your work",
        body: "Funding rounds opens all rounds in your workspace. Applications opens applications across those rounds. In Activity, choose Filter to narrow recent changes by Round or Person. Search, at the top of navigation or with Ctrl+K (⌘K on Apple devices) from anywhere in the workspace, finds a funding round or application by name or applicant, opens workspace pages, and starts the funding-round creation form. Choose a result to continue; opening creation resumes any unfinished draft. My work opens your own review assignments in the current workspace. Your responsibilities determine which destinations are available.",
        pins: "Open a round, application, or review assignment and select the pin beside its breadcrumb name. A filled pin means it is saved. The Pinned section in the sidebar lists every saved shortcut, grouped by type. Select its heading to collapse or expand the list. Drag a shortcut to reorder it, or open its context menu with right-click, Control+Enter on macOS, Shift+F10 on Windows/Linux, or a long-press on touch screens, then choose Move up or Move down. Choose the X beside any shortcut to unpin it. The sidebar reveals X on hover or keyboard focus and keeps it visible on touch screens. Pins are personal and follow your account across devices.",
        demoAssistant:
          "In a demo workspace, Ask Merit AI opens a panel beside the page (⌘J on Mac, Ctrl+J elsewhere). Your first question asks you to allow Merit to send the demo’s fictional records to an AI provider. Answers depend on a configured provider, and shared daily limits apply; when one is reached, the panel shows when you can try again.",
        settings:
          "Contacts is a secondary workspace directory for program managers. Owners and administrators use Workspace settings → Members & access to manage membership. Reviewers use the same workspace navigation with access to their own assignments.",
      },
      switching: {
        title: "Find and switch workspaces",
        body: "Sign in to open your workspace. If you belong to more than one, choose an organization. Switch using the workspace name above navigation; on small screens, open navigation first.",
      },
      access: {
        title: "If no workspace is available",
        body: "Signing in does not create membership. Contact the person who invited you. If the invitation has expired or been replaced, ask them to resend it and use the newest link.",
      },
    },
    ...grantWorkDocsPages,
    team: {
      title: "Manage your team",
      description: "Invite people, understand their responsibilities, and manage workspace access.",
      responsibilities: {
        title: "Understand responsibilities",
        responsibility: "Responsibility",
        access: "What it allows",
        owner: "Owner",
        ownerBody:
          "Manages members and appoints administrators. Contact the Merit operator for ownership changes.",
        admin: "Administrator",
        adminBody: "Manages members and invitations; can grant themselves program-manager access.",
        manager: "Program manager",
        managerBody:
          "Views and edits grant work. This access is separate from organization responsibility.",
        reviewer: "Reviewer",
        reviewerBody:
          "Enters the workspace and reviews assigned applications through My work. Other applications, staff recommendations, and other reviewers’ assessments remain private.",
      },
      invitations: {
        title: "Invite a member",
        steps: {
          first: "Open Workspace settings → Members & access and choose Invite member.",
          second: "Enter their email and select their responsibilities.",
          third: "Send the invitation, then check its status in Invitations.",
        },
        acceptance:
          "The recipient must verify the invited email and accept before becoming a member. Sending an invitation does not confirm inbox delivery or membership.",
      },
      delivery: {
        title: "Check delivery and resend",
        body: "Invitations expire after seven days. The invitation’s actions menu offers Resend and Revoke. Resend creates a new link and invalidates the old one. If sending fails or remains unconfirmed, check the recipient and resend. Close keeps invitation and access drafts through navigation and browser restarts on the same device. Use Resume invitation or Resume editing access to continue, or Discard changes to remove the draft. Signing out clears draft recovery.",
      },
      access: {
        title: "Change or remove access",
        body: "Use a person’s actions menu to Edit access or Remove from organization. Contact the Merit operator for ownership changes.",
        consequence:
          "Removal ends workspace access and review assignments. Existing work, the account, and other memberships are preserved. Removing a member or their administration also revokes outstanding invitations they issued. If the person rejoins with review access, a program manager must reinstate their assignment in an in-progress round.",
      },
    },
    mcp: {
      title: "Connect through MCP",
      description:
        "Try the fictional demo, work on grants, and complete your assigned reviews through a connected client.",
      connect: {
        title: "Connect your account",
        body: "Add this server URL in a client that supports remote MCP over Streamable HTTP and OAuth. Sign in with your Merit account and choose the access to grant the client. Your current Merit permissions still apply.",
        origin: "/mcp/workspace on this website’s origin",
        copy: "Copy URL",
        copied: "URL copied",
        copyFailed: "Copy failed. Select and copy the URL above.",
      },
      request: {
        title: "Make your first request",
        demoTitle: "To try Merit",
        demoPrompt: "Start my Merit demo and show me the sample funding round.",
        demoTool:
          "Your client uses <tool>start_demo</tool> to create or resume your seven-day example and <tool>get_funding_round</tool> to open the sample round. Grant onboarding:write and workspace:read for this task.",
        staffTitle: "For workspace staff",
        reviewerTitle: "For reviewers",
        reviewerPrompt:
          "Find my review assignments. Open the one I choose and explain its instructions and current status. Do not accept, save, or submit anything yet.",
        reviewerTool:
          "Your client starts with <tool>list_my_reviews</tool>, then <tool>get_reviewer_assignment</tool>. You need reviews:read, current reviewer or program-manager membership, and your own assignment. Application material becomes available after you accept the review.",
        prompt:
          "Find my workspaces and funding rounds. Open the round I choose, explain which reviews need attention, and show its remaining proposed budget. Do not save changes yet.",
        tool: "With workspace:read, your client starts with <tool>list_workspaces</tool>, then <tool>list_funding_rounds</tool>. Use <tool>search_workspace</tool> to find a round or application and <tool>list_workspace_activity</tool> to see what changed. For an application, <tool>read_ai_reviews</tool> retrieves saved reviews. Starting a new one with <tool>run_ai_review</tool> requires grants:write and sends the entered material and criteria to the configured provider.",
      },
      result: {
        title: "Read, prepare, and save",
        body: "Workspace staff can read evidence and history, prepare grant work, maintain contacts, and save recommendations. Reviewers can respond to invitations, save private drafts, and submit or amend their own assessments. Workspace owners and administrators invite new members on the website. A manager can then send an application review invitation through the client.",
        committee:
          "To record a decision made outside Merit, ask your client to read the application and use <tool>record_committee_decision</tool> with the decision revision you reviewed. Fund and Fund with conditions commit funding immediately. Review the round summary before asking the client to end the round permanently.",
        money:
          "Grant summaries and recorded assessments use an integer minorUnits string and a currency field. For example, 2200000 minor units in EUR means €22,000. Reviewer drafts accept decimal text such as 123.45. An unstated assessment amount is null.",
        saving:
          "Requested saves change the same records as the website, including private review drafts and submissions. Ask for a suggestion when you do not want to save yet. If someone changed the record, reread and reconcile it before saving again. History identifies the person and whether they acted through Merit web or a verified MCP client; it does not prove human review.",
      },
      workspace: {
        title: "Access and permissions",
        availability:
          "Sign in with your Merit account. Workspace and review work require current membership; review assignments also restrict which material you can read and assess. You can start an account demo even before you join a standard workspace.",
        auth: "Grant the client only the access needed for your task. These OAuth grants limit what it can do on your behalf; they never replace your current Merit permissions. Request additional consent if a new task needs a different grant.",
        task: "Task",
        grants: "Client access",
        scopes: {
          work: "Grant work",
          workGrants: "workspace:read to read; grants:write to change grant work or contacts.",
          reviews: "Your reviews",
          reviewsGrants:
            "reviews:read to read; reviews:write to respond, save drafts, submit, or amend.",
          demo: "Your demo",
          demoGrants: "onboarding:write to start or resume your account’s fictional workspace.",
        },
      },
      troubleshooting: {
        title: "If the connection fails",
        body: "Check that your client supports Streamable HTTP and OAuth and that the URL ends in /mcp/workspace. Website cookies do not authenticate a client. A hosted client cannot connect to your computer’s localhost. An insufficient_scope challenge identifies the access you must grant; a missing record may mean your workspace or assignment access changed.",
      },
    },
  },
  shared: {
    commitment: "Saving a recommendation does not commit funding.",
    tryExample: "Try Workshop Saturdays",
  },
} as const;
