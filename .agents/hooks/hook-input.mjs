import { readFileSync } from "node:fs";

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => typeof value === "object" && value !== null;

/** @returns {{ eventCwd?: string; toolInput: Record<string, unknown> }} */
export const readHookInput = () => {
  try {
    /** @type {unknown} */
    const payload = JSON.parse(readFileSync(0, "utf8").trim());
    if (!isObject(payload)) {
      return { toolInput: {} };
    }
    const { cwd, tool_input } = payload;
    return {
      eventCwd: typeof cwd === "string" && cwd.length > 0 ? cwd : undefined,
      toolInput: isObject(tool_input) ? tool_input : {},
    };
  } catch {
    return { toolInput: {} };
  }
};
