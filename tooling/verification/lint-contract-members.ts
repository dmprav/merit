import { defineRule, type ESTree } from "vite-plus/lint/plugins";

const MAX_CONTRACT_MEMBERS = 12;
const contractName = /(?:Service|Operations|Dependencies)$/;

type ContractDeclaration = ESTree.TSInterfaceDeclaration | ESTree.TSTypeAliasDeclaration;

const isExported = ({ id, parent }: ContractDeclaration) => {
  if (parent.type === "ExportNamedDeclaration" || parent.type === "ExportDefaultDeclaration") {
    return true;
  }
  return (
    parent.type === "Program" &&
    parent.body.some(
      (statement) =>
        statement.type === "ExportNamedDeclaration" &&
        !statement.source &&
        statement.specifiers.some(
          ({ local }) => local.type === "Identifier" && local.name === id.name,
        ),
    )
  );
};

const countLiteralMembers = (type: ESTree.TSType): number => {
  switch (type.type) {
    case "TSTypeLiteral":
      return type.members.length;
    case "TSIntersectionType":
      return type.types.reduce((count, part) => count + countLiteralMembers(part), 0);
    case "TSParenthesizedType":
      return countLiteralMembers(type.typeAnnotation);
    default:
      return 0;
  }
};

export const maxContractMembers = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Limit the size of exported service, operation, and dependency contracts.",
    },
    messages: {
      oversizedContract:
        "{{name}} has {{count}} top-level members (maximum {{max}}). Segregate the contract by caller or role. See docs/foundations/architecture.md#design-boundaries-around-behavior.",
    },
  },
  createOnce(context) {
    const checkContract = (node: ContractDeclaration) => {
      const { name } = node.id;
      if (!contractName.test(name) || !isExported(node)) {
        return;
      }

      const count =
        node.type === "TSInterfaceDeclaration"
          ? node.body.body.length
          : countLiteralMembers(node.typeAnnotation);
      if (count > MAX_CONTRACT_MEMBERS) {
        context.report({
          node: node.id,
          messageId: "oversizedContract",
          data: { name, count, max: MAX_CONTRACT_MEMBERS },
        });
      }
    };

    return {
      TSInterfaceDeclaration: checkContract,
      TSTypeAliasDeclaration: checkContract,
    };
  },
});
