import { defineRule, type ESTree, type SourceCode } from "vite-plus/lint/plugins";

const fixtureMethods = new Set(["extend", "each", "for", "runIf", "skipIf"]);
const fixtureModifiers = new Set(["concurrent", "sequential", "fails"]);

// Native Vitest rules recognize runner imports. Trace Merit's named fixture exports,
// including local aliases and suites derived from them with .extend().
const isFixture = (
  source: SourceCode,
  expression: ESTree.Expression,
  seen = new Set<ESTree.Expression>(),
): boolean => {
  if (seen.has(expression)) {
    return false;
  }
  seen.add(expression);
  if (expression.type === "Identifier") {
    const binding = source
      .getScope(expression)
      .references.find(({ identifier }) => identifier === expression);
    const definition = binding?.resolved?.defs[0]?.node;
    if (definition?.type === "ImportSpecifier") {
      return definition.imported.type === "Identifier" && definition.imported.name.endsWith("Test");
    }
    return (
      definition?.type === "VariableDeclarator" &&
      !!definition.init &&
      isFixture(source, definition.init, seen)
    );
  }
  const member = expression.type === "CallExpression" ? expression.callee : expression;
  const methods = expression.type === "CallExpression" ? fixtureMethods : fixtureModifiers;
  return (
    member.type === "MemberExpression" &&
    !member.computed &&
    methods.has(member.property.name) &&
    isFixture(source, member.object, seen)
  );
};

export const noFixtureTestModifiers = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep custom Vitest fixtures from focusing or disabling tests." },
    messages: { modifier: "Remove .{{modifier}} from this Vitest fixture." },
  },
  createOnce(context) {
    return {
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
