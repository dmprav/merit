import { defineRule } from "vite-plus/lint/plugins";

export const noServerModuleLet = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require server runtimes to own mutable state." },
    messages: {
      moduleLet: "Keep mutable server state inside the runtime or function that owns it.",
    },
  },
  createOnce(context) {
    return {
      'Program > VariableDeclaration[kind="let"], ExportNamedDeclaration > VariableDeclaration[kind="let"]'(
        node,
      ) {
        context.report({ node, messageId: "moduleLet" });
      },
    };
  },
});
