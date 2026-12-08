import { describe, expect, test } from "vite-plus/test";

import { findCiDeferrals } from "./verification-record.ts";

const recordWithGap = (entry: string) => `# Verification record

## Checks run

- \`vp run test:ci\`: passed.

## Could not verify

- ${entry}

## Did not verify

None.

## Dismissed review findings

None.
`;

// Each entry is quoted from a merged verification record (verifications/653.md, 696.md, 506.md, 863.md).
describe("CI deferral phrasings from merged records", () => {
  test.each([
    "Full workspace verification is delegated to CI.",
    "`app/tests/ai-provider-accounting.integration.ts`: no database in this session, so CI runs them.",
    "The grantmaking and app integration suites: this change touches no code those suites run, so CI covers them.",
    "Host `visual.spec.ts` baselines: two dialog baselines differ on this host. The pinned container in CI covers them.",
  ])("flags %j as a check left to CI", (entry) => {
    expect(findCiDeferrals("verifications/7.md", recordWithGap(entry))).toHaveLength(1);
  });
});
