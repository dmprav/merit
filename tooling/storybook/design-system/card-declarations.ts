import { existsSync, statSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  type Statement,
  type Comment,
  type Function as FunctionNode,
  type VariableDeclarator,
  type TSInterfaceDeclaration,
  type TSTypeAliasDeclaration,
  parseSync,
  type ExportNamedDeclaration,
} from "oxc-parser";
import { z } from "zod";

import { REPO_ROOT } from "../../paths.ts";

export type Module = { file: string; source: string; body: Statement[]; comments: Comment[] };

type LocalNode =
  | FunctionNode
  | VariableDeclarator
  | TSInterfaceDeclaration
  | TSTypeAliasDeclaration
  | { type: "Other" };

/** A top-level declaration, with the statement whose leading doc comment documents it. */
export type Declaration = { module: Module; statement: Statement; node: LocalNode; name: string };

export type Project = { modules: Map<string, Module> };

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
export const resolveSpecifier = (from: string, specifier: string) =>
  specifier.startsWith(".")
    ? sourceFile(path.resolve(path.dirname(from), specifier))
    : workspaceFile(specifier);

export const loadModule = (project: Project, file: string): Module => {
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

export type Lookup = { project: Project; seen: Set<string> };

/** Follows a module's own binding, through its imports, to the declaration that makes it. */
export const resolveLocal = (lookup: Lookup, module: Module, name: string): Declaration | null => {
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
export const lookupExport = (lookup: Lookup, module: Module, name: string): Declaration | null => {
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
