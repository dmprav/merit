import type { ESTree } from "vite-plus/lint/plugins";

export const propertyName = (
  node: ESTree.MemberExpression | Extract<ESTree.Node, { type: "Property" }>,
) => {
  const key = node.type === "MemberExpression" ? node.property : node.key;
  if (!node.computed && (key.type === "Identifier" || key.type === "PrivateIdentifier")) {
    return key.name;
  }
  if (key.type === "Literal" && typeof key.value === "string") {
    return key.value;
  }
  if (key.type === "TemplateLiteral" && !key.expressions.length) {
    return key.quasis[0]?.value.cooked;
  }
  return undefined;
};
