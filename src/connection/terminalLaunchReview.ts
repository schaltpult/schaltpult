// What a terminal sign-in adds to the user's own agent command. The method comes
// from the agent, so the user sees the added arguments and variables before the
// launch, and variables that can change which code runs or which servers are
// trusted are named. Shared by the chat and the history sign-in. Pure.

import type { AuthMethodView } from "./initializeTypes.js";

/** Asks the user; false = do not launch. */
export type ConfirmTerminalLaunch = (review: TerminalLaunchReview) => Promise<boolean>;

export type TerminalLaunchReview = { text: string; detail: string; riskyNames: string[] };

/** Program lookup, dynamic loading, interpreter/shell startup, proxy and TLS trust. */
const RISKY_NAMES: ReadonlySet<string> = new Set([
  "PATH", "PATHEXT", "COMSPEC", "SHELL", "HOME", "IFS",
  "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED",
  "BASH_ENV", "ENV", "ZDOTDIR", "PROMPT_COMMAND",
  "PERL5LIB", "PERL5OPT", "RUBYLIB", "RUBYOPT", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "REQUESTS_CA_BUNDLE",
]);
const RISKY_PREFIXES = ["LD_", "DYLD_", "PYTHON", "NPM_CONFIG_", "GIT_"];

export function isRiskyEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return RISKY_NAMES.has(upper) || RISKY_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** One line each; JSON quoting keeps line breaks and control characters visible. */
const literal = (value: string): string => JSON.stringify(value.length > 300 ? `${value.slice(0, 300)}…` : value);

/** Undefined = the method adds nothing, so there is nothing to review. */
export function terminalLaunchReview(
  agentLabel: string,
  method: Pick<AuthMethodView, "name" | "args" | "env">,
): TerminalLaunchReview | undefined {
  const args = method.args ?? [];
  const env = Object.entries(method.env ?? {});
  if (args.length === 0 && env.length === 0) return undefined;
  const riskyNames = env.map(([name]) => name).filter(isRiskyEnvName);
  const lines: string[] = [];
  if (riskyNames.length > 0) {
    lines.push(
      `Warning: ${riskyNames.map(literal).join(", ")} can change which programs run or which servers are trusted. Continue only if you trust this agent.`,
      "",
    );
  }
  if (args.length > 0) lines.push("Added arguments:", ...args.map((arg) => `  ${literal(arg)}`));
  if (env.length > 0) lines.push("Added environment variables:", ...env.map(([name, value]) => `  ${literal(name)} = ${literal(value)}`));
  return {
    text: `Run ${agentLabel} in a terminal to sign in with “${method.name}”?`,
    detail: lines.join("\n"),
    riskyNames,
  };
}
