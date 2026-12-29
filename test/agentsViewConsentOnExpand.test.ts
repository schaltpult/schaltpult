// Clicking an agent row in the VS Code Agents view must surface the consent
// card when the agent has not been granted access (first use) or its launch
// tuple changed since the grant — never a silent no-op. Activates the REAL
// extension under the shared vscode stub, resolves the registered Agents
// webview view and drives it with the same `agents/toggle-expand` message the
// renderer posts.

import assert from "node:assert/strict";
import { encodeConsentIdentity } from "../src/storage/consentIdentity.js";
import { hostVscodeStub, loadCompiledExtension, resetExtensionModules } from "./support/vscodeStub.js";

type AgentSetting = Record<string, { command: string; args?: string[] }>;

function activateExtension(opts: { agents: AgentSetting; consented: unknown[] }) {
  const executed: Array<{ id: string; args: unknown[] }> = [];
  const providers = new Map<string, { resolveWebviewView(view: unknown, ctx: unknown, token: unknown): void }>();
  const settings: { agents: AgentSetting } = { agents: opts.agents };
  const disposable = { dispose: () => undefined };
  const vscode = hostVscodeStub({
    Uri: { joinPath: (base: unknown, ...parts: string[]) => ({ base, parts, toString: () => parts.join("/") }) },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: "/ws/project" }, name: "project", index: 0 }],
      getConfiguration: () => ({
        get: (key: string) => (key === "agents" ? settings.agents : undefined),
        update: async () => undefined,
      }),
    },
    window: {
      registerWebviewViewProvider: (id: string, provider: never) => {
        providers.set(id, provider);
        return disposable;
      },
    },
    commands: {
      registerCommand: () => disposable,
      executeCommand: async (id: string, ...args: unknown[]) => {
        executed.push({ id, args });
        return undefined;
      },
    },
  });

  const state = new Map<string, unknown>([["consentedAgents", opts.consented]]);
  const ext = loadCompiledExtension<{ activate(context: unknown): void; deactivate(): Thenable<void> }>({
    api: vscode,
    context: {
      subscriptions: [],
      extensionUri: { toString: () => "file:///ext" },
      extension: { packageJSON: { version: "0.0.0-test" } },
      workspaceState: { get: (k: string) => state.get(k), update: async (k: string, v: unknown) => void state.set(k, v) },
    },
  });

  let receive: (raw: unknown) => void = () => undefined;
  const webview = {
    options: {},
    html: "",
    cspSource: "",
    asWebviewUri: (u: unknown) => u,
    postMessage: async () => true,
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      receive = cb;
      return disposable;
    },
  };
  const view = { webview, visible: true, onDidDispose: () => disposable, onDidChangeVisibility: () => disposable };
  const provider = providers.get("schaltpult-sessions");
  assert.ok(provider, "the Agents view provider is registered on activate");
  provider.resolveWebviewView(view, { state: {} }, { isCancellationRequested: false, onCancellationRequested: () => disposable });
  return {
    settings,
    clickAgent: (agentName: string) => receive({ command: "agents/toggle-expand", agentName }),
    consentRequests: () => executed.filter((c) => c.id === "schaltpult.grantAgentAccess"),
    dispose: async () => {
      await ext.deactivate();
      resetExtensionModules();
    },
  };
}

describe("Agents view: expanding an agent without consent", () => {
  const OLD = { command: "demo-agent", args: ["--acp"] };

  it("opens the consent card on the first click of a never-granted agent", async () => {
    const h = activateExtension({ agents: { "demo-agent": OLD }, consented: [] });
    try {
      h.clickAgent("demo-agent");
      assert.deepEqual(h.consentRequests().map((c) => c.args), [[{ agentName: "demo-agent" }]]);
    } finally {
      await h.dispose();
    }
  });

  it("does not prompt again once the same command and args were granted", async () => {
    const h = activateExtension({ agents: { "demo-agent": OLD }, consented: [encodeConsentIdentity("demo-agent", OLD)] });
    try {
      h.clickAgent("demo-agent");
      assert.equal(h.consentRequests().length, 0, "a granted agent expands without a consent card");
    } finally {
      await h.dispose();
    }
  });

  it("prompts again after the agent command line changed since the grant", async () => {
    const h = activateExtension({ agents: { "demo-agent": { command: "demo-agent", args: ["--acp", "--verbose"] } }, consented: [encodeConsentIdentity("demo-agent", OLD)] });
    try {
      h.clickAgent("demo-agent");
      assert.deepEqual(h.consentRequests().map((c) => c.args), [[{ agentName: "demo-agent" }]]);
    } finally {
      await h.dispose();
    }
  });
});
