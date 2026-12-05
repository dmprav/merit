import { defineRule, type ESTree } from "vite-plus/lint/plugins";

import { propertyName } from "./lint-test-calls.ts";

const roles = [
  "program_manager",
  "committee_reader",
  "member",
  "reviewer",
  "owner",
  "administrator",
];
const membershipRoles = new Set(roles);
const predicates = new Set(["eq", "ne", "inArray", "notInArray"]);
const sqlRoleCheck = new RegExp(
  String.raw`(?:^|[\s.(,])(?:role\b|"role")\s*(?:(?:not\s+)?in\s*\(|(?:=|<>|!=)\s*'(?:${roles.join("|")})')`,
  "i",
);

const memberAccess = (node: ESTree.Node | undefined) => {
  const expression = node?.type === "ChainExpression" ? node.expression : node;
  return expression?.type === "MemberExpression" ? expression : undefined;
};

const isMembershipColumn = (node: ESTree.Node | undefined, column: string) => {
  const member = memberAccess(node);
  return (
    member?.object.type === "Identifier" &&
    member.object.name === "memberships" &&
    propertyName(member) === column
  );
};

const roleLiteral = (node: ESTree.Node | undefined) =>
  node?.type === "Literal" && typeof node.value === "string" && membershipRoles.has(node.value)
    ? node.value
    : undefined;

const isRoleComparison = (column: ESTree.Node, value: ESTree.Node) => {
  const member = memberAccess(column);
  return member && propertyName(member) === "role" && roleLiteral(value) !== undefined;
};

const callableName = (node: ESTree.Node) => {
  const member = memberAccess(node);
  return node.type === "Identifier" ? node.name : member && propertyName(member);
};

const sqlText = ({ quasis, expressions }: ESTree.TemplateLiteral) => {
  let text = "";
  for (const [index, { value }] of quasis.entries()) {
    text += value.cooked ?? value.raw;
    const expression = expressions[index];
    if (expression) {
      const role = roleLiteral(expression);
      text += isMembershipColumn(expression, "role") ? "role" : role ? `'${role}'` : "?";
    }
  }
  return text;
};

export const noHardcodedMembershipRoleCheck = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require shared authorization policy for membership-role checks." },
    messages: {
      usePolicy:
        "Use @merit/access policy predicates, membershipScope from @merit/organizations/scope, or workspace capability booleans such as canAssessGrants.",
    },
  },
  createOnce(context) {
    return {
      BinaryExpression(node) {
        if (
          (node.operator === "===" || node.operator === "!==") &&
          (isRoleComparison(node.left, node.right) || isRoleComparison(node.right, node.left))
        ) {
          context.report({ node, messageId: "usePolicy" });
        }
      },
      CallExpression(node) {
        const predicate = callableName(node.callee);
        if (
          predicate &&
          predicates.has(predicate) &&
          node.arguments.some(
            (argument) =>
              isMembershipColumn(argument, "role") ||
              isMembershipColumn(argument, "administration"),
          )
        ) {
          context.report({ node, messageId: "usePolicy" });
        }
      },
      TaggedTemplateExpression(node) {
        if (callableName(node.tag) === "sql" && sqlRoleCheck.test(sqlText(node.quasi))) {
          context.report({ node, messageId: "usePolicy" });
        }
      },
    };
  },
});
