import { isBuiltin } from "node:module";
import { dirname, resolve as resolvePath } from "node:path";

import { ResolverFactory } from "unrs-resolver";

const options = {
  conditionNames: ["types", "import", "node", "default"],
  extensions: [".ts", ".tsx", ".d.ts", ".js", ".mjs", ".json"],
  extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] },
};
const typescript = new ResolverFactory({ ...options, tsconfig: "auto" });
const packages = new ResolverFactory(options);

export const interfaceVersion = 2;

/**
 * @param {string} source
 * @param {string} file
 */
export const resolve = (source, file) => {
  if (isBuiltin(source)) {
    return { found: true, path: null };
  }

  const specifier = source.replace(/\?.*$/, "");
  const directory = dirname(file);
  let resolved = typescript.resolveFileSync(file, specifier);
  // The production launcher has a declaration for the entry Vite emits during the build.
  if (
    !resolved.path &&
    source === "../dist/server/server.js" &&
    file === resolvePath("app/scripts/serve.ts")
  ) {
    resolved = typescript.resolveFileSync(file, "./server-build.d.ts");
  }

  // Aliases may resolve imports, but cannot replace a workspace package's public exports.
  if (
    specifier.startsWith("@merit/") &&
    packages.sync(directory, specifier).path !== resolved.path
  ) {
    return { found: false };
  }

  return resolved.path ? { found: true, path: resolved.path } : { found: false };
};
