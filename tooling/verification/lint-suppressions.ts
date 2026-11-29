import { definePlugin, defineRule } from "vite-plus/lint/plugins";

import { noFixtureTestModifiers } from "./lint-vitest-fixtures.ts";

const SUPPRESSION_COMMENT = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?:\s+|$)(.*)$/s;

// The Playwright rule accepts a literal true when conditional annotations are enabled.
const noAlwaysSkippedTest = defineRule({
  meta: {
    type: "problem",
    messages: { alwaysSkipped: "Use a project or runtime condition for this annotation." },
  },
  createOnce(context) {
    return {
      "CallExpression[callee.object.name=/^(test|testInfo)$/][callee.property.name=/^(skip|fixme)$/][arguments.0.raw=true]"(
        node,
      ) {
        context.report({ node, messageId: "alwaysSkipped" });
      },
    };
  },
});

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

const COVERAGE_IGNORE_COMMENT =
  /^\s*\*?\s*(?:v8|istanbul|c8|node:coverage)\s+ignore\s+(?:next|if|else|file|start|stop)\b/u;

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
          if (COVERAGE_IGNORE_COMMENT.test(comment.value)) {
            context.report({ loc: comment.loc, messageId: "coverageIgnore" });
          }
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "merit" },
  rules: {
    "require-suppression-reason": requireSuppressionReason,
    "no-always-skipped-test": noAlwaysSkippedTest,
    "no-coverage-ignore": noCoverageIgnore,
    "no-fixture-test-modifiers": noFixtureTestModifiers,
  },
});
