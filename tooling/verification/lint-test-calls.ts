import type { ESTree } from "vite-plus/lint/plugins";

export const propertyName = (member: ESTree.MemberExpression) => {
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
