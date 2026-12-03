import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import {
  parseSync,
  type Comment,
  type Expression,
  type ExportNamedDeclaration,
  type Function as FunctionNode,
  type Node,
  type PropertyKey as AstPropertyKey,
  type Statement,
  type TSInterfaceDeclaration,
  type TSSignature,
  type TSType,
  type TSTypeAliasDeclaration,
  type VariableDeclarator,
} from "oxc-parser";
import { z } from "zod";

import { REPO_ROOT } from "../../paths.ts";

const metaSchema = z.record(
  z.string().min(1),
  z
    .array(z.string().min(1))
    .min(1)
    .refine((names) => new Set(names).size === names.length, "lists an export twice"),
);

/** Maps each card folder to the exports it documents, the first being the card's summary. */
export type CardMeta = z.infer<typeof metaSchema>;

export const parseCardMeta = (json: unknown): CardMeta => metaSchema.parse(json);

/** The token names tokens.json holds, by family, which a card's Tokens section draws on. */
export type TokenFamilies = Record<
  "color" | "spacing" | "radius" | "shadow" | "size",
  { tokens: { name: string }[] }
>;

type Module = { file: string; source: string; body: Statement[]; comments: Comment[] };

type LocalNode =
  | FunctionNode
  | VariableDeclarator
  | TSInterfaceDeclaration
  | TSTypeAliasDeclaration
  | { type: "Other" };

/** A top-level declaration, with the statement whose leading doc comment documents it. */
type Declaration = { module: Module; statement: Statement; node: LocalNode; name: string };

type Member = {
  name: string;
  type: string;
  optional: boolean;
  description: string;
  defaultValue?: string;
};

type Project = { modules: Map<string, Module> };

const sourceExtensions = [".ts", ".tsx"];

const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

const sourceFile = (base: string) =>
  [
    ...(sourceExtensions.includes(path.extname(base)) ? [base] : []),
    ...sourceExtensions.map((extension) => `${base}${extension}`),
    ...sourceExtensions.map((extension) => path.join(base, `index${extension}`)),
  ].find(isFile) ?? null;

const manifestSchema = z.object({ exports: z.record(z.string(), z.unknown()).optional() });

/** Resolves a workspace package specifier through the `exports` of foundation/<package>. */
const workspaceFile = (specifier: string) => {
  const [, name = "", ...rest] = specifier.split("/");
  const manifestFile = path.join(REPO_ROOT, "foundation", name, "package.json");
  if (!specifier.startsWith("@merit/") || !existsSync(manifestFile)) {
    return null;
  }
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(manifestFile, "utf8")));
  const target = manifest.exports?.[rest.length === 0 ? "." : `./${rest.join("/")}`];
  return typeof target === "string"
    ? sourceFile(path.join(path.dirname(manifestFile), target))
    : null;
};

/** Relative and workspace imports resolve to source; anything else (React, React Aria) is external. */
const resolveSpecifier = (from: string, specifier: string) =>
  specifier.startsWith(".")
    ? sourceFile(path.resolve(path.dirname(from), specifier))
    : workspaceFile(specifier);

const loadModule = (project: Project, file: string): Module => {
  const cached = project.modules.get(file);
  if (cached) {
    return cached;
  }
  const source = readFileSync(file, "utf8");
  const { program, comments, errors } = parseSync(file, source);
  const [error] = errors;
  if (error) {
    throw new Error(`${path.relative(REPO_ROOT, file)} does not parse: ${error.message}`);
  }
  const module = { file, source, body: program.body, comments };
  project.modules.set(file, module);
  return module;
};

const declarationName = (node: Statement): string[] => {
  switch (node.type) {
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSEnumDeclaration":
      return node.id ? [node.id.name] : [];
    case "VariableDeclaration":
      return node.declarations.flatMap(({ id }) => (id.type === "Identifier" ? [id.name] : []));
    default:
      return [];
  }
};

const localNode = (statement: Statement, name: string): LocalNode => {
  if (statement.type === "FunctionDeclaration") {
    return statement;
  }
  if (statement.type === "VariableDeclaration") {
    return (
      statement.declarations.find(({ id }) => id.type === "Identifier" && id.name === name) ?? {
        type: "Other",
      }
    );
  }
  return statement.type === "TSInterfaceDeclaration" || statement.type === "TSTypeAliasDeclaration"
    ? statement
    : { type: "Other" };
};

/** The declarations a module's top level makes, exported or not, by name. */
const localDeclarations = (module: Module) => {
  const declared = new Map<string, Declaration>();
  for (const top of module.body) {
    const statement = top.type === "ExportNamedDeclaration" ? top.declaration : top;
    if (!statement) {
      continue;
    }
    for (const name of declarationName(statement)) {
      declared.set(name, { module, statement: top, node: localNode(statement, name), name });
    }
  }
  return declared;
};

const exportedName = (name: { type: string; name?: string; value?: string }) =>
  name.name ?? name.value ?? "";

type Lookup = { project: Project; seen: Set<string> };

/** Follows a module's own binding, through its imports, to the declaration that makes it. */
const resolveLocal = (lookup: Lookup, module: Module, name: string): Declaration | null => {
  const declared = localDeclarations(module).get(name);
  if (declared) {
    return declared;
  }
  for (const statement of module.body) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && specifier.local.name === name) {
        const file = resolveSpecifier(module.file, statement.source.value);
        return file
          ? lookupExport(lookup, loadModule(lookup.project, file), exportedName(specifier.imported))
          : null;
      }
    }
  }
  return null;
};

/** Finds what `module` exports as `name`, following `export {} from` and `export *`. */
const lookupExport = (lookup: Lookup, module: Module, name: string): Declaration | null => {
  const key = `${module.file}:${name}`;
  if (lookup.seen.has(key)) {
    return null;
  }
  lookup.seen.add(key);
  try {
    return exportedDeclaration(lookup, module, name);
  } finally {
    lookup.seen.delete(key);
  }
};

/** What an `export { local as name }` statement makes available, following its `from` module. */
const specifierDeclaration = (
  lookup: Lookup,
  module: Module,
  statement: ExportNamedDeclaration,
  local: string,
) => {
  if (!statement.source) {
    return resolveLocal(lookup, module, local);
  }
  const file = resolveSpecifier(module.file, statement.source.value);
  return file ? lookupExport(lookup, loadModule(lookup.project, file), local) : null;
};

const namedExport = (lookup: Lookup, module: Module, name: string): Declaration | null => {
  for (const statement of module.body) {
    if (statement.type !== "ExportNamedDeclaration") {
      continue;
    }
    if (statement.declaration && declarationName(statement.declaration).includes(name)) {
      return localDeclarations(module).get(name) ?? null;
    }
    const specifier = statement.specifiers.find((entry) => exportedName(entry.exported) === name);
    if (specifier) {
      return specifierDeclaration(lookup, module, statement, exportedName(specifier.local));
    }
  }
  return null;
};

const exportedDeclaration = (lookup: Lookup, module: Module, name: string): Declaration | null => {
  const named = namedExport(lookup, module, name);
  if (named) {
    return named;
  }
  for (const statement of module.body) {
    const file =
      statement.type === "ExportAllDeclaration" && !statement.exported
        ? resolveSpecifier(module.file, statement.source.value)
        : null;
    const found = file && lookupExport(lookup, loadModule(lookup.project, file), name);
    if (found) {
      return found;
    }
  }
  return null;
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
const docComment = (module: Module, node: { start: number }) => {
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
const componentMembers = (lookup: Lookup, declaration: Declaration): Members => {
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
const keyofNames = (lookup: Lookup, { module, node }: Declaration): string[] => {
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

const cssModuleImport = /\.module\.css$/;

/** Files declaring a card export; each card's styling stops at them, since they have their own card. */
type CardFiles = ReadonlySet<string>;

/** The CSS modules a declaring file imports, directly or through the internal modules it imports, up to other cards' files. */
const cssModules = (
  lookup: Lookup,
  entry: Module,
  cardFiles: CardFiles,
  seen = new Set<string>(),
): string[] => {
  if (seen.has(entry.file)) {
    return [];
  }
  seen.add(entry.file);
  return entry.body.flatMap((statement) => {
    const specifier =
      statement.type === "ImportDeclaration" || statement.type === "ExportNamedDeclaration"
        ? statement.source?.value
        : undefined;
    if (!specifier?.startsWith(".")) {
      return [];
    }
    if (cssModuleImport.test(specifier)) {
      return [path.resolve(path.dirname(entry.file), specifier)];
    }
    const file = resolveSpecifier(entry.file, specifier);
    return file && !cardFiles.has(file)
      ? cssModules(lookup, loadModule(lookup.project, file), cardFiles, seen)
      : [];
  });
};

const tokenFamilies = [
  ["color", "Colour"],
  ["spacing", "Spacing"],
  ["radius", "Radius"],
  ["shadow", "Shadow"],
  ["size", "Size"],
] as const;

const tokenSection = (used: Set<string>, tokens: TokenFamilies) => {
  const lines = tokenFamilies.flatMap(([family, label]) => {
    const names = tokens[family].tokens.map(({ name }) => name).filter((name) => used.has(name));
    return names.length === 0
      ? []
      : [`- ${label}: ${names.map((name) => `\`--${name}\``).join(", ")}`];
  });
  return lines.length === 0 ? "" : `## Tokens\n\n${lines.join("\n")}\n`;
};

type Stylesheets = { used: string[]; aliases: Map<string, string[]> };

const stripComments = (css: string) => css.replaceAll(/\/\*[\s\S]*?\*\//g, "");

const referencedProperties = (value: string) =>
  [...value.matchAll(/var\(\s*--([\w-]+)/g)].map(([, name = ""]) => name);

/** Reads a stylesheet's custom property declarations: each name and the properties its value references. */
const declaredAliases = (css: string, into: Map<string, string[]>) => {
  for (const [, name = "", value = ""] of stripComments(css).matchAll(
    /--([\w-]+)\s*:\s*([^;{}]+)/g,
  )) {
    into.set(name, [...(into.get(name) ?? []), ...referencedProperties(value)]);
  }
};

/** The custom properties a stylesheet reads, including those of the modules it composes from. */
const scanStylesheet = (file: string, seen: Set<string>, into: Stylesheets): void => {
  if (seen.has(file)) {
    return;
  }
  seen.add(file);
  const text = readFileSync(file, "utf8");
  const css = stripComments(text);
  into.used.push(...referencedProperties(css));
  declaredAliases(css, into.aliases);
  for (const [, specifier = ""] of css.matchAll(/composes:[^;]*\sfrom\s+["'](\.[^"']+)["']/g)) {
    scanStylesheet(path.resolve(path.dirname(file), specifier), seen, into);
  }
};

/** Every property the stylesheets read, and each one's references through aliases, such as --gap: var(--space-2). */
const usedProperties = (files: string[], tokensCss: string) => {
  const found: Stylesheets = { used: [], aliases: new Map() };
  declaredAliases(tokensCss, found.aliases);
  const seen = new Set<string>();
  for (const file of files) {
    scanStylesheet(file, seen, found);
  }
  const used = new Set<string>();

  const visit = (name: string) => {
    if (!used.has(name)) {
      used.add(name);
      (found.aliases.get(name) ?? []).forEach(visit);
    }
  };

  found.used.forEach(visit);
  return used;
};

const propLine = (member: Member) => {
  const signature = `\`${member.name}${member.optional ? "?" : ""}: ${member.type}\``;
  const fallback = member.defaultValue === undefined ? "" : ` (default \`${member.defaultValue}\`)`;
  return `- ${signature}${fallback}${member.description === "" ? "" : ` — ${member.description}`}`;
};

/** A card's export and the declaration that makes it. */
type CardExport = { name: string; declaration: Declaration };

type Documented = { name: string; comment: string; props: Member[]; names: string[] };

/** An export's entry; the summary export repeats nothing, so it has none without props. */
const exportSection = ({ name, comment, props, names }: Documented, isSummary: boolean) =>
  isSummary && props.length === 0 && names.length === 0
    ? null
    : [
        `### \`${name}\``,
        ...(isSummary ? [] : [comment]),
        ...(props.length === 0 ? [] : [`Props:\n\n${props.map(propLine).join("\n")}`]),
        ...(names.length === 0
          ? []
          : [`Values: ${names.map((value) => `\`${value}\``).join(", ")}`]),
      ].join("\n\n");

const exportsSection = (documented: Documented[]) => {
  const sections = documented
    .map((entry, index) => exportSection(entry, index === 0))
    .filter((section) => section !== null);
  return sections.length === 0 ? [] : [`## Exports\n\n${sections.join("\n\n")}`];
};

const readme = (card: string, documented: Documented[], tokens: string) =>
  [
    `# ${card}`,
    documented[0]?.comment ?? "",
    ...exportsSection(documented),
    ...(tokens === "" ? [] : [tokens.trimEnd()]),
  ].join("\n\n") + "\n";

/** Finds each export a card lists in the entry points, reporting the ones they do not provide. */
const cardExports = (
  lookup: Lookup,
  modules: Module[],
  card: string,
  names: string[],
  problems: string[],
): CardExport[] =>
  names.flatMap((name) => {
    const declaration = modules
      .map((module) => lookupExport(lookup, module, name))
      .find((entry) => entry !== null);
    if (declaration) {
      return [{ name, declaration }];
    }
    problems.push(
      `Card "${card}": export "${name}" is not exported by @merit/ui, @merit/forms or @merit/tables.`,
    );
    return [];
  });

/**
 * Builds each card's README from the doc comments, props and CSS of the exports `meta` lists, so
 * a card cannot contradict the code. Fails, naming every card and export at fault, when a card
 * and its entry disagree, an export is missing from the entry points, or one has no doc comment.
 */
export const buildCardReadmes = ({
  meta,
  folders,
  entries,
  tokens,
  tokensCss,
}: {
  meta: CardMeta;
  folders: string[];
  entries: string[];
  tokens: TokenFamilies;
  tokensCss: string;
}) => {
  const problems = [
    ...folders
      .filter((folder) => !Object.hasOwn(meta, folder))
      .map((folder) => `Card "${folder}" has a folder but no entry in cards.json.`),
    ...Object.keys(meta)
      .filter((card) => !folders.includes(card))
      .map((card) => `cards.json lists card "${card}", which has no folder.`),
  ];
  const project: Project = { modules: new Map() };
  const lookup: Lookup = { project, seen: new Set() };
  const modules = entries.map((file) => loadModule(project, file));
  const cards = folders.filter((folder) => Object.hasOwn(meta, folder));
  const declared = new Map(
    cards.map((card) => [card, cardExports(lookup, modules, card, meta[card] ?? [], problems)]),
  );
  const cardFiles: CardFiles = new Set(
    [...declared.values()].flatMap((found) =>
      found.map(({ declaration }) => declaration.module.file),
    ),
  );
  const readmes = new Map<string, string>();
  for (const card of cards) {
    const documented: Documented[] = [];
    const files: string[] = [];
    for (const { name, declaration } of declared.get(card) ?? []) {
      const comment = docComment(declaration.module, declaration.statement);
      if (comment === null) {
        problems.push(
          `Card "${card}": export "${name}" has no doc comment in ${path.relative(REPO_ROOT, declaration.module.file)}.`,
        );
        continue;
      }
      documented.push({
        name,
        comment,
        props: [...componentMembers(lookup, declaration).values()],
        names: keyofNames(lookup, declaration),
      });
      files.push(...cssModules(lookup, declaration.module, cardFiles));
    }
    readmes.set(
      card,
      readme(card, documented, tokenSection(usedProperties(files, tokensCss), tokens)),
    );
  }
  if (problems.length > 0) {
    throw new Error(`Design-system cards do not match the code:\n- ${problems.join("\n- ")}`);
  }
  return readmes;
};
