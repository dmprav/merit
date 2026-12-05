import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const positionalBoolean = (param: ESTree.ParamPattern) => {
  const pattern = param.type === "TSParameterProperty" ? param.parameter : param;
  const binding = pattern.type === "AssignmentPattern" ? pattern.left : pattern;
  if (binding.type !== "Identifier") {
    return undefined;
  }

  const annotatedBoolean = binding.typeAnnotation?.typeAnnotation.type === "TSBooleanKeyword";
  const booleanDefault =
    pattern.type === "AssignmentPattern" &&
    pattern.right.type === "Literal" &&
    typeof pattern.right.value === "boolean";
  if (!annotatedBoolean && !booleanDefault) {
    return undefined;
  }

  return binding.optional || pattern.type === "AssignmentPattern" ? "optional" : "required";
};

export const noBooleanFlagParams = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require explicit operation arguments in production non-UI code." },
    messages: {
      falseSentinel: "Replace the false sentinel with a discriminated union or separate operation.",
      optionalBoolean: "Use a named option or require an explicit boolean domain value.",
      multipleBooleans: "Use named options for multiple boolean parameters.",
    },
  },
  createOnce(context) {
    const checkParameters = ({
      params,
    }: Extract<ESTree.Node, { params: ESTree.ParamPattern[] }>) => {
      let booleanCount = 0;
      for (const param of params) {
        const kind = positionalBoolean(param);
        if (!kind) {
          continue;
        }

        booleanCount++;
        if (kind === "optional") {
          context.report({ node: param, messageId: "optionalBoolean" });
        }
        if (booleanCount === 2) {
          context.report({ node: param, messageId: "multipleBooleans" });
        }
      }
    };

    return {
      // Check aliases too, so extracting an argument type cannot bypass the rule.
      TSUnionType(node) {
        if (
          node.types.some(
            (type) =>
              type.type === "TSLiteralType" &&
              type.literal.type === "Literal" &&
              type.literal.value === false,
          )
        ) {
          context.report({ node, messageId: "falseSentinel" });
        }
      },
      ArrowFunctionExpression: checkParameters,
      FunctionDeclaration: checkParameters,
      FunctionExpression: checkParameters,
      TSDeclareFunction: checkParameters,
      TSEmptyBodyFunctionExpression: checkParameters,
      TSMethodSignature: checkParameters,
      TSCallSignatureDeclaration: checkParameters,
      TSConstructSignatureDeclaration: checkParameters,
      TSFunctionType: checkParameters,
      TSConstructorType: checkParameters,
    };
  },
});
