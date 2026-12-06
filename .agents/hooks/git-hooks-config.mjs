import { isOption } from "./git-invocation.mjs";

const READ_OPTIONS = [
  "--get",
  "--get-all",
  "--get-color",
  "--get-colorbool",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
];
const WRITE_OPTIONS = ["--add", "--replace-all", "--unset", "--unset-all"];
const VALUE_OPTIONS = ["--blob", "--comment", "--default", "--file", "--type", "--url", "--value"];

/** @param {string | undefined} key */
export const isHooksPathKey = (key) => key?.toLowerCase() === "core.hookspath";

/** @param {string[]} args */
const configArguments = (args) => {
  const positionals = [];
  let read = false;
  let write = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
    } else if (arg === "-l" || READ_OPTIONS.some((option) => isOption(arg, option, 3))) {
      read = true;
    } else if (WRITE_OPTIONS.some((option) => isOption(arg, option, 3))) {
      write = true;
    } else if (
      arg === "-f" ||
      (!arg.includes("=") && VALUE_OPTIONS.some((option) => isOption(arg, option, 3)))
    ) {
      i += 1;
    }
  }
  return { positionals, read, write };
};

/** @param {string[]} args */
export const writesHooksPath = (args) => {
  const { positionals, read, write } = configArguments(args);
  const [first, second] = positionals;
  if (first === "set" || first === "unset") {
    return isHooksPathKey(second);
  }
  // Legacy `git config <key>` reads the value. A second operand sets it.
  return isHooksPathKey(first) && !read && (write || positionals.length > 1);
};
