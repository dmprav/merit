import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const returnsTrue = (condition: ESTree.CallExpression["arguments"][number] | undefined) => {
  if (condition?.type !== "ArrowFunctionExpression" && condition?.type !== "FunctionExpression") {
    return condition?.type === "Literal" && condition.value === true;
  }
  const body = condition.body;
  if (body?.type !== "BlockStatement") {
    return body?.type === "Literal" && body.value === true;
  }
  const [statement] = body.body;
  return (
    body.body.length === 1 &&
    statement?.type === "ReturnStatement" &&
    statement.argument?.type === "Literal" &&
    statement.argument.value === true
  );
};

// The upstream rule allows any argument when conditional annotations are enabled.
export const noAlwaysSkippedTest = defineRule({
  meta: {
    type: "problem",
    messages: { alwaysSkipped: "Use a project or runtime condition for this annotation." },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          (callee.property.name !== "skip" && callee.property.name !== "fixme") ||
          !returnsTrue(node.arguments[0])
        ) {
          return;
        }
        const receiver = callee.object;
        if (
          (receiver.type === "Identifier" && ["test", "testInfo"].includes(receiver.name)) ||
          (receiver.type === "CallExpression" &&
            receiver.callee.type === "MemberExpression" &&
            !receiver.callee.computed &&
            receiver.callee.property.name === "info" &&
            receiver.callee.object.type === "Identifier" &&
            receiver.callee.object.name === "test")
        ) {
          context.report({ node, messageId: "alwaysSkipped" });
        }
      },
    };
  },
});
