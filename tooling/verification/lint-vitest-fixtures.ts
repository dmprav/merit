import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

const fixtureMethods = new Set(["extend", "each", "for", "runIf", "skipIf"]);
const fixtureModifiers = new Set(["concurrent", "sequential", "fails"]);

const commentedCall =
  /^\s*\*?\s*([$\w]+)(?:\.(?:only|skip|concurrent|sequential|fails|each|for|runIf|skipIf))*\s*\((?:.*[[\](){},;])?\s*$/gm;

// Comments have no identifier reference. Resolve both live and commented calls
// against the binding in scope so an unrelated, shadowing name stays valid.
const isFixtureBinding = (
  source: SourceCode,
  node: ESTree.Node,
  name: string,
  seen = new Set<ESTree.Expression>(),
  derived = false,
): boolean => {
  const scope = source.scopeManager.acquire(node, true) ?? source.getScope(node);
  for (let current: typeof scope | null = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (!variable) {
      continue;
    }
    const definition = variable.defs[0]?.node;
    if (definition?.type === "ImportSpecifier" && definition.imported.type === "Identifier") {
      const imported = definition.imported.name;
      const parent = definition.parent;
      return (
        imported.endsWith("Test") ||
        (derived &&
          (imported === "test" || imported === "it") &&
          parent.type === "ImportDeclaration" &&
          (parent.source.value === "vite-plus/test" || parent.source.value === "vitest"))
      );
    }
    return (
      definition?.type === "VariableDeclarator" &&
      !!definition.init &&
      isFixture(source, definition.init, seen, true)
    );
  }
  return false;
};

const isFixture = (
  source: SourceCode,
  expression: ESTree.Expression,
  seen = new Set<ESTree.Expression>(),
  derived = false,
): boolean => {
  if (seen.has(expression)) {
    return false;
  }
  seen.add(expression);
  if (expression.type === "Identifier") {
    return isFixtureBinding(source, expression, expression.name, seen, derived);
  }
  const member = expression.type === "CallExpression" ? expression.callee : expression;
  const methods = expression.type === "CallExpression" ? fixtureMethods : fixtureModifiers;
  return (
    member.type === "MemberExpression" &&
    !member.computed &&
    methods.has(member.property.name) &&
    isFixture(source, member.object, seen, derived || member.property.name === "extend")
  );
};

export const noFixtureTestModifiers = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep custom Vitest fixtures from focusing or disabling tests." },
    messages: {
      modifier: "Remove .{{modifier}} from this Vitest fixture.",
      commented: "Restore or remove this commented-out Vitest fixture test.",
    },
  },
  createOnce(context) {
    return {
      Program(program) {
        const source = context.sourceCode;
        for (const comment of source.getAllComments()) {
          for (const match of comment.value.matchAll(commentedCall)) {
            const node = source.getNodeByRangeIndex(comment.range[0]) ?? program;
            if (match[1] && isFixtureBinding(source, node, match[1])) {
              context.report({ loc: comment.loc, messageId: "commented" });
              break;
            }
          }
        }
      },
      MemberExpression(node) {
        const property = node.property;
        const modifier =
          !node.computed && property.type === "Identifier"
            ? property.name
            : property.type === "Literal"
              ? property.value
              : undefined;
        if (
          (modifier === "only" || modifier === "skip") &&
          isFixture(context.sourceCode, node.object)
        ) {
          context.report({ node: property, messageId: "modifier", data: { modifier } });
        }
      },
    };
  },
});
