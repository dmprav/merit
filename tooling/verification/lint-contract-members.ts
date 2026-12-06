import {
  API,
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Snapshot,
  type Type,
} from "typescript/unstable/sync";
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

// Oxlint's JS rules have no type checker. Share one lazy TypeScript session between files.
let typescript: API | undefined;
let snapshot: Snapshot | undefined;

const checkerFor = (file: string) => {
  const project = snapshot?.getDefaultProjectForFile(file);
  if (project) {
    return project.checker;
  }
  typescript ??= new API();
  const next = typescript.updateSnapshot({ openFiles: [file] });
  snapshot?.dispose();
  snapshot = next;
  return next.getDefaultProjectForFile(file)?.checker;
};

// Primitive aliases expose the boxed type's methods through getPropertiesOfType.
const hasPrimitivePart = (type: Type): boolean =>
  Boolean(type.flags & TypeFlags.Primitive) ||
  ((type.isIntersectionType() || type.isUnionType()) && type.getTypes().some(hasPrimitivePart));

const countResolvedMembers = (file: string, { id }: ContractDeclaration) => {
  const checker = checkerFor(file);
  const symbol = checker?.resolveName(id.name, SymbolFlags.Type, {
    document: file,
    position: id.range[0],
  });
  if (!checker || !symbol) {
    return;
  }
  const type = checker.getDeclaredTypeOfSymbol(symbol);
  if (type.isErrorType() || hasPrimitivePart(type)) {
    return;
  }
  return (
    checker.getPropertiesOfType(type).length +
    checker.getIndexInfosOfType(type).length +
    checker.getSignaturesOfType(type, SignatureKind.Call).length +
    checker.getSignaturesOfType(type, SignatureKind.Construct).length
  );
};

const countContractMembers = (file: string, node: ContractDeclaration) => {
  if (node.type === "TSInterfaceDeclaration") {
    return node.extends.length
      ? (countResolvedMembers(file, node) ?? node.body.body.length)
      : node.body.body.length;
  }

  const type = node.typeAnnotation;
  return type.type === "TSTypeLiteral"
    ? type.members.length
    : (countResolvedMembers(file, node) ?? countLiteralMembers(type));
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

      const count = countContractMembers(context.physicalFilename, node);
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
