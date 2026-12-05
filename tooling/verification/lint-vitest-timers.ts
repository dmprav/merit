import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

import { propertyName } from "./lint-test-calls.ts";

const vitestImport = (source: SourceCode, node: ESTree.IdentifierReference, imported: string) => {
  for (
    let scope: ReturnType<SourceCode["getScope"]> | null = source.getScope(node);
    scope;
    scope = scope.upper
  ) {
    const binding = scope.set.get(node.name);
    if (!binding) {
      continue;
    }
    const definition = binding.defs[0]?.node;
    return (
      definition?.type === "ImportSpecifier" &&
      definition.imported.type === "Identifier" &&
      definition.imported.name === imported &&
      definition.parent.type === "ImportDeclaration" &&
      ["vitest", "vite-plus/test"].includes(String(definition.parent.source.value))
    );
  }
  return false;
};

const viMethod = (source: SourceCode, { callee }: ESTree.CallExpression) =>
  callee.type === "MemberExpression" &&
  callee.object.type === "Identifier" &&
  vitestImport(source, callee.object, "vi")
    ? propertyName(callee)
    : undefined;

const asCall = (node: ESTree.Node) => {
  const expression = node.type === "ExpressionStatement" ? node.expression : node;
  const call = expression.type === "AwaitExpression" ? expression.argument : expression;
  return call.type === "CallExpression" ? call : undefined;
};

const timerSwitch = (source: SourceCode, node: ESTree.Node) => {
  const call = asCall(node);
  const method = call && viMethod(source, call);
  if (method === "useFakeTimers" || method === "useRealTimers") {
    return method === "useFakeTimers";
  }
  return undefined;
};

const lastTimerSwitch = (source: SourceCode, nodes: readonly ESTree.Node[]) =>
  nodes.findLast((node) => timerSwitch(source, node) !== undefined);

const setupTimerState = (source: SourceCode, node: ESTree.Node, hook: string) => {
  const call = asCall(node);
  if (call?.callee.type !== "Identifier" || !vitestImport(source, call.callee, hook)) {
    return undefined;
  }
  const callback = call.arguments[0];
  if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression") {
    return undefined;
  }
  const body = callback.body;
  const last = body?.type === "BlockStatement" ? lastTimerSwitch(source, body.body) : body;
  return last ? timerSwitch(source, last) : undefined;
};

const usesFakeTimers = (source: SourceCode, call: ESTree.CallExpression) => {
  for (let node: ESTree.Node | null = call.parent; node; node = node.parent) {
    if (node.type !== "BlockStatement" && node.type !== "Program") {
      continue;
    }
    const earlier = node.body.filter((statement) => statement.range[1] <= call.range[0]);
    const direct = lastTimerSwitch(source, earlier);
    if (direct) {
      return timerSwitch(source, direct);
    }
    for (const hook of ["beforeEach", "beforeAll"]) {
      for (const statement of node.body.toReversed()) {
        const state = setupTimerState(source, statement, hook);
        if (state !== undefined) {
          return state;
        }
      }
    }
  }
  return false;
};

const advancesTimers = /^(?:advanceTimers|runAllTimers|runOnlyPendingTimers)/;

export const preferSharedFakeTimerWait = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Use the shared component wait when polling with fake timers." },
    messages: {
      useSharedWait:
        "Use waitForWithTimers from @merit/test-support/ui/timers to wait with fake timers.",
    },
  },
  createOnce(context) {
    const waits = new Set<ESTree.CallExpression>();
    return {
      Program() {
        waits.clear();
      },
      CallExpression(call) {
        const source = context.sourceCode;
        const method = viMethod(source, call);
        if (method === "waitFor" && usesFakeTimers(source, call)) {
          waits.add(call);
        }
        if (method && advancesTimers.test(method)) {
          for (let parent: ESTree.Node | null = call.parent; parent; parent = parent.parent) {
            if (parent.type === "CallExpression" && viMethod(source, parent) === "waitFor") {
              waits.add(parent);
              break;
            }
          }
        }
      },
      "Program:exit"() {
        for (const call of waits) {
          context.report({ node: call.callee, messageId: "useSharedWait" });
        }
      },
    };
  },
});
