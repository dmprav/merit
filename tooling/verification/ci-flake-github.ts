import { execFile } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

import { z } from "zod";

export const actions = "repos/{owner}/{repo}/actions";

const exec = promisify(execFile);
const commandError = z.object({
  stderr: z.string().optional(),
  killed: z.boolean().optional(),
  code: z.union([z.string(), z.number()]).optional(),
});
const transientNetworkError =
  /(?:timeout|timed out|connection reset|unexpected EOF|temporary failure)/i;

class HistoryRequestError extends Error {
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(message: string, status: number | undefined, retryable: boolean) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

const requestFailure = (label: string, error: unknown) => {
  const result = commandError.safeParse(error);
  const stderr = result.data?.stderr ?? "";
  const http = /\(HTTP (\d{3})\)/.exec(stderr)?.[1];
  const status = http ? Number(http) : undefined;
  const retryable =
    status === 408 ||
    status === 429 ||
    (status !== undefined && status >= 500) ||
    result.data?.killed === true ||
    transientNetworkError.test(stderr);
  // gh can include a signed log download URL in stderr.
  const reason = status
    ? `HTTP ${status}`
    : retryable
      ? "transient network failure"
      : result.data?.code === "ENOENT"
        ? "gh was not found"
        : "GitHub CLI request failed";
  return new HistoryRequestError(`${label}: ${reason}`, status, retryable);
};

const withRetries = async (label: string, read: () => Promise<string>): Promise<string> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      const failure = requestFailure(label, error);
      if (!failure.retryable || attempt === 3) {
        throw failure;
      }
      await setTimeout(250 * attempt);
    }
  }
};

const callGh = async (args: string[]) =>
  (await exec("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }))
    .stdout;

export const readGitHubHistory = (label: string, ...args: string[]) =>
  withRetries(label, () => callGh(args));

export const readHistoryLog = async (
  id: number,
  read = (jobId: number) => callGh(["api", `${actions}/jobs/${jobId}/logs`]),
) => {
  try {
    return await withRetries(`Verify job ${id} log`, () => read(id));
  } catch (error) {
    if (
      !(error instanceof HistoryRequestError) ||
      (!error.retryable && error.status !== 404 && error.status !== 410)
    ) {
      throw error;
    }
    console.warn(`${error.message}. Using its job conclusion only.`);
    return undefined;
  }
};
