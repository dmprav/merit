import assert from "node:assert/strict";
import { globSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { generateDrizzleJson } from "drizzle-kit/api";

import config from "../drizzle.config";

const objectEntries = (value: unknown): [string, unknown][] => {
  assert(value && typeof value === "object" && !Array.isArray(value), "Expected a Drizzle object");
  return Object.entries(value);
};

const schemaMetadata = (json: string) =>
  Object.fromEntries(
    objectEntries(JSON.parse(json)).filter(([key]) => !["id", "prevId", "_meta"].includes(key)),
  );

export const checkSchema = async () => {
  const root = resolve(import.meta.dirname, "..");
  assert(config.schema && config.out, "Configure Drizzle schema files and migration output");
  const metadataDir = resolve(root, config.out, "meta");
  const snapshot = readdirSync(metadataDir)
    .filter((name) => name.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  assert(snapshot, "No committed Drizzle snapshot found");

  const files = globSync(config.schema, { cwd: root });
  const modules = await Promise.all(
    files.map(async (file) => {
      const exports: unknown = await import(pathToFileURL(resolve(root, file)).href);
      return objectEntries(exports).map(([name, value]): [string, unknown] => [
        `${file}:${name}`,
        value,
      ]);
    }),
  );
  const generated: unknown = generateDrizzleJson(
    Object.fromEntries(modules.flat()),
    undefined,
    undefined,
    config.casing,
  );
  // Use the persisted JSON form so undefined serializer fields do not affect the comparison.
  assert.deepStrictEqual(
    schemaMetadata(JSON.stringify(generated)),
    schemaMetadata(readFileSync(resolve(metadataDir, snapshot), "utf8")),
    `Drizzle schemas differ from ${snapshot}. Generate and review the migration metadata.`,
  );
};

if (import.meta.main) {
  await checkSchema();
}
