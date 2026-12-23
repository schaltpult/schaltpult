// Target-owned discovery authentication.
// Native Quick Pick over the advertised methods (never a synthetic chat
// card/chatId), agent-type auth + listing retry on the SAME connection, and
// terminal-type relaunch whose exit-0 intentionally retires the captured
// branch and restarts the current target once. vscode-free — every VS Code
// seam (picker, terminal, shell env) is injected. Env values are never
// logged; argv stays literal element-wise.

import type { DiscoveryTarget } from "../discovery/discoveryIdentity.js";
import { sameDiscoveryTarget } from "../discovery/discoveryIdentity.js";
import { terminalLaunchReview, type ConfirmTerminalLaunch } from "../connection/terminalLaunchReview.js";
import { messageText } from "../messages/catalog.js";
import type { Log } from "../util/log.js";

/** Advertised-method view (mirrors connection.AuthMethodView shape). */
type DiscoveryAuthMethod = {
  id: string;
  name: string;
  type: "agent" | "terminal";
  description?: string;
  /** Terminal-type only: literal args appended to the configured invocation. */
  args?: string[];
  /** Terminal-type only: env overriding same-named base variables. Never logged. */
  env?: Record<string, string>;
};

export type DiscoveryAuthFlowState = "waiting-pick" | "agent-running" | "terminal-waiting";

/** Terminal seam (VS Code window.createTerminal shape, subset). */
type DiscoveryAuthTerminal = {
  /** Set once the terminal's process exits; undefined if it was terminated. */
  exitStatus: { code: number } | undefined;
  dispose(): void;
};

/** One interactive auth relaunch — literal argv, never shell-joined. */
export type DiscoveryTerminalLaunch = {
  name: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

/** What the picker renders for one method (labels/type descriptions as text). */
export type DiscoveryAuthPickItem = {
  label: string;
  description: string;
  detail: string;
  methodId: string;
  /** Mirrors DiscoveryAuthMethod.type — resolution never keys off the
   * rendered description text. */
  type: "agent" | "terminal";
};

/** The target-authority + action ports the controller requires from the host. */
export type DiscoveryAuthHost = {
  /** Display label for the picker title ({agent} in the UI-SPEC copy). */
  agentLabel(agentName: string): string;
  /** The target's live initialize record's advertised methods. */
  advertisedMethods(target: DiscoveryTarget): DiscoveryAuthMethod[];
  /** Is the target still the CURRENT listing slot's target? */
  ownsTarget(target: DiscoveryTarget): boolean;
  /** Terminal relaunch agent definition of the target's agent. */
  agentDefinitionFor(agentName: string): {
    displayName?: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
  } | undefined;
  /** Agent-type: authenticate on the SAME connection, then retry the listing
   * there — no re-spawn, no new initialize. */
  authenticateAndRetry(target: DiscoveryTarget, methodId: string): Promise<void>;
  /** Terminal exit 0: retire the captured branch, restart the CURRENT target once. */
  restartTarget(target: DiscoveryTarget): void;
};

export type DiscoveryAuthDeps = {
  log: Log;
  showQuickPick(
    items: DiscoveryAuthPickItem[],
    options: { title: string },
  ): Promise<DiscoveryAuthPickItem | undefined>;
  createTerminal(launch: DiscoveryTerminalLaunch): DiscoveryAuthTerminal;
  onDidCloseTerminal(callback: (terminal: DiscoveryAuthTerminal) => void): void;
  captureShellEnv(): NodeJS.ProcessEnv;
  /** Asks before a terminal method that adds arguments or variables runs. */
  confirmLaunch?: ConfirmTerminalLaunch;
  /** User-visible feedback for one setup failure; the host picks the surface. */
  notify?(text: string): void;
  /** Flow-card/tree updates: fired on create/state change/retire (undefined). */
  onFlowChange?(
    target: DiscoveryTarget,
    flow: { state: DiscoveryAuthFlowState; methodIds: string[] } | undefined,
  ): void;
};

type ActiveFlow = {
  target: DiscoveryTarget;
  state: DiscoveryAuthFlowState;
  methods: DiscoveryAuthMethod[];
  terminal?: DiscoveryAuthTerminal;
};

const keyOf = (target: DiscoveryTarget): string =>
  `${target.agentName}\0${target.cwd}`;

export function createDiscoveryAuthController(deps: DiscoveryAuthDeps, host: DiscoveryAuthHost): {
  /** Tree auth-leaf click: begin (or join) the target's flow. */
  begin(target: DiscoveryTarget): void;
  /** Escape/Cancel: cancels ONLY this target's flow; the listing keeps its state. */
  cancel(target: DiscoveryTarget): void;
  /** Synchronous revocation (folder/agent definition transition); late completions inert. */
  retire(target: DiscoveryTarget): void;
  describe(target: DiscoveryTarget): { state: DiscoveryAuthFlowState; methodIds: string[] } | undefined;
} {
  const flows = new Map<string, ActiveFlow>();
  const owns = (flow: ActiveFlow) => flows.get(keyOf(flow.target)) === flow;
  /** Authority is the CURRENT listing slot, checked after every await. */
  const stillAuthorized = (flow: ActiveFlow): boolean =>
    owns(flow) && host.ownsTarget(flow.target);

  function retireFlow(flow: ActiveFlow): void {
    if (!owns(flow)) return;
    flows.delete(keyOf(flow.target));
    const terminal = flow.terminal;
    flow.terminal = undefined;
    terminal?.dispose();
    deps.onFlowChange?.(flow.target, undefined);
  }

  function methodIds(flow: ActiveFlow): string[] {
    return flow.methods.map((m) => m.id);
  }

  function runAgentMethod(flow: ActiveFlow, method: DiscoveryAuthMethod): void {
    if (!stillAuthorized(flow)) {
      retireFlow(flow);
      return;
    }
    flow.state = "agent-running";
    deps.onFlowChange?.(flow.target, { state: flow.state, methodIds: methodIds(flow) });
    if (!stillAuthorized(flow)) {
      retireFlow(flow);
      return;
    }
    void host
      .authenticateAndRetry(flow.target, method.id)
      .then(() => {
        if (!owns(flow)) return; // retired mid-flight — the retry itself is guarded
        // Success needs nothing else — authenticateAndRetry already
        // re-listed on the SAME connection.
        retireFlow(flow);
      })
      .catch((error: unknown) => {
        if (!owns(flow)) return;
        // Failure retains the actionable listing auth state — the
        // leaf stays clickable for another attempt.
        deps.log.error(`discoveryAuth: agent authenticate failed: ${String(error)}`);
        retireFlow(flow);
      });
  }

  function runTerminalMethod(flow: ActiveFlow, method: DiscoveryAuthMethod): void {
    const agentDefinition = host.agentDefinitionFor(flow.target.agentName);
    if (agentDefinition === undefined) {
      deps.log.warn(`discoveryAuth: no agent definition for ${flow.target.agentName} — cannot relaunch`);
      retireFlow(flow);
      return;
    }
    // Env values are composed here and NEVER logged. Precedence:
    // shell base < agent definition env < method env (method wins, last).
    const baseEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(deps.captureShellEnv())) {
      if (value !== undefined) baseEnv[key] = value;
    }
    const env: Record<string, string> = {
      ...baseEnv,
      ...(agentDefinition.env ?? {}),
      ...(method.env ?? {}),
    };
    const args = [...(agentDefinition.args ?? []), ...(method.args ?? [])]; // appended elements
    flow.state = "terminal-waiting";
    if (!stillAuthorized(flow)) {
      retireFlow(flow);
      return;
    }
    // Creation failure must retire the flow with feedback — never
    // an eternal waiting state. No partial resource outlives the throw.
    let terminal: DiscoveryAuthTerminal;
    try {
      terminal = deps.createTerminal({
        name: `${agentDefinition.displayName ?? agentDefinition.command} (sign in)`,
        cwd: flow.target.cwd,
        command: agentDefinition.command,
        args,
        env,
      });
    } catch (error) {
      deps.log.error(`discoveryAuth: could not start sign-in terminal: ${String(error)}`);
      deps.notify?.(messageText("auth.card", { state: "setup-failed" }));
      retireFlow(flow);
      return;
    }
    if (!stillAuthorized(flow)) {
      terminal.dispose(); // the authority vanished while the terminal was created
      retireFlow(flow);
      return;
    }
    flow.terminal = terminal;
    deps.onFlowChange?.(flow.target, { state: flow.state, methodIds: methodIds(flow) });
  }

  async function reviewTerminalMethod(flow: ActiveFlow, method: DiscoveryAuthMethod): Promise<void> {
    const review = terminalLaunchReview(host.agentLabel(flow.target.agentName), method);
    if (review !== undefined && deps.confirmLaunch !== undefined) {
      let confirmed = false;
      try {
        confirmed = await deps.confirmLaunch(review);
      } catch (error) {
        deps.log.error(`discoveryAuth: sign-in confirmation failed: ${String(error)}`);
      }
      if (!confirmed || !stillAuthorized(flow)) {
        retireFlow(flow);
        return;
      }
    }
    runTerminalMethod(flow, method);
  }

  function runMethod(flow: ActiveFlow, method: DiscoveryAuthMethod): void {
    if (method.type === "agent") runAgentMethod(flow, method);
    else void reviewTerminalMethod(flow, method);
  }

  async function pickMethod(flow: ActiveFlow): Promise<void> {
    // Membership is captured BEFORE the picker…
    const methods = flow.methods;
    const items: DiscoveryAuthPickItem[] = methods.map((m) => ({
      label: m.name,
      description: m.type,
      detail: `History folder: ${flow.target.cwd}`,
      methodId: m.id,
      type: m.type,
    }));
    const picked = await deps.showQuickPick(items, {
      title: `Sign in to list history — ${host.agentLabel(flow.target.agentName)}`,
    });
    // …and revalidated AFTER the await: a retired/stale flow never acts.
    if (!stillAuthorized(flow)) {
      retireFlow(flow);
      return;
    }
    if (picked === undefined) {
      // Escape cancels only this flow; the listing keeps its auth leaf.
      retireFlow(flow);
      return;
    }
    const method = methods.find((m) => m.id === picked.methodId && m.type === picked.type);
    if (method === undefined) {
      deps.log.warn("discoveryAuth: picked method is no longer advertised — flow retired");
      retireFlow(flow);
      return;
    }
    runMethod(flow, method);
  }

  deps.onDidCloseTerminal((terminal) => {
    for (const flow of [...flows.values()]) {
      if (flow.state !== "terminal-waiting" || flow.terminal !== terminal) continue;
      // Capture the exit status BEFORE disposing.
      const code = terminal.exitStatus?.code;
      retireFlow(flow);
      if (!host.ownsTarget(flow.target)) return; // stale completion is inert
      if (code === 0) {
        // Exit 0 intentionally retires the captured branch and
        // restarts the CURRENT target once — never another chat/folder.
        host.restartTarget(flow.target);
      } else {
        deps.log.error(`discoveryAuth: terminal sign-in failed (exit ${code ?? "terminated"})`);
        // The listing's error/auth state stays actionable for a retry.
      }
      return;
    }
  });

  return {
    begin(target) {
      // A stale rendered leaf (old folder/generation/agent definition) never begins.
      if (!host.ownsTarget(target)) return;
      const key = keyOf(target);
      const existing = flows.get(key);
      // Repeated clicks join the live flow — no second picker.
      if (existing !== undefined) {
        if (sameDiscoveryTarget(existing.target, target)) return;
        retireFlow(existing); // superseded identity under the same (agent, cwd)
      }
      const methods = host.advertisedMethods(target);
      if (methods.length === 0) {
        deps.log.warn("discoveryAuth: authentication required but no methods advertised");
        return;
      }
      const flow: ActiveFlow = { target, state: "waiting-pick", methods };
      flows.set(key, flow);
      deps.onFlowChange?.(target, { state: flow.state, methodIds: methodIds(flow) });
      void pickMethod(flow);
    },

    cancel(target) {
      const flow = flows.get(keyOf(target));
      if (flow === undefined) return;
      // Cancels only this target's flow; the listing state is untouched.
      retireFlow(flow);
    },

    retire(target) {
      const flow = flows.get(keyOf(target));
      if (flow !== undefined) retireFlow(flow);
    },

    describe(target) {
      const flow = flows.get(keyOf(target));
      return flow === undefined ? undefined : { state: flow.state, methodIds: methodIds(flow) };
    },
  };
}
