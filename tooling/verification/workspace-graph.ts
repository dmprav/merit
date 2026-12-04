import { readFileSync, globSync, existsSync } from "node:fs";
import { join } from "node:path";

export type WorkspacePackage = {
  name: string;
  dir: string;
  deps: string[];
};

const WORKSPACE_PACKAGE_PATTERNS = [
  "app/package.json",
  "capabilities/access/package.json",
  "interfaces/*/package.json",
  "foundation/*/package.json",
  "capabilities/*/ai/package.json",
  "capabilities/*/business/package.json",
  "capabilities/*/web/package.json",
  "tooling/checkly/package.json",
  "tooling/evals/package.json",
  "tooling/storybook/package.json",
  "tooling/testing/package.json",
];

type PackageManifest = {
  name?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
};

const readPackageManifest = (repoRoot: string, relPath: string) => {
  const parsed: unknown = JSON.parse(readFileSync(join(repoRoot, relPath), "utf8"));
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid package.json at ${relPath}`);
  }
  const manifest = parsed as PackageManifest;
  if (
    typeof manifest.name !== "string" ||
    !/^@merit\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.name)
  ) {
    throw new Error(`Invalid Merit package name in ${relPath}`);
  }
  return {
    dir: relPath.slice(0, -"/package.json".length),
    name: manifest.name,
    depsMap: { ...manifest.dependencies, ...manifest.devDependencies },
  };
};

export const loadWorkspacePackages = (repoRoot: string): WorkspacePackage[] => {
  const manifestPaths = WORKSPACE_PACKAGE_PATTERNS.flatMap((pattern) =>
    globSync(pattern, { cwd: repoRoot }),
  )
    .map((p) => p.replace(/\\/g, "/"))
    .filter((p) => existsSync(join(repoRoot, p)))
    .sort((a, b) => a.localeCompare(b));

  const manifests = manifestPaths.map((relPath) => readPackageManifest(repoRoot, relPath));
  const workspaceNames = new Set(manifests.map((m) => m.name));

  return manifests.map(({ name, dir, depsMap }) => ({
    name,
    dir,
    deps: Object.keys(depsMap).filter((dep) => workspaceNames.has(dep)),
  }));
};

const reverseDependencies = (workspacePackages: readonly WorkspacePackage[]) => {
  const dependents = new Map<string, Set<string>>(
    workspacePackages.map((p) => [p.name, new Set()]),
  );
  for (const pkg of workspacePackages) {
    for (const dep of pkg.deps) {
      dependents.get(dep)?.add(pkg.name);
    }
  }
  return dependents;
};

/** Adds every package that depends, directly or transitively, on one of `names`. */
const withTransitiveDependents = (
  names: readonly string[],
  dependents: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> => {
  const affected = new Set(names);
  const queue = [...affected];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const dependent of dependents.get(current) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return affected;
};

/** Finds the packages owning `files` (the deepest package directory wins) and their dependents. */
export const findAffectedPackages = (files: string[], workspacePackages: WorkspacePackage[]) => {
  const byLongestDir = workspacePackages.toSorted((a, b) => b.dir.length - a.dir.length);
  const owners = files.flatMap((file) => {
    const owner = byLongestDir.find((p) => file === p.dir || file.startsWith(`${p.dir}/`));
    return owner ? [owner.name] : [];
  });
  return withTransitiveDependents(owners, reverseDependencies(workspacePackages));
};
