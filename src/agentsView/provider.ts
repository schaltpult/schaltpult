// The Agents view WebviewViewProvider —
// nonce'd CSP shell (same policy shape as the panel/overview), snapshot-only
// host→webview traffic, and EVERY inbound message gated through
// validateAgentsIntent (membership-checked against live rows) before any
// host seam runs. Readiness and visibility restore each
// replay a FRESH snapshot (retainContextWhenHidden: false — replay beats
// belief); the persisted resolveContext.state is never trusted. Pushed
// snapshots are JSON-equality deduped with a host-monotonic rev; forced
// replays (resolve/ready/visible) always re-post so a fresh document is
// never left blank. Expansion state stays host-side: toggle
// intents drive the coordinator's expand/collapse discovery seams exactly
// like the deleted TreeView events. The view id is the SAME id the native
// tree used.

import { describeUiCommand, logRefusedCommand } from "../wire/intentTrace.js";
import * as vscode from "vscode";
import { createHtmlShell } from "../host/webviewHtml.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { validateAgentsIntent, type AgentsValidatorState } from "./intentValidator.js";
import { assertUnhandled } from "../protocol/intentSurface.js";
import type { AgentsSnapshot } from "./contract.js";
import { AGENTS_STYLES } from "../webview/agentsStyles.js";
import type { Log } from "../util/log.js";

/** Relocated from src/sessionTree/provider.ts:8 — the view id is unchanged. */
export const SESSION_TREE_VIEW_ID = "schaltpult-sessions";

/** Every routed action maps 1:1 onto an EXISTING seam (no new
 * commands); extension.ts injects the real implementations. */
type AgentsActions = {
  refresh(agentName: string): void;
  /** Expansion is a discovery trigger: expand starts it, collapse frees the
   * single-flight key (the old onDidExpand/onDidCollapse wiring). */
  expandAgent(agentName: string): void;
  collapseAgent(agentName: string): void;
  chooseFolder(): void;
  addAgent(): void;
  editAgent(agentName: string): void;
  removeAgent(agentName: string): void;
  copySessionId(sessionId: string, agentName?: string, cwd?: string): void;
  forgetSession(sessionId: string, agentName?: string, cwd?: string): void;
  deleteSession(ref: { agentName: string; cwd: string; sessionId: string }): void;
  loadMore(agentName: string): void;
  openSession(ref: { agentName: string; cwd: string; sessionId: string }): void;
  consent(agentName: string): void;
  authenticate(agentName: string): void;
};

type AgentsProviderDeps = {
  extensionUri: vscode.Uri;
  /** Pure projection over the current host state for the given expansion
   * set (src/agentsView/projection.ts via extension.ts). */
  project(expandedAgents: ReadonlySet<string>): Omit<AgentsSnapshot, "rev">;
  /** Current row membership for the intent validator's gates. */
  validatorState(): AgentsValidatorState;
  actions: AgentsActions;
  log: Log;
};

type AgentsProviderHandle = {
  provider: vscode.WebviewViewProvider;
  /** Host-driven snapshot push (extension calls wherever the old tree refreshed). */
  push(): void;
  /** Whether the agent's branch is currently expanded — the host-owned
   * listing intent (an expanded branch must hold a listing once it is capable). */
  isExpanded(agentName: string): boolean;
  dispose(): void;
};

export function createAgentsProvider(deps: AgentsProviderDeps): AgentsProviderHandle {
  const htmlShell = createHtmlShell(vscode);
  let view: vscode.WebviewView | undefined;
  let visible = false;
  let rev = 0;
  let lastPayload: string | undefined;
  // Expansion state stays host-side (the snapshot carries flags).
  const expandedAgents = new Set<string>();
  // Listener disposables owned by this handle — disposed in dispose().
  let listeners: vscode.Disposable[] = [];

  /** Post the current projection. `force` bypasses the JSON dedup gate for
   * lifecycle replays (resolve/ready/visibility) — a fresh document must
   * always receive a snapshot; every actually-posted snapshot carries a
   * strictly newer host-monotonic rev. */
  function post(force = false): void {
    if (view === undefined || !visible) return;
    const snap = deps.project(expandedAgents);
    const payload = JSON.stringify({ rows: snap.rows, focusedRowId: snap.focusedRowId });
    if (!force && payload === lastPayload) return; // equality dedup
    lastPayload = payload;
    rev += 1;
    void view.webview.postMessage({ t: "agents", snapshot: { ...snap, rev } });
  }

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView, resolveContext, token) {
      if (token?.isCancellationRequested) return;
      visible = webviewView.visible !== false; // resolution normally implies visible; never force it
      // Belt 2: the persisted view state is never trusted to have preserved a
      // live document — a malformed shape is dropped and a fresh snapshot replayed.
      const belt = resolveContext?.state;
      if (belt !== undefined && typeof belt !== "object") {
        deps.log.warn("agentsView: discarded malformed persisted view state");
      }
      const isNew = view !== webviewView;
      view = webviewView;
      webviewView.webview.options = {
        enableScripts: true,
        localResourceRoots: [deps.extensionUri],
      };
      webviewView.webview.html = htmlShell({
        webview: webviewView.webview,
        extensionUri: deps.extensionUri,
        scriptSegments: ["dist", "src", "webview", "agentsView.js"],
        title: COMMAND_COPY["panel.savedSessions"].surfaces.panel,
        styles: AGENTS_STYLES,
      });
      if (isNew) {
        for (const d of listeners) d.dispose();
        listeners = [];
        listeners.push(webviewView.webview.onDidReceiveMessage((raw: unknown) => {
          if (view !== webviewView) return; // a replaced document owns nothing
          const verdict = validateAgentsIntent(raw, deps.validatorState());
          if (!verdict.accepted) {
            logRefusedCommand(deps.log, "agentsView: dropped inbound message", raw, verdict.reason, () => false);
            return;
          }
          const intent = verdict.intent;
          const trace = describeUiCommand(intent);
          if (trace !== undefined) deps.log.debug(trace);
          switch (intent.command) {
            case "agents/ready":
              post(true);
              return;
            case "agents/toggle-expand": {
              if (expandedAgents.has(intent.agentName)) {
                expandedAgents.delete(intent.agentName);
                deps.actions.collapseAgent(intent.agentName); // frees the single-flight key
              } else {
                expandedAgents.add(intent.agentName);
                deps.actions.expandAgent(intent.agentName);
              }
              post();
              return;
            }
            case "agents/refresh":
            case "agents/retry":
              deps.actions.refresh(intent.agentName);
              return;
            case "agents/choose-folder":
            case "agents/choose-folder-hint":
              deps.actions.chooseFolder();
              return;
            case "agents/add":
              deps.actions.addAgent();
              return;
            case "agents/edit":
              deps.actions.editAgent(intent.agentName);
              return;
            case "agents/remove":
              deps.actions.removeAgent(intent.agentName);
              return;
            case "agents/copy-session-id":
              deps.actions.copySessionId(intent.sessionId, intent.agentName, intent.cwd);
              return;
            case "agents/forget-session":
              deps.actions.forgetSession(intent.sessionId, intent.agentName, intent.cwd);
              return;
            case "agents/delete-session": {
              const { agentName, cwd, sessionId } = intent;
              deps.actions.deleteSession({ agentName, cwd, sessionId });
              return;
            }
            case "agents/load-more":
              deps.actions.loadMore(intent.agentName);
              return;
            case "agents/open-session":
              deps.actions.openSession({
                agentName: intent.agentName,
                cwd: intent.cwd,
                sessionId: intent.sessionId,
              });
              return;
            case "agents/consent":
              deps.actions.consent(intent.agentName);
              return;
            case "agents/authenticate":
              deps.actions.authenticate(intent.agentName);
              return;
            case "agents/copy-result":
              // The VSIX never emits this browser-only outcome; log and ignore
              // so assertUnhandled stays exhaustive.
              deps.log.debug(`agentsView: agents/copy-result ${intent.outcome}`);
              return;
            default:
              assertUnhandled(intent);
          }
        }), webviewView.onDidDispose(() => {
          if (view !== webviewView) return; // late disposal of a replaced document
          view = undefined;
          visible = false;
        }), webviewView.onDidChangeVisibility(() => {
          if (view !== webviewView) return;
          visible = webviewView.visible;
          if (webviewView.visible) post(true);
        }));
      }
      // Re-entry never shows a blank document — replay the current state.
      post(true);
    },
  };

  return {
    provider,
    push: () => post(),
    isExpanded: (agentName) => expandedAgents.has(agentName),
    dispose: () => {
      for (const d of listeners) d.dispose();
      listeners = [];
      view = undefined;
      visible = false;
    },
  };
}
