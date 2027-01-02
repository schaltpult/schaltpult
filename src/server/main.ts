import { startStandalone, type ConfigSource } from "./server.js";
import { defaultAuthPath } from "./authFile.js";
import { networkExposureWarning, resolveStartupCredential, startupAuthNotices } from "./startupAuth.js";
import { runSetWebappAuth } from "./setWebappAuth.js";
import { resolveStateDir } from "../util/stateDir.js";
import { StateDirInUseError } from "./stateDirLock.js";
import { resolveStandaloneClientVersion, type BrowserElicitationSupport } from "./standalonePorts.js";
import { networkOrigins } from "./networkOrigins.js";
import { isWildcardHost, parseBindHost, parseBindPort } from "../util/bindAddress.js";
import { KEEP_MESSAGE, KEPT_MESSAGE } from "../util/localServer.js";
import {
  BIND_RETRY_MS,
  CHILD_ENV_FLAG,
  FAILED_MESSAGE,
  LISTENING_MESSAGE,
  RESTART_MESSAGE,
  createRestartHook,
  createWrapper,
  forkServerChild,
  receiveHandoff,
  type Handoff,
  type Wrapper,
} from "./restartProcess.js";
import { RESET_STOPPED_EXIT_CODE } from "./resetAll.js";
import type { Log } from "../util/log.js";
import { oneLine } from "../util/log.js";
import { redactTrafficFrameText } from "../util/logging.js";
import { secretRedactor } from "../util/secretRedactor.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { errorMessage } from "../util/errorMessage.js";
import { editPublicOrigins } from "./publicOriginEdit.js";

/** Process-level lines stay raw and unfiltered (no levels, timestamps). */
const rawProcessLog: Log = {
  error: (line) => console.error(line),
  warn: (line) => console.error(line),
  info: (line) => console.error(line),
  debug: (line) => console.error(line),
};

const USAGE = `Usage: node dist/server/main.js [options]
       node dist/server/main.js --set-auth [--auth-file <path>] [--public-origin <url>]...
                                         [--allowed-host <host:port>]... [--force]
       node dist/server/main.js --add-public-origin <url> | --remove-public-origin <url>
                                         [--auth-file <path>]

Starts the Schaltpult web app server. On startup it prints a login URL carrying
a one-time token on stdout (one line per address for a wildcard bind).

Server options:
  --port <n>              Port to bind, 0-65535 (default: 0, a free port is picked)
  --host <addr>           Address to bind (default: 127.0.0.1). A non-loopback
                          address exposes the server to the network and prints
                          a warning on stderr.
  --config <path>         Agent definitions file
                          (default: $SCHALTPULT_CONFIG, else ~/.config/schaltpult/agents.json)
  --auth-file <path>      Password credential file
                          (default: $SCHALTPULT_AUTH_FILE, else ~/.config/schaltpult/auth.json;
                          an explicit path must exist, the default is optional)
  --elicit <modes>        Testing only: advertise elicitation support, a comma
                          list of "form" and/or "url"

Credential setup (--set-auth):
  --set-auth              Prompt for a username and password, write the auth file, exit
  --public-origin <url>   Address of an HTTPS reverse proxy in front of the server,
                          e.g. https://chat.example.com; repeatable. With it, a
                          non-loopback bind accepts only these addresses,
                          --allowed-host and loopback
  --allowed-host <h:p>    Host and port under which browsers reach a non-loopback
                          bind directly over HTTP; repeatable. The port must be
                          that of --port. Not for a reverse proxy
  --force                 Overwrite an existing auth file

Change the public addresses in an existing auth file and exit, with the password
kept. Both are repeatable and take effect on the next server start:
  --add-public-origin <url>
  --remove-public-origin <url>

  -h, --help              Show this help and exit

Only with bin/schaltpult-web of the package:
  --node, --bun           Runtime to use (default: Node, or Bun without Node)

Environment:
  SCHALTPULT_CONFIG       Agent definitions file (overridden by --config)
  SCHALTPULT_AUTH_FILE    Password credential file (overridden by --auth-file)
  SCHALTPULT_STATE_DIR    Absolute application state root
                          (default: $XDG_STATE_HOME/schaltpult, else ~/.local/state/schaltpult)
`;

/** Redacts the process environment and every configured agent's launch values. */
function processRedactor(runtime?: Awaited<ReturnType<typeof startStandalone>>): (text: string) => string {
  // A flat list: two agents may give the same variable different values.
  const secrets = Object.values(process.env).filter((value): value is string => value !== undefined);
  const add = (definition: AgentDefinition): void => {
    secrets.push(...(definition.args ?? []), ...Object.values(definition.env ?? {}));
  };
  if (runtime !== undefined) {
    for (const definition of Object.values(runtime.server.agentDefinitions.agentDefinitionFile.current())) add(definition);
    for (const record of runtime.server.agentDefinitions.configuration.current()) {
      for (const definition of Object.values(record.agentDefinitions)) add(definition);
    }
  }
  return secretRedactor({ args: secrets });
}

async function main(args = process.argv.slice(2), env = process.env) {
  let runtimeRef: Awaited<ReturnType<typeof startStandalone>> | undefined;
  process.on("unhandledRejection", (reason: unknown) => {
    const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    console.error(`unhandledRejection: ${redactTrafficFrameText(oneLine(processRedactor(runtimeRef)(text)))}`);
  });
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(USAGE);
    return;
  }
  let port = 0;
  let portExplicit = false;
  let host: string | undefined;
  let authFilePath: string | undefined;
  let setAuth = false;
  const allowedHosts: string[] = [];
  const publicOrigins: string[] = [];
  const addOrigins: string[] = [];
  const removeOrigins: string[] = [];
  let force = false;
  let config: ConfigSource = env.SCHALTPULT_CONFIG ? { kind: "path", path: env.SCHALTPULT_CONFIG } : { kind: "default" };
  // Evidence seam: pass an explicit support matrix through the same
  // construction path as the shipped literal. Used only by the browser
  // evidence entry so it can run before the literal flip.
  let support: BrowserElicitationSupport | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port" && args[i + 1] !== undefined) { const value = parseBindPort(args[++i]); if (value === undefined) throw new Error("Invalid port"); port = value; portExplicit = true; }
    else if (args[i] === "--host" && args[i + 1] !== undefined) { host = parseBindHost(args[++i]); if (host === undefined) throw new Error("Invalid host"); }
    else if (args[i] === "--config" && args[i + 1]) config = { kind: "path", path: args[++i] };
    else if (args[i] === "--auth-file") { const value = args[++i]; if (value === undefined || value.length === 0) throw new Error("Invalid auth file path"); authFilePath = value; }
    else if (args[i] === "--set-auth") setAuth = true;
    else if (args[i] === "--allowed-host") { const value = args[++i]; if (value === undefined || value.length === 0) throw new Error("Invalid allowed host"); allowedHosts.push(value); }
    else if (args[i] === "--public-origin") { const value = args[++i]; if (value === undefined || value.length === 0) throw new Error("Invalid public origin"); publicOrigins.push(value); }
    else if (args[i] === "--add-public-origin" || args[i] === "--remove-public-origin") {
      const target = args[i] === "--add-public-origin" ? addOrigins : removeOrigins;
      const value = args[++i];
      if (value === undefined || value.length === 0) throw new Error("Invalid public origin");
      target.push(value);
    }
    else if (args[i] === "--force") force = true;
    else if (args[i] === "--elicit" && args[i + 1] !== undefined) {
      const modes = new Set(args[++i].split(","));
      for (const mode of modes) if (mode !== "form" && mode !== "url") throw new Error(`Invalid elicitation mode: ${mode}`);
      support = { form: modes.has("form"), url: modes.has("url") };
    }
    else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
  }
  const envAuthPath = env.SCHALTPULT_AUTH_FILE !== undefined && env.SCHALTPULT_AUTH_FILE.length > 0 ? env.SCHALTPULT_AUTH_FILE : undefined;
  const explicitAuthPath = authFilePath ?? envAuthPath;
  const authPath = explicitAuthPath ?? defaultAuthPath();
  if (addOrigins.length > 0 || removeOrigins.length > 0) {
    try {
      // Any other option would be ignored, so it is refused.
      const others = args.filter(arg => arg.startsWith("--") && !["--add-public-origin", "--remove-public-origin", "--auth-file"].includes(arg));
      if (others.length > 0) throw new Error(`--add-public-origin and --remove-public-origin only go with --auth-file, not ${others.join(", ")}`);
      await editPublicOrigins({ path: authPath, add: addOrigins, remove: removeOrigins });
    } catch (error) {
      console.error(errorMessage(error));
      process.exitCode = 1;
    }
    return;
  }
  if (setAuth) {
    await runSetWebappAuth({
      path: authPath,
      ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
      ...(publicOrigins.length > 0 ? { publicOrigins } : {}),
      ...(force ? { force: true } : {}),
    });
    return;
  }
  if (allowedHosts.length > 0 || publicOrigins.length > 0 || force) throw new Error("--public-origin, --allowed-host and --force are only valid with --set-auth");
  // Reset-all restart (10.6.1): a child forked by the wrapper waits for the bound
  // host/port and the auth state over IPC before it starts.
  const isRestartChild = env[CHILD_ENV_FLAG] === "1" && process.send !== undefined;
  const handoff: Handoff | undefined = isRestartChild ? await receiveHandoff(process) : undefined;
  // A restarted child uses the credential carried in the handoff and never
  // re-reads auth.json; a full start reads the explicit path or the default.
  const credential = await resolveStartupCredential({
    explicitAuthPath,
    handoff,
    ...((handoff?.host ?? host) === undefined ? {} : { host: (handoff?.host ?? host) as string }),
    port,
    portExplicit,
  });
  let wrapper: Wrapper | undefined;
  // Set by the first stop signal; a reset restart that sees it must not fork.
  let stopping = false;
  const resetHooks = {
    restart: createRestartHook({
      server: () => runtimeRef === undefined ? undefined : {
        address: () => runtimeRef!.server.address(),
        authHandoff: () => runtimeRef!.server.authHandoff(),
        dispose: () => runtimeRef!.dispose(),
      },
      stopping: () => stopping,
      host: handoff?.host ?? host,
      isRestartChild,
      sendRestartToWrapper: (auth) => new Promise<void>((resolve) => { process.send?.({ type: RESTART_MESSAGE, auth }, () => resolve()); }),
      exit: (code) => process.exit(code),
      startWrapper: async (next) => {
        wrapper = createWrapper({ forkChild: forkServerChild, log: rawProcessLog, exit: (code) => process.exit(code) });
        await wrapper.start(next);
      },
    }),
    stop: (reason: string): void => {
      console.error(`reset complete, restart failed: ${reason}; start the server again`);
      process.exit(RESET_STOPPED_EXIT_CODE);
    },
  };
  let runtime: Awaited<ReturnType<typeof startStandalone>>;
  try {
    runtime = await startStandalone({
    port: handoff?.port ?? port,
    ...((handoff?.host ?? host) === undefined ? {} : { host: (handoff?.host ?? host) as string }),
    ...(handoff === undefined ? {} : { authHandoff: handoff.auth, listenRetryMs: BIND_RETRY_MS }),
    ...(credential === undefined ? {} : { credential }),
    resetHooks,
    announceLocal: true,
    config,
    clientVersion: await resolveStandaloneClientVersion(),
    stateDir: resolveStateDir(env),
    ...(support === undefined ? {} : { support }),
    });
  } catch (error) {
    if (isRestartChild) {
      process.send?.({ type: FAILED_MESSAGE, reason: errorMessage(error) });
    }
    throw error;
  }
  runtimeRef = runtime;
  // SIGINT/SIGTERM/SIGHUP retire every acquired owner, report the
  // explicit confirmed/unconfirmed result and stop the listener. A signal
  // arriving while shutdown runs joins the same attempt.
  const stop = async (signal?: NodeJS.Signals): Promise<void> => {
    // After the first reset this process is only a wrapper: the child owns the server.
    if (wrapper?.active() === true) { wrapper.forward(signal ?? "SIGTERM"); return; }
    if (stopping) return;
    stopping = true;
    const result = await runtime.server.shutdown();
    console.error(`shutdown: ${JSON.stringify(result)}`);
    try {
      await runtime.dispose();
    } catch (error) {
      console.error(`shutdown: listener close failed: ${String(error)}`);
      process.exitCode = 1;
      return;
    }
    process.exitCode = result.confirmed ? 0 : 1;
  };
  // `on` (not `once`): the `stopping` guard joins a second signal into the
  // same attempt. A removed listener would fall back to Node's default
  // action and kill the process before the truthful result is reported.
  process.on("SIGINT", () => { void stop("SIGINT"); });
  process.on("SIGTERM", () => { void stop("SIGTERM"); });
  // A closed terminal or SSH session: agents run in their own process groups
  // and would outlive the default action. The shutdown report may then hit a
  // dead terminal, which must not crash the retirement.
  process.on("SIGHUP", () => {
    process.stdout.on("error", () => {});
    process.stderr.on("error", () => {});
    void stop("SIGHUP");
  });
  // Harness lease only: the server was spawned with an IPC channel, so a
  // SIGKILLed test worker still retires every agent. The extension never
  // provides an IPC channel, so its behaviour is unchanged. The channel is
  // referenced while a listener is installed; unreference it so a completed
  // shutdown can still let the process exit.
  if (process.send !== undefined) {
    let kept = false;
    process.on("disconnect", () => { if (!kept) void stop(); });
    // The terminal client that started this server quits and leaves it running.
    process.on("message", (message: unknown) => {
      if (message !== KEEP_MESSAGE || stopping) return;
      kept = true;
      process.stdout.on("error", () => {});
      process.send?.(KEPT_MESSAGE);
    });
    process.channel?.unref();
  }
  console.log(runtime.url);
  const effectiveHost = handoff?.host ?? host ?? "127.0.0.1";
  const exposureWarning = networkExposureWarning(effectiveHost);
  if (exposureWarning !== undefined) console.error(exposureWarning);
  for (const notice of startupAuthNotices(credential, effectiveHost)) console.error(notice);
  if (isRestartChild) {
    console.error("restarted after reset");
    process.send?.({ type: LISTENING_MESSAGE });
  }
  // A wildcard bind is reachable via every interface address; list the
  // non-internal IPv4 ones (the printed loopback URL stays valid in-VM). With
  // names in auth.json the server answers to those only.
  if (isWildcardHost(effectiveHost) || credential?.publicOrigins !== undefined) {
    const url = new URL(runtime.url);
    for (const origin of networkOrigins(effectiveHost, Number(url.port || 80), credential)) console.log(`${origin}/${url.hash}`);
  }
  return runtime;
}
if (require.main === module) void main().catch(error => { console.error(error instanceof StateDirInUseError ? error.message : error); process.exitCode = 1; });
