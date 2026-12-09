import { test, expect } from "@merit/test-support/browser";

import {
  headerActions,
  sectionFindings,
  SWEEP_CHUNKS,
  sweepStories,
  type SectionFinding,
} from "./story-sweep";

/**
 * One visit to every feature and pattern story checks that no header action wraps and that sibling
 * sections are separated by `Sections`: evenly, clearly more than the space inside them, and
 * without a leading divider. Any section finding fails the story, and the attachment and
 * annotations list every finding.
 */
test.describe("sweep every feature and pattern story", () => {
  test.describe.configure({ mode: "parallel" });

  for (let chunk = 0; chunk < SWEEP_CHUNKS; chunk += 1) {
    test(
      `chunk ${chunk + 1} of ${SWEEP_CHUNKS}`,
      { tag: "@shard-sweep" },
      async ({ page, request, browserErrors }, testInfo) => {
        test.setTimeout(120_000);
        const width = page.viewportSize()!.width;
        const wrapped: string[] = [];
        const sections: (SectionFinding & { story: string })[] = [];
        await sweepStories({ page, request, browserErrors, chunk }, async (story) => {
          for (const action of await headerActions(page)) {
            if (action.height > action.single + 1) {
              wrapped.push(`${story} @${width}: ${action.name} is ${action.height}px`);
            }
          }

          for (const finding of await sectionFindings(page)) {
            sections.push({ story, ...finding });
          }
        });

        if (sections.length > 0) {
          await testInfo.attach("section-findings", {
            body: JSON.stringify(sections, null, 2),
            contentType: "application/json",
          });
          for (const { story, ...finding } of sections) {
            testInfo.annotations.push({
              type: `section-${finding.kind}`,
              description: `${story} @${width}: ${JSON.stringify(finding)}`,
            });
          }
        }

        expect(wrapped).toEqual([]);
        expect(sections).toEqual([]);
      },
    );
  }
});
