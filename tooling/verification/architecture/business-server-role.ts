import { definePlugin, defineRule } from "vite-plus/lint/plugins";

const businessServerRole = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require every production business server file to have a source role." },
    messages: { unclassified: "Business server files must belong to a registered role." },
  },
  createOnce(context) {
    return {
      Program(node) {
        context.report({ node, messageId: "unclassified" });
      },
    };
  },
});

export default definePlugin({
  meta: { name: "merit-architecture" },
  rules: { "business-server-role": businessServerRole },
});
