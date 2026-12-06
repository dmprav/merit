import type { FrameOutline } from "../../components/dialog/frame";

/**
 * How sections look in an outline of this kind. Compact frames rule sibling sections apart, quiet
 * their headings, and cap heading size at the body text; the others separate sections by space.
 * A reading body keeps nested headings at the reading size.
 */
export const frameTreatment = (kind: FrameOutline["kind"]) => {
  const compact = kind === "compact";

  return {
    boundary: compact ? "rule" : "space",
    emphasis: compact ? "quiet" : "default",
    capped: compact,
    readingScale: kind === "reading",
  } as const;
};
