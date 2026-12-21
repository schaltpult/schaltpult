// Extracted from ./authController.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// CON-06: AuthController — agent-type authenticate, terminal-type relaunch,
// retry policy, chat-scoped failure isolation.

import assert from "node:assert";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { isAuthIntent } from "../src/util/errors.js";
import {
  createAuthController,
  type AuthChatHandle,
  type AuthController,
  type AuthTerminal,
  type TerminalLaunch,
} from "../src/connection/authController.js";
import type { AuthMethodView } from "../src/connection/initializeTypes.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";

type FakeTerminal = AuthTerminal & {
  launch: TerminalLaunch;
  closedByUser(): void; // fires onDidCloseTerminal with current exitStatus
  disposed: boolean;
};

function makeDeps() {
  const terminals: FakeTerminal[] = [];
  const closeCbs: Array<(t: AuthTerminal) => void> = [];
  const lines: string[] = [];
  const throwers: { createTerminal?: Error; captureShellEnv?: Error; onFlowChangeStates?: string[] } = {};
  const deps = {
    isAuthIntent: (e: unknown) => e instanceof RequestError && e.code === -32000,
    log: (l: string) => lines.push(l),
    captureShellEnv: () => ({ SHELL_ENV: "1", PATH: "/usr/bin" }),
    createTerminal(launch: TerminalLaunch): AuthTerminal {
      if (throwers.createTerminal) throw throwers.createTerminal;
      const t: FakeTerminal = {
        launch,
        exitStatus: undefined,
        disposed: false,
        dispose() {
          this.disposed = true;
        },
        closedByUser() {
          for (const cb of closeCbs) cb(this);
        },
      };
      terminals.push(t);
      return t;
    },
    onDidCloseTerminal(cb: (t: AuthTerminal) => void) {
      closeCbs.push(cb);
    },
    onFlowChange: undefined as unknown as (
      chatId: string,
      flow: { state: string } | undefined,
    ) => void,
  };
  return {
    deps,
    terminals,
    lines,
    throwers,
    fireClose(t: AuthTerminal) {
      for (const cb of closeCbs) cb(t);
    },
    onFlowChange(cb: (chatId: string, flow: { state: string } | undefined) => void) {
      deps.onFlowChange = (chatId, flow) => {
        if (flow && throwers.onFlowChangeStates?.includes(flow.state)) {
          throw new Error("notification boom");
        }
        cb(chatId, flow);
      };
    },
  };
}

type ChatState = "waiting-pick" | "agent-running" | "terminal-waiting";

function makeChat(overrides: Partial<AuthChatHandle> = {}) {
  const events: string[] = [];
  const calls = {
    authenticate: [] as string[],
    reconnect: 0,
    close: 0,
  };
  const chat: AuthChatHandle = {
    chatId: "chat-1",
    agentDefinition: { command: "nobs", args: ["serve"], env: { RECIPE_ENV: "1" }, displayName: "Nobs" },
    cwd: "/ws",
    authMethods: [],
    applyAuthEvent: (e) => events.push(e.type + ("freshConnection" in e ? `:${e.freshConnection}` : "")),
    authenticate: async (methodId) => {
      calls.authenticate.push(methodId);
    },
    reconnect: async () => {
      calls.reconnect++;
    },
    close: async () => {
      calls.close++;
    },
    ...overrides,
  };
  return { chat, events, calls };
}

const agentMethod: AuthMethodView = { id: "agent-login", name: "Agent login", type: "agent" };
const terminalMethod: AuthMethodView = {
  id: "terminal-login",
  name: "Terminal login",
  type: "terminal",
  args: ["--login"],
  env: { ACP_INTERACTIVE_LOGIN: "1" },
};

describe("AuthController", () => {
  let ctl: AuthController;
  let d: ReturnType<typeof makeDeps>;

  beforeEach(() => {
    d = makeDeps();
    ctl = createAuthController(d.deps);
  });

  it("agent-type failure → authFailed and the chat closes", async () => {
    const { chat, events, calls } = makeChat({
      authMethods: [agentMethod],
      authenticate: async () => {
        throw new RequestError(-32000, "still unauthenticated");
      },
    });
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(events, ["authInitiated", "authFailed"]);
    assert.strictEqual(calls.close, 1);
  });
});

describe("B12 auth setup failure (auth controller)", () => {
  it("createTerminal throwing settles the card as setup-failed — never an eternal waiting state", async () => {
    const d = makeDeps();
    const ctl = createAuthController(d.deps);
    const { chat, events, calls } = makeChat({ authMethods: [terminalMethod] });
    d.throwers.createTerminal = new Error("no terminal");
    ctl.notifyRpcError(chat, new RequestError(-32000, "auth required"));
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctl.state("chat-1"), "setup-failed");
    assert.deepStrictEqual(events, ["authInitiated"], "setup failure applies no auth verdict");
    assert.strictEqual(calls.close, 0, "setup failure must not close the chat");
    assert.strictEqual(calls.reconnect, 0);
  });
});
