import { definePlugin, defineRule } from "vite-plus/lint/plugins";

import { coverageNodeHint, coverageRangeHint } from "./coverage.ts";
import { noRawAppRouteLiterals } from "./lint-app-routes.ts";
import { noBooleanFlagParams } from "./lint-boolean-flag-params.ts";
import { noLiteralCheckList } from "./lint-check-lists.ts";
import { maxContractMembers } from "./lint-contract-members.ts";
import { noHardcodedMembershipRoleCheck } from "./lint-membership-roles.ts";
import { noAlwaysSkippedTest } from "./lint-playwright.ts";
import { noLeadingSectionDivider, noRawSectionHeading } from "./lint-sections.ts";
import { noServerModuleLet } from "./lint-server-state.ts";
import { preferSharedToolingClients } from "./lint-tooling-clients.ts";
import { noFixtureTestModifiers } from "./lint-vitest-fixtures.ts";
import { preferSharedFakeTimerWait } from "./lint-vitest-timers.ts";

const SUPPRESSION_COMMENT = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?:\s+|$)(.*)$/s;

const hasSuppressionReason = (rest: string) => {
  const separator = rest.indexOf("--");
  if (separator < 0) {
    return false;
  }
  const rules = rest.slice(0, separator).trim();
  const reason = rest.slice(separator + 2).trim();
  return rules.length > 0 && reason.length > 0;
};

const requireSuppressionReason = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Require an inline -- reason on lint suppression comments.",
    },
    messages: {
      missingReason:
        "Explain lint suppressions inline using `oxlint-disable... <rule> -- <reason>`.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = SUPPRESSION_COMMENT.exec(comment.value);
          if (!match) {
            continue;
          }
          if (!hasSuppressionReason(match[1] ?? "")) {
            context.report({ loc: comment.loc, messageId: "missingReason" });
          }
        }
      },
    };
  },
});

const noCoverageIgnore = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Flag coverage-ignore directives for explicit owner review." },
    messages: {
      coverageIgnore:
        "Coverage-ignore directives require explicit owner approval under the testing guide.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (coverageNodeHint.test(comment.value)) {
            context.report({ loc: comment.loc, messageId: "coverageIgnore" });
          }
        }

        let offset = 0;
        for (const line of context.sourceCode.text.split("\n")) {
          const hint = coverageRangeHint.exec(line);
          if (hint) {
            const start = offset + hint.index;
            context.report({
              loc: {
                start: context.sourceCode.getLocFromIndex(start),
                end: context.sourceCode.getLocFromIndex(start + hint[0].length),
              },
              messageId: "coverageIgnore",
            });
          }
          offset += line.length + 1;
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "merit" },
  rules: {
    "max-contract-members": maxContractMembers,
    "require-suppression-reason": requireSuppressionReason,
    "no-always-skipped-test": noAlwaysSkippedTest,
    "no-boolean-flag-params": noBooleanFlagParams,
    "no-coverage-ignore": noCoverageIgnore,
    "no-fixture-test-modifiers": noFixtureTestModifiers,
    "no-hardcoded-membership-role-check": noHardcodedMembershipRoleCheck,
    "no-leading-section-divider": noLeadingSectionDivider,
    "no-literal-check-list": noLiteralCheckList,
    "no-raw-app-route-literals": noRawAppRouteLiterals,
    "no-raw-section-heading": noRawSectionHeading,
    "no-server-module-let": noServerModuleLet,
    "prefer-shared-fake-timer-wait": preferSharedFakeTimerWait,
    "prefer-shared-tooling-clients": preferSharedToolingClients,
  },
});
