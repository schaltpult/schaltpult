// Command line and environment. A login link is a credential: it is refused as
// an argument, because every user of the machine can read process arguments.

import { resolve } from "node:path";
import { parseBindHost, parseBindPort } from "../util/bindAddress.js";
import { isLoopbackHost } from "../util/loopback.js";

export const LOGIN_URL_VARIABLE = "SCHALTPULT_LOGIN_URL";

export const USAGE = `Usage: schaltpult-tui [options]
       schaltpult-tui --set-auth [--auth-file <path>] [--public-origin <url>]...
                       [--allowed-host <host:port>]... [--force]
       schaltpult-tui --add-public-origin <url> | --remove-public-origin <url>
                       [--auth-file <path>]

Terminal client for Schaltpult. Without --server it uses the server that
already runs on this computer, or starts its own and stops it when you quit,
unless you choose in the menu to keep it running.

Options:
  --server <url>     Connect to a running server, e.g. http://127.0.0.1:8080 or
                     https://chat.example.com behind a reverse proxy.
                     You are asked for a login link or a username and password.
  --project <dir>    Open this project directory instead of asking
  --choose           Begin with the list of projects, not where you were

Options for the server this client starts:
  --host <addr>      Address to bind (default: 127.0.0.1). Another address, or
                     0.0.0.0 for all, opens the server to the network over
                     plain HTTP.
  --port <n>         Port to bind (default: a free one)
  --config <path>    Agent definitions file
  --auth-file <path> Password credential file for sign-in in a browser
                     (create it with --set-auth)

Credential setup (--set-auth):
  --set-auth         Prompt for a username and password, write the credential
                     file, exit. It takes effect when a server starts.
                     Default file: $SCHALTPULT_AUTH_FILE, else
                     ~/.config/schaltpult/auth.json
  --public-origin <url>
                     Address of an HTTPS reverse proxy in front of the server,
                     e.g. https://chat.example.com; repeatable
  --allowed-host <host:port>
                     Host and port under which browsers reach the server
                     directly over HTTP when --host opens it to the network;
                     repeatable. The port must be that of --port
  --force            Overwrite an existing credential file without asking

Change the public addresses in an existing credential file and exit, with the
password kept. Both are repeatable and take effect when a server starts:
  --add-public-origin <url>
  --remove-public-origin <url>

  -h, --help         Show this help and exit

Only with bin/schaltpult-tui of the package:
  --node, --bun      Runtime to use (default: Node, or Bun without Node)

Environment:
  ${LOGIN_URL_VARIABLE}   Login link printed by the server. Do not pass it
                         as an argument: other users can read those.
  NO_COLOR               Turn colours off
`;

export type LoginLink = { origin: string; token: string };
/** `own` starts a server; `remote` connects to one that runs already. */
export type Target =
  | { kind: "own"; serverArgs: readonly string[]; exposedHost?: string }
  | { kind: "remote"; origin: string; token?: string };
export type Options = { kind: "help" } | { kind: "setAuth"; serverArgs: readonly string[] } | { kind: "run"; target: Target; project?: string; choose?: boolean };

/** A sentence for the user; printed without a stack. */
export class UsageError extends Error {}

function webUrl(text: string): URL | undefined {
  let url: URL;
  try { url = new URL(text); } catch { return undefined; }
  return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
}

/** The link a server prints: its address with the one-time token behind `#`. */
export function parseLoginLink(text: string): LoginLink | undefined {
  const url = webUrl(text.trim());
  const token = url?.hash.slice(1) ?? "";
  return url !== undefined && /^[A-Za-z0-9_-]{43}$/.test(token) ? { origin: url.origin, token } : undefined;
}

function serverOrigin(text: string): string {
  // Never repeat the argument: it may hold a token or a password.
  if (text.includes("#")) throw new UsageError(`--server takes the address only. Put a login link in ${LOGIN_URL_VARIABLE} or paste it when asked.`);
  const url = webUrl(text);
  if (url === undefined) throw new UsageError("--server needs an http:// or https:// address.");
  if (url.username !== "" || url.password !== "") throw new UsageError("--server must not contain a username or password. You are asked for them.");
  return url.origin;
}

const VALUE_OPTIONS: readonly string[] = ["--server", "--project", "--config", "--host", "--port", "--auth-file"];

/** Options with a value that go only with `--set-auth`. */
const SETUP_VALUE_OPTIONS: readonly string[] = ["--public-origin", "--allowed-host"];

/** Options that change the saved addresses; they only go with `--auth-file`. */
const ORIGIN_OPTIONS: readonly string[] = ["--add-public-origin", "--remove-public-origin"];

function parseOriginEdit(args: readonly string[], cwd: string): Options {
  const serverArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i]!;
    if (name === "--help" || name === "-h") return { kind: "help" };
    // Never repeat an unknown argument: it may be a login link.
    if (name !== "--auth-file" && !ORIGIN_OPTIONS.includes(name)) throw new UsageError("--add-public-origin and --remove-public-origin only go with --auth-file.");
    const value = args[++i];
    if (value === undefined || value === "") throw new UsageError(`${name} needs a value.`);
    serverArgs.push(name, name === "--auth-file" ? resolve(cwd, value) : value);
  }
  return { kind: "setAuth", serverArgs };
}

/** Options that only mean something when the client runs. */
const isStartOption = (name: string): boolean => name === "--choose" || (name !== "--auth-file" && VALUE_OPTIONS.includes(name));

/** `--set-auth` is the server's own setup; only its options go with it. */
function parseSetAuth(args: readonly string[], cwd: string): Options {
  const serverArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i]!;
    if (name === "--help" || name === "-h") return { kind: "help" };
    if (name === "--set-auth" || name === "--force") { serverArgs.push(name); continue; }
    if (isStartOption(name)) {
      const names = [...new Set(args.filter(isStartOption))].join(", ");
      throw new UsageError(`--set-auth only writes the password file and exits, so it does not take ${names}. Run it without ${names} first, then start again without --set-auth, --public-origin, --allowed-host and --force.`);
    }
    // Never repeat an unknown argument: it may be a password.
    if (name !== "--auth-file" && !SETUP_VALUE_OPTIONS.includes(name)) throw new UsageError("--set-auth only goes with --auth-file, --public-origin, --allowed-host and --force. You are asked for the username and password.");
    const value = args[++i];
    if (value === undefined || value === "") throw new UsageError(`${name} needs a value.`);
    serverArgs.push(name, name === "--auth-file" ? resolve(cwd, value) : value);
  }
  return { kind: "setAuth", serverArgs };
}

export function parseOptions(args: readonly string[], env: NodeJS.ProcessEnv, cwd: string): Options {
  if (args.some(arg => ORIGIN_OPTIONS.includes(arg))) return parseOriginEdit(args, cwd);
  if (args.includes("--set-auth")) return parseSetAuth(args, cwd);
  let server: string | undefined;
  let project: string | undefined;
  let choose = false;
  let exposedHost: string | undefined;
  const serverArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i]!;
    if (name === "--help" || name === "-h") return { kind: "help" };
    if (name === "--choose") { choose = true; continue; }
    if (SETUP_VALUE_OPTIONS.includes(name) || name === "--force") throw new UsageError(`${name} only goes with --set-auth.`);
    if (!VALUE_OPTIONS.includes(name)) {
      throw new UsageError(name.includes("#") ? `Do not pass a login link as an argument. Put it in ${LOGIN_URL_VARIABLE}.` : `Unknown option: ${name}`);
    }
    const value = args[++i];
    if (value === undefined || value === "") throw new UsageError(`${name} needs a value.`);
    if (name === "--server") server = serverOrigin(value);
    else if (name === "--project") project = value;
    else if (name === "--host") {
      const host = parseBindHost(value);
      if (host === undefined) throw new UsageError("--host needs an address of this computer, such as 0.0.0.0 or 192.168.1.5.");
      exposedHost = isLoopbackHost(host) ? undefined : host;
      serverArgs.push(name, host);
    } else if (name === "--port") {
      if (parseBindPort(value) === undefined) throw new UsageError("--port needs a number from 0 to 65535.");
      serverArgs.push(name, value);
    } else serverArgs.push(name, resolve(cwd, value));
  }
  const linkText = env[LOGIN_URL_VARIABLE];
  const link = linkText === undefined || linkText === "" ? undefined : parseLoginLink(linkText);
  if (linkText !== undefined && linkText !== "" && link === undefined) throw new UsageError(`${LOGIN_URL_VARIABLE} is not a Schaltpult login link.`);
  if (server !== undefined && link !== undefined && server !== link.origin) throw new UsageError(`${LOGIN_URL_VARIABLE} belongs to another address than --server.`);
  const origin = server ?? link?.origin;
  if (origin !== undefined && serverArgs.length > 0) throw new UsageError(`${serverArgs[0]} only applies to a server this client starts; remove it or --server.`);
  return {
    kind: "run",
    target: origin === undefined
      ? { kind: "own", serverArgs, ...(exposedHost === undefined ? {} : { exposedHost }) }
      : { kind: "remote", origin, ...(link === undefined ? {} : { token: link.token }) },
    // A remote server resolves the path itself; only a local one shares our cwd.
    ...(choose ? { choose } : {}),
    ...(project === undefined ? {} : { project: origin === undefined ? resolve(cwd, project) : project }),
  };
}
