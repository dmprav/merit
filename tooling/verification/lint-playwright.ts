import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

import { propertyName } from "./lint-test-calls.ts";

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

const binding = (source: SourceCode, node: ESTree.Node) =>
  source.getScope(node).references.find((reference) => reference.identifier === node)?.resolved
    ?.defs[0];

const isFixture = (
  source: SourceCode,
  node: ESTree.Node,
  seen = new Set<ESTree.Node>(),
): boolean => {
  if (seen.has(node)) {
    return false;
  }
  seen.add(node);
  if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
    return propertyName(node.callee) === "extend" && isFixture(source, node.callee.object, seen);
  }
  if (node.type !== "Identifier") {
    return false;
  }
  const imported = binding(source, node)?.node;
  if (imported?.type === "VariableDeclarator" && imported.init) {
    return isFixture(source, imported.init, seen);
  }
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
    return isFixture(source, callee);
  }
  return testCallbacks.has(propertyName(callee) ?? "") && isFixture(source, callee.object);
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

const isGuarded = (call: ESTree.CallExpression) => {
  let child: ESTree.Node = call;
  while (child.type !== "Program") {
    const parent: ESTree.Node = child.parent;
    if (
      parent.type === "ArrowFunctionExpression" ||
      parent.type === "FunctionExpression" ||
      parent.type === "FunctionDeclaration"
    ) {
      return false;
    }
    if (
      ((parent.type === "IfStatement" || parent.type === "ConditionalExpression") &&
        parent.test !== child) ||
      (parent.type === "LogicalExpression" && parent.right === child) ||
      parent.type === "SwitchCase"
    ) {
      return true;
    }
    child = parent;
  }
  return false;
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
          !["skip", "fixme"].includes(propertyName(callee) ?? "")
        ) {
          return;
        }
        const receiver = callee.object;
        const { sourceCode } = context;
        const info =
          receiver.type === "CallExpression" &&
          receiver.callee.type === "MemberExpression" &&
          propertyName(receiver.callee) === "info" &&
          isFixture(sourceCode, receiver.callee.object);
        const literalSkip =
          returnsTrue(node.arguments[0]) &&
          (info || isFixture(sourceCode, receiver) || isTestInfoParameter(sourceCode, receiver));
        if ((literalSkip || (info && node.arguments.length === 0)) && !isGuarded(node)) {
          context.report({ node, messageId: "alwaysSkipped" });
        }
      },
    };
  },
});
