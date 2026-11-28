// Imported by prune-verifications.ts, which runs before dependencies are installed: keep this file
// free of anything but `node:` modules.

export const SCOUT_STATE_ISSUE_NUMBER = 219;
export const SCOUT_STATE_ISSUE_TITLE = "chore: agent scout state";

export const STATE_MARKER_PATTERN = /<!--\s*merit-scout-state:\s*(\{[\s\S]*?\})\s*-->/;

/** Returns the raw JSON text inside the state marker, or `null` when no closed marker is present. */
export const findStateMarkerJson = (issueBody: string): string | null =>
  STATE_MARKER_PATTERN.exec(issueBody)?.[1] ?? null;
