import { defineRule } from "vite-plus/lint/plugins";

export const noRawAppRouteLiterals = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use shared product links for AI tool responses." },
    messages: {
      rawAppRoute: "Use productLinks to build /app/ routes for AI tools.",
    },
  },
  createOnce(context) {
    return {
      Literal(node) {
        if (typeof node.value === "string" && node.value.startsWith("/app/")) {
          context.report({ node, messageId: "rawAppRoute" });
        }
      },
      TemplateLiteral(node) {
        const prefix = node.quasis[0]?.value;
        if ((prefix?.cooked ?? prefix?.raw)?.startsWith("/app/")) {
          context.report({ node, messageId: "rawAppRoute" });
        }
      },
    };
  },
});
