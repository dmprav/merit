import { defineRule, type ESTree } from "vite-plus/lint/plugins";

import { propertyName } from "./lint-test-calls.ts";

const githubRestUrl = /https:\/\/api\.github\.com(?=[/:?#]|$)/iu;

const staticString = (node: ESTree.Node | null | undefined) => {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked;
  }
  return undefined;
};

export const preferSharedToolingClients = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use the shared git, changed-file, and GitHub REST helpers in tooling." },
    messages: {
      git: "Use runGit or runGitBuffer from tooling/git.ts to run git.",
      changedFiles:
        "Use readChangedFiles from tooling/verification/verification-record.ts to list changed files.",
      github: "Use createGitHubRestClient from tooling/agents/github.ts for GitHub REST requests.",
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === "MemberExpression"
            ? propertyName(callee)
            : callee.type === "Identifier" && callee.name;
        if (
          (name === "execFileSync" || name === "spawnSync") &&
          staticString(node.arguments[0]) === "git"
        ) {
          context.report({ node, messageId: "git" });
        }
      },
      ArrayExpression(node) {
        if (staticString(node.elements[0]) !== "diff") {
          return;
        }
        for (const element of node.elements.slice(1)) {
          const arg = staticString(element);
          if (arg === "--") {
            break;
          }
          if (arg === "--name-only" || arg === "--name-status") {
            context.report({ node, messageId: "changedFiles" });
            break;
          }
        }
      },
      Literal(node) {
        if (typeof node.value === "string" && githubRestUrl.test(node.value)) {
          context.report({ node, messageId: "github" });
        }
      },
      TemplateLiteral(node) {
        if (node.quasis.some(({ value }) => githubRestUrl.test(value.cooked ?? value.raw))) {
          context.report({ node, messageId: "github" });
        }
      },
    };
  },
});
