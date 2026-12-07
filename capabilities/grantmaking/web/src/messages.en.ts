import { intakeMessages } from "@merit/applications-web/message-content";
import { recommendationsMessages } from "@merit/recommendations-web/message-content";
import { reviewStatusMessages } from "@merit/reviews-web/message-content";
import { preparationMessages } from "@merit/rounds-web/message-content";

import { activityMessages } from "./views/activity/messages.en";
import { applicationHistoryMessages } from "./views/applications/history/application-history.messages";
import { applicationsMessages } from "./views/applications/messages.en";
import { creationMessages } from "./views/creation/messages.en";
import { roundsMessages } from "./views/rounds/messages.en";
import { searchMessages } from "./views/search/messages.en";

export const en = {
  draftRecoveryConflict:
    "Another tab changed a saved draft. Your edits remain here. Save or discard them before closing this tab.",
  draftRecoveryUnavailable:
    "Draft recovery is unavailable in this browser. Keep this tab open until you save your work.",
  history: applicationHistoryMessages,
  ...intakeMessages,
  ...preparationMessages,
  ...creationMessages,
  ...recommendationsMessages,
  ...applicationsMessages,
  ...roundsMessages,
  ...activityMessages,
  ...searchMessages,
  demoGuide: {
    title: "Before the committee meets",
    opening:
      "Dana Reed prepared this round and is now on leave, so you’re taking it to the committee on {{meetingDate}}.",
    openingUndated:
      "Dana Reed prepared this round and is now on leave, so you’re taking it to the committee.",
    chapters: {
      whatChanged: {
        link: "What changed",
        sentence:
          "The request rose from {{before}} to {{after}} when the free venue fell through. Sam’s review still assesses version 1.",
      },
      citedAiReading: {
        link: "A cited AI reading",
        sentence:
          "The prepared AI review quotes the application for each claim. Compare it with Sam and Jules, who disagree.",
      },
      commitWithinBudget: {
        link: "Commit within budget",
        sentence:
          "Harbour Choir asks for {{requested}}, and its reviewers suggest less. Neighbour Table already commits {{committed}}. Try a recommendation and watch the budget preview.",
      },
      seeTheTrail: {
        link: "See the trail",
        sentence:
          "Every prepared change keeps its author and date: the budget cut, the revised criteria and the amended Neighbour Table decision with its reason.",
      },
      howLastRoundClosed: {
        link: "How last round closed",
        sentence:
          "Last year’s round committed {{committed}} of {{budget}}. One deferred application was funded once its signed lease arrived.",
      },
    },
  },
  demo: {
    guide: "Demo guide",
    exit: "Exit demo",
    reset: "Reset demo",
    keepChanges: "Keep my changes",
    resetTitle: "Reset the demo?",
    resetting: "Resetting demo…",
  },
  validation: {
    amountFormat: "Enter an amount with no more than two decimal places, such as 24000.50.",
    amountPrecision: "Enter no more than two decimal places. The amount was not changed.",
    reasoningRequired: "Explain your recommendation.",
    reasoningTooLong: "Keep the reasoning under 5,000 characters.",
    deferralAllocation: "A deferral must reserve €0.",
    positiveAllocation: "Enter an allocation greater than €0.",
    applicationNotFound: "Application not found.",
    allocationTotalTooLarge: "The total proposed allocation is too large.",
    invalid: "Check the recommendation and try again.",
  },
  mode: {
    demo: "Interactive demo with fictional data",
    example: "Read-only fictional example",
    readOnly: "Read only",
  },
  reviews: {
    ...reviewStatusMessages,
    criteriaChanged: "Criteria changed",
    summary:
      "{{submitted}} of {{assigned}} reviews submitted: {{current}} current, {{outdated}} outdated, {{outstanding}} outstanding",
    title: "Before the committee",
  },
  assessmentStatus: {
    current: "current",
    outdated: "Outdated",
    outstanding: "Awaiting review",
  },
} as const;
