import { definePlugin, defineRule } from "vite-plus/lint/plugins";

import { propertyName } from "../lint-test-calls.ts";
import { featureViewDateFormatting } from "./date-formatting.ts";
import { cryptoHashImports } from "./restricted-imports.ts";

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

const subtleDigest = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep Web Crypto digest calls inside the shared crypto package." },
    messages: { useCrypto: cryptoHashImports.message },
  },
  createOnce(context) {
    return {
      MemberExpression(node) {
        const { object } = node;
        const receiver = object.type === "MemberExpression" ? propertyName(object) : undefined;
        if (
          propertyName(node) === "digest" &&
          (receiver === "subtle" || (object.type === "Identifier" && object.name === "subtle"))
        ) {
          context.report({ node, messageId: "useCrypto" });
        }
      },
    };
  },
});

const keyboardComposition = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use the shared composition check for keyboard events." },
    messages: {
      useHelper: "Use isComposing from @merit/ui/is-composing to handle Safari IME keys.",
    },
  },
  createOnce(context) {
    return {
      MemberExpression(node) {
        if (propertyName(node) === "isComposing") {
          context.report({ node, messageId: "useHelper" });
        }
      },
      Property(node) {
        if (node.parent.type === "ObjectPattern" && propertyName(node) === "isComposing") {
          context.report({ node, messageId: "useHelper" });
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "merit-architecture" },
  rules: {
    "business-server-role": businessServerRole,
    "feature-view-date-formatting": featureViewDateFormatting,
    "keyboard-composition": keyboardComposition,
    "subtle-digest": subtleDigest,
  },
});
