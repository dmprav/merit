import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, expect, it } from "vite-plus/test";

import { parseReport } from "./report";
import { scriptedModels } from "./scripted-protocol";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));

const run = (...args: string[]) => {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.MERIT_ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_API_KEY;
  delete env.CODEX_API_KEY;
  return spawnSync(
    join(repository, "node_modules/.bin/vp"),
    ["run", "eval", "assistant", ...args],
    { cwd: repository, encoding: "utf8", env, timeout: 20_000 },
  );
};

it("recovers saved evidence through the scripted Anthropic adapter and resumes with it", ({
  onTestFinished,
}) => {
  const original = run(
    "--scripted-provider",
    "anthropic",
    "--case",
    "saved-observation",
    "--trials",
    "2",
  );
  const path = /^Report: (.+)$/m.exec(original.stdout ?? "")?.[1];
  assert(path, original.stderr || String(original.error));
  onTestFinished(() => rmSync(dirname(path), { recursive: true, force: true }));
  expect(original.status, original.stderr).toBe(0);

  const read = () => parseReport(JSON.parse(readFileSync(path, "utf8")), path);

  const full = read();
  const [first, second] = full.results;
  expect(full.subject).toEqual({ mode: "scripted", provider: "anthropic" });
  expect(full.complete).toBe(true);
  expect(first?.grade).toBe("passed");
  expect(second?.grade).toBe("passed");
  for (const result of full.results) {
    expect(result.attempts.length).toBeGreaterThan(1);
    expect(
      result.attempts.every(
        ({ returnedModel }) => returnedModel === scriptedModels.anthropic.model,
      ),
    ).toBe(true);
  }

  writeFileSync(path, JSON.stringify({ ...full, complete: false, results: [first] }));
  const resumed = run("--resume", relative(repository, path));
  expect(resumed.status, resumed.stderr || String(resumed.error)).toBe(0);
  expect(resumed.stdout).not.toContain("saved-observation/1:");
  expect(resumed.stdout).toContain("saved-observation/2: passed");
  const finished = read();
  expect(finished.complete).toBe(true);
  expect(finished.subject).toEqual(full.subject);
  expect(finished.subjectHash).toBe(full.subjectHash);
  expect(finished.results).toHaveLength(2);
  expect(finished.results[0]).toEqual(first);
  expect(finished.results[1]?.attempts.length).toBeGreaterThan(1);
  expect(
    finished.results[1]?.attempts.every(
      ({ returnedModel }) => returnedModel === scriptedModels.anthropic.model,
    ),
  ).toBe(true);
}, 45_000);
