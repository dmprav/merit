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

const viMethod = (source: SourceCode, callee: ESTree.Node) =>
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

const timerModeForSwitch = (
  method: string | null | undefined,
  options?: ESTree.CallExpression["arguments"][number],
) => {
  if (method === "useFakeTimers") {
    return usesManualClock(options) ? "manual-fake" : "other-fake";
  }
  return method === "useRealTimers" ? "real" : undefined;
};

const timerSwitch = (source: SourceCode, node: ESTree.Node) => {
  const call = asCall(node);
  return call ? timerModeForSwitch(viMethod(source, call.callee), call.arguments[0]) : undefined;
};

const lastTimerSwitch = (source: SourceCode, nodes: readonly ESTree.Node[]) =>
  nodes.findLast((node) => timerSwitch(source, node) !== undefined);

type PollingApi = "testing-library" | "vitest";

const setupTimerState = (source: SourceCode, node: ESTree.Node, hook: string, api: PollingApi) => {
  const call = asCall(node);
  if (
    call?.callee.type !== "Identifier" ||
    importedName(source, call.callee, vitestModules) !== hook
  ) {
    return undefined;
  }
  const callback = call.arguments[0];
  if (api === "testing-library" && callback?.type === "MemberExpression") {
    return timerModeForSwitch(viMethod(source, callback));
  }
  if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression") {
    return undefined;
  }
  const body = callback.body;
  const last = body?.type === "BlockStatement" ? lastTimerSwitch(source, body.body) : body;
  return last ? timerSwitch(source, last) : undefined;
};

const timerModeAtCall = (source: SourceCode, call: ESTree.CallExpression, api: PollingApi) => {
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
        const state = setupTimerState(source, statement, hook, api);
        if (state !== undefined) {
          return state;
        }
      }
    }
  }
  return "real";
};

const needsSharedWait = (
  source: SourceCode,
  call: ESTree.CallExpression,
  method: ReturnType<typeof viMethod>,
) => {
  if (method === "waitFor") {
    const mode = timerModeAtCall(source, call, "vitest");
    return mode === "manual-fake" || mode === "other-fake";
  }
  return (
    isTestingLibraryWait(source, call) &&
    timerModeAtCall(source, call, "testing-library") === "manual-fake"
  );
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
        const method = viMethod(source, call.callee);
        if (needsSharedWait(source, call, method)) {
          waits.add(call);
        }
        if (method && advancesTimers.test(method)) {
          for (let parent: ESTree.Node | null = call.parent; parent; parent = parent.parent) {
            if (parent.type === "CallExpression" && viMethod(source, parent.callee) === "waitFor") {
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
