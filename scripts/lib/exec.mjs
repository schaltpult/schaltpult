// Platform command resolution for scripts: argv-based spawning without a shell
// wherever the tool has a JS entry point. On Windows npm/npx and the
// node_modules/.bin shims are .cmd files, which Node refuses to spawn without a
// shell; running their JS entry points through process.execPath avoids that.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const WINDOWS_NODE_TOOLS = new Set(["npm", "npx", "mocha", "playwright"]);

function repoJsEntry(name, { root, exists }) {
  if (name === "mocha") return join(root, "node_modules", "mocha", "bin", "mocha.js");
  if (name === "playwright") return join(root, "node_modules", "playwright", "cli.js");
  return null;
}

function npmCliEntry(name, { env, execPath, exists }) {
  const candidates = [];
  if (name === "npm" && typeof env.npm_execpath === "string") candidates.push(env.npm_execpath);
  if (typeof env.npm_execpath === "string") candidates.push(join(dirname(env.npm_execpath), `${name}-cli.js`));
  candidates.push(join(dirname(execPath), "node_modules", "npm", "bin", `${name}-cli.js`));
  return candidates.find((candidate) => exists(candidate)) ?? null;
}

/** Quote one argument for the cmd.exe fallback (`shell: true`). */
export function windowsQuote(value) {
  const text = String(value);
  if (text !== "" && !/[\s"&|<>^()%!]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * Resolve a bare tool name and arguments to a shell-free invocation where
 * possible; never returns a bare `.cmd` without `shell: true`.
 */
export function toolInvocation(name, args = [], options = {}) {
  const {
    platform = process.platform,
    execPath = process.execPath,
    env = process.env,
    root = process.cwd(),
    exists = existsSync,
  } = options;
  if (platform !== "win32" || !WINDOWS_NODE_TOOLS.has(name)) return { command: name, args: [...args] };
  const jsEntry = repoJsEntry(name, { root, exists }) ?? npmCliEntry(name, { env, execPath, exists });
  if (jsEntry !== null) return { command: execPath, args: [jsEntry, ...args] };
  return { command: `${name}.cmd`, args: args.map(windowsQuote), shell: true };
}

/** Run an argv-based tool, turning a missing executable into a clear error. */
export function execTool(name, args, options = {}) {
  const { root, ...rest } = options;
  const invocation = toolInvocation(name, args, root === undefined ? {} : { root });
  const runOptions = invocation.shell === undefined ? rest : { ...rest, shell: invocation.shell };
  try {
    return execFileSync(invocation.command, invocation.args, runOptions);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw new Error(`${name} was not found on PATH`);
    }
    throw error;
  }
}

/** POSIX single-quote a value for a shell command string. */
export function posixQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}
