import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

const fixtureModules = new Set([
  "@playwright/test",
  "@merit/test-support/browser",
  "./workspace-test",
  "./checks",
]);
const testCallbacks = new Set([
  "beforeAll",
  "beforeEach",
  "afterEach",
  "afterAll",
  "only",
  "skip",
  "fixme",
  "fail",
]);

const propertyName = (member: ESTree.MemberExpression) => {
  if (!member.computed) {
    return member.property.name;
  }
  if (member.property.type === "Literal" && typeof member.property.value === "string") {
    return member.property.value;
  }
  if (member.property.type === "TemplateLiteral" && !member.property.expressions.length) {
    return member.property.quasis[0]?.value.cooked;
  }
  return undefined;
};

const binding = (source: SourceCode, node: ESTree.Node) =>
  source.getScope(node).references.find((reference) => reference.identifier === node)?.resolved
    ?.defs[0];

const isFixtureImport = (source: SourceCode, node: ESTree.Node) => {
  const imported = binding(source, node)?.node;
  return (
    imported?.type === "ImportSpecifier" &&
    imported.imported.type === "Identifier" &&
    imported.imported.name === "test" &&
    imported.parent.type === "ImportDeclaration" &&
    fixtureModules.has(imported.parent.source.value.replace(/\.ts$/, ""))
  );
};

const isTestInfoParameter = (source: SourceCode, node: ESTree.Node) => {
  const definition = binding(source, node);
  const fn = definition?.node;
  if (
    definition?.type !== "Parameter" ||
    (fn?.type !== "ArrowFunctionExpression" && fn?.type !== "FunctionExpression") ||
    fn.params[1] !== definition.name ||
    fn.parent.type !== "CallExpression" ||
    fn.parent.arguments.at(-1) !== fn
  ) {
    return false;
  }
  const callee = fn.parent.callee;
  if (callee.type !== "MemberExpression") {
    return isFixtureImport(source, callee);
  }
  return testCallbacks.has(propertyName(callee) ?? "") && isFixtureImport(source, callee.object);
};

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
          !["skip", "fixme"].includes(propertyName(callee) ?? "") ||
          !returnsTrue(node.arguments[0])
        ) {
          return;
        }
        const receiver = callee.object;
        const { sourceCode } = context;
        if (
          isFixtureImport(sourceCode, receiver) ||
          isTestInfoParameter(sourceCode, receiver) ||
          (receiver.type === "CallExpression" &&
            receiver.callee.type === "MemberExpression" &&
            propertyName(receiver.callee) === "info" &&
            isFixtureImport(sourceCode, receiver.callee.object))
        ) {
          context.report({ node, messageId: "alwaysSkipped" });
        }
      },
    };
  },
});
