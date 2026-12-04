import type {
  Comment,
  PropertyKey as AstPropertyKey,
  TSSignature,
  TSType,
  TSInterfaceDeclaration,
  Function as FunctionNode,
  Node,
  Expression,
} from "oxc-parser";

import { type Module, type Lookup, resolveLocal, type Declaration } from "./card-declarations.ts";

export type Member = {
  name: string;
  type: string;
  optional: boolean;
  description: string;
  defaultValue?: string;
};

/** A list item or a JSDoc tag, but not a package name such as @merit/forms. */
const markdownBlock = /^(?:[-*] |\d+\. |@[a-z]+\b(?!\/))/;

/** Reflows a doc comment's hard-wrapped lines into paragraphs, keeping list items and code fences. */
const reflow = (lines: string[]) => {
  const blocks: string[] = [];
  let fenced = false;
  let open = false;
  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      fenced = !fenced;
      blocks.push(line);
      open = false;
    } else if (fenced) {
      blocks.push(line);
    } else if (line.trim() === "") {
      blocks.push("");
      open = false;
    } else if (open && !markdownBlock.test(line.trim())) {
      blocks[blocks.length - 1] += ` ${line.trim()}`;
    } else {
      blocks.push(line.trim());
      open = true;
    }
  }
  return blocks
    .join("\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
};

/** Storybook-relative links do not resolve in the published design system, so keep their text. */
const withoutStorybookLinks = (text: string) =>
  text.replaceAll(/\[([^\]]+)\]\(\?path=[^)]*\)/g, "$1");

const commentText = (comment: Comment) =>
  withoutStorybookLinks(
    reflow(
      comment.value
        .slice(1)
        .split("\n")
        .map((line) => line.replace(/^\s*\* ?/, "").trimEnd()),
    ),
  );

/** The doc comment directly above a node, as markdown text, or null. */
export const docComment = (module: Module, node: { start: number }) => {
  const comment = module.comments.findLast(
    ({ type, value, end }) =>
      type === "Block" &&
      value.startsWith("*") &&
      end <= node.start &&
      /^\s*$/.test(module.source.slice(end, node.start)),
  );
  const text = comment ? commentText(comment) : "";
  return text === "" ? null : text;
};

/** A node's source on one line, without the comments inside it. */
const sourceText = (module: Module, node: { start: number; end: number }) => {
  let text = "";
  let cursor = node.start;
  for (const comment of module.comments) {
    if (comment.start >= node.start && comment.end <= node.end) {
      text += module.source.slice(cursor, comment.start);
      cursor = comment.end;
    }
  }
  return `${text}${module.source.slice(cursor, node.end)}`.replaceAll(/\s+/g, " ").trim();
};

const propertyName = (key: AstPropertyKey) => {
  if (key.type === "Identifier") {
    return key.name;
  }
  return key.type === "Literal" && typeof key.value === "string" ? key.value : "";
};

const signatureMember = (module: Module, signature: TSSignature): Member | null => {
  if (signature.type !== "TSPropertySignature" && signature.type !== "TSMethodSignature") {
    return null;
  }
  const name = propertyName(signature.key);
  const annotation =
    signature.type === "TSPropertySignature" ? signature.typeAnnotation?.typeAnnotation : undefined;
  const type = annotation
    ? sourceText(module, annotation)
    : sourceText(module, { start: signature.key.end, end: signature.end }).replace(/^\??/, "");
  return {
    name,
    type: type === "" ? "unknown" : type,
    optional: signature.optional,
    description: docComment(module, signature) ?? "",
  };
};

type Members = Map<string, Member>;

const merge = (...all: Members[]): Members => new Map(all.flatMap((members) => [...members]));

const literalKeys = (type: TSType | undefined): string[] | null => {
  if (type?.type === "TSLiteralType" && type.literal.type === "Literal") {
    return [String(type.literal.value)];
  }
  if (type?.type === "TSUnionType") {
    const keys = type.types.map(literalKeys);
    return keys.every((entry) => entry !== null) ? keys.flat() : null;
  }
  return null;
};

const withOptional = (members: Members, optional: boolean): Members =>
  new Map([...members].map(([name, member]) => [name, { ...member, optional }]));

/** Members of the types Merit builds props from, ignoring everything declared outside the repository. */
const typeMembers = (lookup: Lookup, module: Module, type: TSType | undefined): Members => {
  switch (type?.type) {
    case "TSTypeLiteral":
      return new Map(
        type.members.flatMap((signature) => {
          const member = signatureMember(module, signature);
          return member ? [[member.name, member] as const] : [];
        }),
      );
    case "TSParenthesizedType":
      return typeMembers(lookup, module, type.typeAnnotation);
    case "TSIntersectionType":
      return merge(...type.types.map((entry) => typeMembers(lookup, module, entry)));
    case "TSUnionType": {
      const branches = type.types.map((entry) => typeMembers(lookup, module, entry));

      const everywhere = (name: string) => branches.every((branch) => branch.has(name));

      return new Map(
        [...merge(...branches)].map(([name, member]) => [
          name,
          { ...member, optional: member.optional || !everywhere(name) },
        ]),
      );
    }
    case "TSTypeReference":
      return referenceMembers(lookup, module, type);
    default:
      return new Map();
  }
};

const referenceMembers = (
  lookup: Lookup,
  module: Module,
  type: Extract<TSType, { type: "TSTypeReference" }>,
): Members => {
  if (type.typeName.type !== "Identifier") {
    return new Map();
  }
  const [first, second] = type.typeArguments?.params ?? [];
  switch (type.typeName.name) {
    case "Pick": {
      const base = typeMembers(lookup, module, first);
      return new Map(
        (literalKeys(second) ?? []).flatMap((key) => {
          const member = base.get(key);
          return member ? [[key, member] as const] : [];
        }),
      );
    }
    case "Omit": {
      const omitted = new Set(literalKeys(second) ?? []);
      return new Map(
        [...typeMembers(lookup, module, first)].filter(([name]) => !omitted.has(name)),
      );
    }
    case "Partial":
      return withOptional(typeMembers(lookup, module, first), true);
    case "Required":
      return withOptional(typeMembers(lookup, module, first), false);
    case "Readonly":
    case "PropsWithChildren":
      return typeMembers(lookup, module, first);
    case "ComponentProps":
    case "ComponentPropsWithoutRef":
    case "ComponentPropsWithRef": {
      const target =
        first?.type === "TSTypeQuery" && first.exprName.type === "Identifier"
          ? resolveLocal(lookup, module, first.exprName.name)
          : null;
      return target ? componentMembers(lookup, target) : new Map();
    }
    default: {
      const declaration = resolveLocal(lookup, module, type.typeName.name);
      return declaration ? declaredMembers(lookup, declaration) : new Map();
    }
  }
};

const declaredMembers = (lookup: Lookup, { module, node }: Declaration): Members => {
  if (node.type === "TSTypeAliasDeclaration") {
    return typeMembers(lookup, module, node.typeAnnotation);
  }
  if (node.type !== "TSInterfaceDeclaration") {
    return new Map();
  }
  const inherited = node.extends.map(({ expression }) => {
    const base =
      expression.type === "Identifier" ? resolveLocal(lookup, module, expression.name) : null;
    return base ? declaredMembers(lookup, base) : new Map();
  });
  return merge(...inherited, typeMembers(lookup, module, { ...bodyLiteral(node) }));
};

const bodyLiteral = (node: TSInterfaceDeclaration) =>
  ({
    type: "TSTypeLiteral",
    members: node.body.body,
    start: node.body.start,
    end: node.body.end,
  }) as Extract<TSType, { type: "TSTypeLiteral" }>;

type FunctionLike = Pick<FunctionNode, "params"> & { body: Node | null };

const functionLike = (expression: Expression | null | undefined): FunctionLike | null => {
  if (!expression) {
    return null;
  }
  if (expression.type === "ArrowFunctionExpression" || expression.type === "FunctionExpression") {
    return expression;
  }
  if (expression.type === "CallExpression") {
    return (
      expression.arguments
        .flatMap((argument) => (argument.type === "SpreadElement" ? [] : [functionLike(argument)]))
        .find((found) => found !== null) ?? null
    );
  }
  return null;
};

/** The component a wrapper spreads its props into, such as `(props) => <Base {...props} />`. */
const spreadTarget = (fn: FunctionLike) => {
  const [param] = fn.params;
  const body = fn.body;
  if (param?.type !== "Identifier" || body?.type !== "JSXElement") {
    return null;
  }
  const { name, attributes } = body.openingElement;
  const spreads = attributes.some(
    (attribute) =>
      attribute.type === "JSXSpreadAttribute" &&
      attribute.argument.type === "Identifier" &&
      attribute.argument.name === param.name,
  );
  return spreads && name.type === "JSXIdentifier" ? name.name : null;
};

/** The function a PascalCase export declares, which makes it a component. */
const componentFunction = ({ node, name }: Declaration) => {
  if (!/^[A-Z]/.test(name)) {
    return null;
  }
  if (node.type === "FunctionDeclaration") {
    return node;
  }
  return node.type === "VariableDeclarator" ? functionLike(node.init) : null;
};

const defaultValues = (module: Module, fn: FunctionLike) => {
  const [param] = fn.params;
  const defaults = new Map<string, string>();
  if (param?.type !== "ObjectPattern") {
    return defaults;
  }
  for (const property of param.properties) {
    if (property.type === "Property" && property.value.type === "AssignmentPattern") {
      defaults.set(propertyName(property.key), sourceText(module, property.value.right));
    }
  }
  return defaults;
};

/** The props a component declares, with the defaults its parameter destructuring gives them. */
export const componentMembers = (lookup: Lookup, declaration: Declaration): Members => {
  const fn = componentFunction(declaration);
  const [param] = fn?.params ?? [];
  const annotation =
    param && "typeAnnotation" in param ? param.typeAnnotation?.typeAnnotation : undefined;
  if (!fn || !annotation) {
    return new Map();
  }
  const target = spreadTarget(fn);
  const base = target ? resolveLocal(lookup, declaration.module, target) : null;
  const baseFn = base && componentFunction(base);
  const defaults = new Map([
    ...(base && baseFn ? defaultValues(base.module, baseFn) : []),
    ...defaultValues(declaration.module, fn),
  ]);
  return new Map(
    [...typeMembers(lookup, declaration.module, annotation)].map(([name, member]) => [
      name,
      { ...member, defaultValue: defaults.get(name) ?? member.defaultValue },
    ]),
  );
};

/** The keys of the object literal a `keyof typeof name` type names, such as an icon set's names. */
export const keyofNames = (lookup: Lookup, { module, node }: Declaration): string[] => {
  const annotation = node.type === "TSTypeAliasDeclaration" ? node.typeAnnotation : undefined;
  if (
    annotation?.type !== "TSTypeOperator" ||
    annotation.operator !== "keyof" ||
    annotation.typeAnnotation.type !== "TSTypeQuery" ||
    annotation.typeAnnotation.exprName.type !== "Identifier"
  ) {
    return [];
  }
  const source = resolveLocal(lookup, module, annotation.typeAnnotation.exprName.name);
  const init = source?.node.type === "VariableDeclarator" ? source.node.init : null;
  const object = init?.type === "TSAsExpression" ? init.expression : init;
  return object?.type === "ObjectExpression"
    ? object.properties.flatMap((property) =>
        property.type === "Property" ? [propertyName(property.key)] : [],
      )
    : [];
};
