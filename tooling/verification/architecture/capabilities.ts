import { globSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";

import { ResolverFactory } from "unrs-resolver";
import { parseSync, Visitor } from "vite-plus";
import { z } from "zod";

import { REPO_ROOT } from "../../paths.ts";

const sourceExtensions = ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"];
const packageName = z.object({ name: z.string() });
const nonProduction = [
  "**/node_modules",
  "capabilities/{*,*/*}/{dist,dist-ssr,coverage}",
  "capabilities/{*,*/*}/vite.config.ts",
  "**/{tests,testing,__tests__,__mocks__,__fixtures__}",
  "**/testing.ts",
  "**/*.{test,spec,stories,fixtures,story-fixtures}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}",
];

const sourceImports = (file: string, scope: "all" | "runtime") => {
  const source = readFileSync(file, "utf8");
  const { program, errors } = parseSync(file, source);
  if (errors.length) {
    throw new Error(`Cannot inspect ${file}: ${errors[0]?.message}`);
  }
  const imports = new Set<string>();

  const record = (specifier: unknown) => {
    if (typeof specifier === "string") {
      imports.add(specifier);
    }
  };

  new Visitor({
    ImportDeclaration: ({ source, importKind, specifiers }) => {
      const hasRuntimeBinding = specifiers.some(
        (specifier) => specifier.type !== "ImportSpecifier" || specifier.importKind !== "type",
      );
      if (scope === "all" || (importKind !== "type" && (!specifiers.length || hasRuntimeBinding))) {
        record(source.value);
      }
    },
    ExportAllDeclaration: ({ source, exportKind }) => {
      if (scope === "all" || exportKind !== "type") {
        record(source.value);
      }
    },
    ExportNamedDeclaration: ({ source, exportKind, specifiers }) => {
      const hasRuntimeBinding = specifiers.some((specifier) => specifier.exportKind !== "type");
      if (scope === "all" || (exportKind !== "type" && (!specifiers.length || hasRuntimeBinding))) {
        record(source?.value);
      }
    },
    TSImportType: ({ source }) => {
      if (scope === "all") {
        record(source.value);
      }
    },
    TSImportEqualsDeclaration: ({ importKind, moduleReference }) => {
      if (
        (scope === "all" || importKind !== "type") &&
        moduleReference.type === "TSExternalModuleReference"
      ) {
        record(moduleReference.expression.value);
      }
    },
    ImportExpression: ({ source }) => {
      if (source.type === "Literal") {
        record(source.value);
      }
      if (source.type === "TemplateLiteral" && !source.expressions.length) {
        record(source.quasis[0]?.value.cooked);
      }
    },
    CallExpression: ({ callee, arguments: [argument] }) => {
      if (
        callee.type === "Identifier" &&
        callee.name === "require" &&
        argument?.type === "Literal"
      ) {
        record(argument.value);
      }
    },
  }).visit(program);
  return imports;
};

const cycleDiagnostics = (graph: Map<string, Map<string, string>>) => {
  const diagnostics: string[] = [];
  const visited = new Set<string>();

  const visit = (name: string, path: string[], files: string[]) => {
    const start = path.indexOf(name);
    if (start >= 0) {
      const cycle = [...path.slice(start), name];
      diagnostics.push(
        `Capability cycle: ${cycle.join(" -> ")}\n  ${files.slice(start).join("\n  ")}`,
      );
      return;
    }
    if (visited.has(name)) {
      return;
    }
    visited.add(name);
    for (const [dependency, importer] of graph.get(name) ?? []) {
      visit(dependency, [...path, name], [...files, importer]);
    }
  };

  for (const name of graph.keys()) {
    visit(name, [], []);
  }
  return diagnostics;
};

export const checkCapabilityDependencies = (root: string) => {
  const owners = new Map<string, string>();
  const graph = new Map<string, Map<string, string>>();
  for (const path of globSync("capabilities/{*,*/*}/package.json", { cwd: root })) {
    const { name } = packageName.parse(JSON.parse(readFileSync(join(root, path), "utf8")));
    const [, owner = ""] = path.split(sep);
    owners.set(name, owner);
  }

  const diagnostics: string[] = [];
  const files = globSync(`capabilities/**/*.{${sourceExtensions.join(",")}}`, {
    cwd: root,
    exclude: nonProduction,
  }).sort();
  for (const file of files) {
    const [, owner = ""] = file.split(sep);
    const edges = graph.get(owner) ?? new Map<string, string>();
    graph.set(owner, edges);
    // Cross-package imports must use public @merit exports (enforced by JS Boundaries).
    const dependencies = new Set(
      [...sourceImports(join(root, file), "all")]
        .filter((specifier) => specifier.startsWith("@merit/"))
        .map((specifier) => specifier.split("/", 2).join("/")),
    );
    for (const dependency of dependencies) {
      const target = owners.get(dependency);
      if (!target || target === owner) {
        continue;
      }
      if (dependency === "@merit/grantmaking") {
        diagnostics.push(`${file}: ${owner} cannot import the combined @merit/grantmaking views.`);
      }
      if (!edges.has(target)) {
        edges.set(target, file);
      }
    }
  }
  return [...diagnostics, ...cycleDiagnostics(graph)];
};

const runtimeResolver = new ResolverFactory({
  conditionNames: ["browser", "import", "module", "default"],
  extensions: sourceExtensions.map((extension) => `.${extension}`),
  extensionAlias: {
    ".js": [".ts", ".tsx", ".js", ".jsx"],
    ".mjs": [".mts", ".mjs"],
    ".cjs": [".cts", ".cjs"],
  },
});

const runtimeSource = (file: string) =>
  sourceExtensions.includes(extname(file).slice(1)) && !/\.d\.[cm]?ts$/.test(file);

export const checkPublicExampleImports = (root: string) => {
  const workspace = realpathSync(root);
  const visited = new Set<string>();

  const visit = (file: string, chain: string[]): string[] | undefined => {
    if (visited.has(file) || !runtimeSource(file)) {
      return undefined;
    }
    visited.add(file);
    const path = [...chain, relative(workspace, file)];
    for (const request of sourceImports(file, "runtime")) {
      const specifier = request.replace(/[?#].*$/, "");
      const query = request.slice(specifier.length).replace(/#.*$/, "");
      // Vite bundles worker entry points even when the import returns a URL.
      if (
        /[?&](?:raw|url)(?:&|$)/.test(query) &&
        !/[?&](?:worker|sharedworker)(?:&|$)/.test(query)
      ) {
        continue;
      }
      if (
        specifier === "@merit/drafts" ||
        specifier === "dexie" ||
        specifier.startsWith("dexie/")
      ) {
        return [...path, request];
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("@merit/")) {
        continue;
      }
      const target = runtimeResolver.sync(dirname(file), specifier).path;
      const forbidden = target && visit(target, path);
      if (forbidden) {
        return forbidden;
      }
    }
    return undefined;
  };

  const entries = globSync(
    `{capabilities/*/web/src/examples,interfaces/site/src/features/docs}/**/*.{${sourceExtensions.join(",")}}`,
    { cwd: workspace, exclude: nonProduction },
  ).sort();
  for (const entry of entries) {
    const chain = visit(join(workspace, entry), []);
    if (chain) {
      return [
        `Public examples must keep drafts in memory. Use @merit/drafts/editor.\n  ${chain.join(" -> ")}`,
      ];
    }
  }
  return [];
};

if (import.meta.main) {
  const diagnostics = [
    ...checkCapabilityDependencies(REPO_ROOT),
    ...checkPublicExampleImports(REPO_ROOT),
  ];
  if (diagnostics.length) {
    console.error(diagnostics.join("\n"));
    process.exitCode = 1;
  }
}
