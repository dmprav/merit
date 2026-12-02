const grantOutcomeCounts = {
  round_created: "A newly created funding round",
  application_recorded: "A newly recorded application",
  assessment_submitted: "A reviewer's first submission for an assignment",
  funding_recommendation_saved: "A saved change to a funding recommendation",
  committee_decision_recorded: "Each saved version of a committee decision, including amendments",
  ai_review_saved: "A saved AI review run",
};

export type GrantOutcomeEvent = keyof typeof grantOutcomeCounts;

export const serverEventCounts = {
  ...grantOutcomeCounts,
  mcp_tool_finished: "One call to a known MCP tool, with its tool name and outcome",
};
