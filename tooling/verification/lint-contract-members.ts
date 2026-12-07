import { isPrivateIdentifier, SyntaxKind } from "typescript/unstable/ast";
import {
  ModifierFlags,
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Checker,
  type NodeHandle,
  type Symbol,
  type Type,
} from "typescript/unstable/sync";
import { defineRule, type ESTree } from "vite-plus/lint/plugins";

import { projectFor } from "./lint-typescript-project.ts";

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

const classMemberKinds = new Set([
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.Parameter,
]);

const isNonPublic = (declaration: NodeHandle) => {
  if (!classMemberKinds.has(declaration.kind)) {
    return false;
  }
  const member = declaration.resolve();
  if (!member || !("modifierFlags" in member) || typeof member.modifierFlags !== "number") {
    return false;
  }
  return Boolean(
    member.modifierFlags & ModifierFlags.NonPublicAccessibilityModifier ||
    member.forEachChild((child) => isPrivateIdentifier(child) || undefined),
  );
};

const typeParts = (checker: Checker, type: Type): readonly Type[] => {
  if (type.isIntersectionType() || type.isUnionType()) {
    return type.getTypes().flatMap((part) => typeParts(checker, part));
  }
  const constraint = type.isTypeParameter() ? checker.getBaseConstraintOfType(type) : undefined;
  return constraint && constraint.id !== type.id ? typeParts(checker, constraint) : [type];
};

const propertyNames = (checker: Checker, type: Type) =>
  checker
    .getPropertiesOfType(type)
    .filter(({ declarations }) => !declarations.some(isNonPublic))
    .map(({ escapedName }) => escapedName);

const indexKeys = (checker: Checker, type: Type) =>
  checker.getIndexInfosOfType(type).map(({ keyType }) => keyType.id);

const countResolvedMembers = (checker: Checker, type: Type) => {
  if (type.isErrorType()) {
    return;
  }
  const parts = typeParts(checker, type);
  const objectParts = parts.filter((part) => !(part.flags & TypeFlags.Primitive));
  if (objectParts.length === 0) {
    return 0;
  }
  const properties = propertyNames(checker, type);
  const indexes = indexKeys(checker, type);
  const signatures =
    checker.getSignaturesOfType(type, SignatureKind.Call).length +
    checker.getSignaturesOfType(type, SignatureKind.Construct).length;

  if (parts.length === objectParts.length) {
    return properties.length + indexes.length + signatures;
  }

  // Keep the resolved surface while removing members supplied only by primitive boxing.
  const declaredProperties = new Set(objectParts.flatMap((part) => propertyNames(checker, part)));
  const declaredIndexes = new Set(objectParts.flatMap((part) => indexKeys(checker, part)));
  return (
    properties.filter((name) => declaredProperties.has(name)).length +
    indexes.filter((key) => declaredIndexes.has(key)).length +
    signatures
  );
};

const countContractMembers = (
  file: string,
  node: ContractDeclaration,
  checkedInterfaces: Set<Symbol>,
) => {
  if (node.type === "TSTypeAliasDeclaration" && node.typeAnnotation.type === "TSTypeLiteral") {
    return node.typeAnnotation.members.length;
  }
  const checker = projectFor(file)?.checker;
  const symbol = checker?.resolveName(node.id.name, SymbolFlags.Type, {
    document: file,
    position: node.id.range[0],
  });
  const fallback =
    node.type === "TSInterfaceDeclaration"
      ? node.body.body.length
      : countLiteralMembers(node.typeAnnotation);
  if (!checker || !symbol) {
    return fallback;
  }
  if (node.type === "TSInterfaceDeclaration") {
    if (symbol.declarations.length === 1 && node.extends.length === 0) {
      return fallback;
    }
    if (checkedInterfaces.has(symbol)) {
      return 0;
    }
    checkedInterfaces.add(symbol);
  }
  return countResolvedMembers(checker, checker.getDeclaredTypeOfSymbol(symbol)) ?? fallback;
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
    const checkedInterfaces = new Set<Symbol>();

    const checkContract = (node: ContractDeclaration) => {
      const { name } = node.id;
      if (!contractName.test(name) || !isExported(node)) {
        return;
      }

      const count = countContractMembers(context.physicalFilename, node, checkedInterfaces);
      if (count > MAX_CONTRACT_MEMBERS) {
        context.report({
          node: node.id,
          messageId: "oversizedContract",
          data: { name, count, max: MAX_CONTRACT_MEMBERS },
        });
      }
    };

    return {
      Program: () => checkedInterfaces.clear(),
      TSInterfaceDeclaration: checkContract,
      TSTypeAliasDeclaration: checkContract,
    };
  },
});
