import { defineRule } from "vite-plus/lint/plugins";

const literalStringList = /\bIN\s*\(\s*'(?:[^']|'')*'(?:\s*,\s*'(?:[^']|'')*')*\s*\)/iu;

export const noLiteralCheckList = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require shared values for string lists in Drizzle CHECK SQL." },
    messages: {
      literalList: "Use enumCheck or sqlStringList with named values in schema CHECK constraints.",
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const condition = node.arguments[1];
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "check" &&
          condition?.type === "TaggedTemplateExpression" &&
          condition.tag.type === "Identifier" &&
          condition.tag.name === "sql" &&
          condition.quasi.quasis.some(({ value }) =>
            literalStringList.test(value.cooked ?? value.raw),
          )
        ) {
          context.report({ node: condition, messageId: "literalList" });
        }
      },
    };
  },
});
