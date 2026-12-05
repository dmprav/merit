import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";

export type TestFinding = {
  test: string;
  browser?: string;
  kind: "failed" | "flaky";
};

const summaryFinding = /^- \*\*(FAILED|FLAKY)\*\* (.+)$/;
const findingLocation = /^(.*?) \(`([^`]+)`\)(?:: .*)?$/;
const listResult =
  /^([✘✓])\s+\d+ \[([^\]]+)\] › (.+?):\d+:\d+ › (.+?)( \(retry #\d+\))? \([\d.]+(?:ms|s|m)\)$/;

const playwrightSignature = (file: string, title: string) =>
  `${basename(file)} › ${title.replace(/(?: @[^\s]+)+$/, "")}`;

const readSummaryFinding = (line: string): TestFinding | undefined => {
  const match = summaryFinding.exec(line);
  if (!match?.[2]) {
    return undefined;
  }
  const [, badge, text] = match;
  const located = findingLocation.exec(text);
  const title = located?.[1] ?? text.split(": ", 1)[0] ?? text;
  const location = located?.[2];
  const kind = badge === "FLAKY" ? "flaky" : "failed";
  const project = /^(.*) \[([^\]]+)\]$/.exec(title);
  if (project?.[1] && project[2] && location && /:\d+$/.test(location)) {
    const file = location.replace(/:\d+$/, "");
    const prefix = `${file} › `;
    const name = project[1].startsWith(prefix) ? project[1].slice(prefix.length) : project[1];
    return { kind, browser: project[2], test: playwrightSignature(file, name) };
  }
  return { kind, test: location ? `${location} › ${title}` : title };
};

const findingKey = ({ test, browser }: TestFinding) => JSON.stringify([test, browser]);

const readSummary = (lines: readonly string[]): TestFinding[] => {
  const findings: TestFinding[] = [];
  let inSummary = false;
  for (const line of lines) {
    if (line === "#### Failed and flaky tests") {
      inSummary = true;
      continue;
    }
    const summary = inSummary && readSummaryFinding(line);
    if (summary) {
      findings.push(summary);
    } else if (line) {
      inSummary = false;
    }
  }
  return findings;
};

const readPlaywrightList = (lines: readonly string[]): TestFinding[] => {
  const failures = new Map<string, TestFinding>();
  const passedOnRetry = new Set<string>();
  for (const line of lines) {
    const result = listResult.exec(line);
    if (!result?.[2] || !result[3] || !result[4]) {
      continue;
    }
    const [, mark, browser, file, title, retry] = result;
    const finding = { kind: "failed" as const, browser, test: playwrightSignature(file, title) };
    const key = findingKey(finding);
    if (mark === "✓" && retry) {
      passedOnRetry.add(key);
    } else if (mark === "✘") {
      failures.set(key, finding);
    }
  }

  return [...failures].map(([key, finding]) =>
    passedOnRetry.has(key) ? { ...finding, kind: "flaky" } : finding,
  );
};

/** Reads the Markdown emitted to stdout by ci:summary and legacy Playwright list results. */
export const readTestFindings = (log: string): TestFinding[] => {
  const lines = stripVTControlCharacters(log)
    .split(/\r?\n/)
    .map((raw) => raw.replace(/^\d{4}-\d\d-\d\dT\S+Z\s*/, "").trim());
  const findings = [...readPlaywrightList(lines), ...readSummary(lines)];
  return [...new Map(findings.map((finding) => [findingKey(finding), finding])).values()];
};
