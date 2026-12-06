import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

import { propertyName } from "./lint-test-calls.ts";

const vitestModules = new Set(["vitest", "vite-plus/test"]);
const testingLibraryModules = new Set(["@testing-library/react", "@testing-library/dom"]);

const importedName = (
  source: SourceCode,
  node: ESTree.IdentifierReference,
  modules: ReadonlySet<string>,
) => {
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
    return definition?.type === "ImportSpecifier" &&
      definition.imported.type === "Identifier" &&
      definition.parent.type === "ImportDeclaration" &&
      modules.has(definition.parent.source.value)
      ? definition.imported.name
      : undefined;
  }
  return undefined;
};

const viMethod = (source: SourceCode, { callee }: ESTree.CallExpression) =>
  callee.type === "MemberExpression" &&
  callee.object.type === "Identifier" &&
  importedName(source, callee.object, vitestModules) === "vi"
    ? propertyName(callee)
    : undefined;

const isTestingLibraryWait = (source: SourceCode, { callee }: ESTree.CallExpression) => {
  if (callee.type === "Identifier") {
    const name = importedName(source, callee, testingLibraryModules);
    return name === "waitFor" || name === "waitForElementToBeRemoved";
  }
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    /^(?:findBy|findAllBy)/.test(propertyName(callee) ?? "") &&
    importedName(source, callee.object, testingLibraryModules) === "screen"
  );
};

const asCall = (node: ESTree.Node) => {
  const expression = node.type === "ExpressionStatement" ? node.expression : node;
  const call = expression.type === "AwaitExpression" ? expression.argument : expression;
  return call.type === "CallExpression" ? call : undefined;
};

const usesManualClock = (options?: ESTree.CallExpression["arguments"][number]) => {
  if (options?.type !== "ObjectExpression") {
    return options === undefined;
  }
  for (const option of options.properties.toReversed()) {
    if (option.type === "SpreadElement" || (option.computed && option.key.type !== "Literal")) {
      return false;
    }
    const { key, value } = option;
    const name = key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : null;
    if (name === "shouldAdvanceTime") {
      return value.type === "Literal" && value.value === false;
    }
  }
  return true;
};

const timerSwitch = (source: SourceCode, node: ESTree.Node) => {
  const call = asCall(node);
  if (!call) {
    return undefined;
  }
  const method = viMethod(source, call);
  if (method === "useFakeTimers") {
    return usesManualClock(call.arguments[0]) ? "manual-fake" : "other-fake";
  }
  return method === "useRealTimers" ? "real" : undefined;
};

const lastTimerSwitch = (source: SourceCode, nodes: readonly ESTree.Node[]) =>
  nodes.findLast((node) => timerSwitch(source, node) !== undefined);

const setupTimerState = (source: SourceCode, node: ESTree.Node, hook: string) => {
  const call = asCall(node);
  if (
    call?.callee.type !== "Identifier" ||
    importedName(source, call.callee, vitestModules) !== hook
  ) {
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

const timerModeAtCall = (source: SourceCode, call: ESTree.CallExpression) => {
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
  return "real";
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
        if (method === "waitFor" || isTestingLibraryWait(source, call)) {
          const mode = timerModeAtCall(source, call);
          if (mode === "manual-fake" || (mode === "other-fake" && method === "waitFor")) {
            waits.add(call);
          }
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
