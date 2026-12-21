// 46-02 (AUTH-02/AUTH-03): the host-composed auth card DTO. Deterministic
// component/byte assertions — method filtering, literal argv order, env
// overlay precedence with source tags, and the POSIX-quoted copy block.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthMethodView } from "../src/connection/initializeTypes.js";
import { buildAuthCard, type AuthCardChat } from "../src/server/authCard.js";
import type { StandaloneAuthDescription } from "../src/server/standaloneAuth.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";

const agentMethod = (id: string, name: string, description?: string): AuthMethodView => ({
  id,
  name,
  type: "agent",
  ...(description !== undefined ? { description } : {}),
});

const terminalMethod = (over: Partial<AuthMethodView> = {}): AuthMethodView => ({
  id: "terminal-login",
  name: "Terminal login",
  type: "terminal",
  ...over,
});

const agentDefinition: AgentDefinition = {
  command: "/opt/agent/bin/agent",
  args: ["serve", "--stdio"],
  env: { SHARED: "recipe", ONLY_RECIPE: "r1" },
  displayName: "Agent",
};

const chat = (over: Partial<AuthCardChat> = {}): AuthCardChat => ({
  agentDefinition: () => agentDefinition,
  cwd: "/workspace/my repo",
  ...over,
});

const description = (over: Partial<StandaloneAuthDescription> = {}): StandaloneAuthDescription => ({
  state: "waiting-pick",
  methodIds: ["agent-login"],
  methods: [agentMethod("agent-login", "Agent login")],
  terminalMethods: [],
  retainedEstablishment: false,
  ...over,
});

describe("auth card DTO (46-02)", () => {
  it("separates agent methods from terminal manual guidance", () => {
    const card = buildAuthCard(
      "chat-1",
      description({
        methods: [agentMethod("agent-login", "Agent login", "Sign in with the agent")],
        methodIds: ["agent-login"],
        terminalMethods: [terminalMethod({ description: "Sign in via the terminal" })],
      }),
      chat(),
    );

    assert.deepEqual(card.methods, [
      { id: "agent-login", name: "Agent login", type: "agent", description: "Sign in with the agent" },
    ]);
    assert.deepEqual(
      card.manualMethods?.map((m) => m.id),
      ["terminal-login"],
      "no terminal id is selectable",
    );
    assert.ok(
      !card.methods.some((m) => m.id === "terminal-login"),
      "terminal ids never appear in the executable list",
    );
    assert.equal(card.t, "auth");
    assert.equal(card.chatId, "chat-1");
    assert.equal(card.state, "waiting-pick");
  });

  it("composes executable, literal args, absolute cwd and effective overlays verbatim", () => {
    const card = buildAuthCard(
      "chat-1",
      description({ terminalMethods: [terminalMethod({ args: ["--login", "two words", ""], env: { SHARED: "method", ONLY_METHOD: "m1" } })] }),
      chat(),
    );
    const manual = card.manualMethods![0]!;

    assert.equal(manual.executable, "/opt/agent/bin/agent", "the agent definition command verbatim, never resolved");
    assert.deepEqual(manual.args, ["serve", "--stdio", "--login", "two words", ""], "agent definition args then method args, order preserved");
    assert.equal(manual.cwd, "/workspace/my repo");
    assert.deepEqual(
      manual.env,
      [
        { name: "SHARED", value: "method", source: "method" },
        { name: "ONLY_RECIPE", value: "r1", source: "agentDefinition" },
        { name: "ONLY_METHOD", value: "m1", source: "method" },
      ],
      "agent definition order first; an overridden entry keeps place and becomes source method; method-only entries last",
    );
    assert.equal(
      manual.copyText,
      [
        "cd '/workspace/my repo'",
        "export SHARED='method'",
        "export ONLY_RECIPE='r1'",
        "export ONLY_METHOD='m1'",
        "'/opt/agent/bin/agent' 'serve' '--stdio' '--login' 'two words' ''",
      ].join("\n"),
      "the block is byte-exact",
    );
  });

  it("POSIX-quotes inner single quotes and empty values", () => {
    const card = buildAuthCard(
      "chat-1",
      description({
        terminalMethods: [terminalMethod({ args: [], env: { QUOTED: "it's", BLANK: "" } })],
      }),
      chat({
        agentDefinition: () => ({ command: "/bin/it's", args: [], env: { QUOTED: "it's", BLANK: "" } }),
        cwd: "/work/it's",
      }),
    );
    const manual = card.manualMethods![0]!;

    assert.equal(
      manual.copyText,
      [
        `cd '/work/it'\\''s'`,
        `export QUOTED='it'\\''s'`,
        `export BLANK=''`,
        `'/bin/it'\\''s'`,
      ].join("\n"),
    );
  });

  it("never includes the shell environment, PATH or unrelated variables", () => {
    const card = buildAuthCard(
      "chat-1",
      description({ terminalMethods: [terminalMethod({ env: { ONLY_METHOD: "m1" } })] }),
      chat(),
    );
    const names = card.manualMethods![0]!.env!.map((entry) => entry.name);
    assert.deepEqual(names, ["SHARED", "ONLY_RECIPE", "ONLY_METHOD"]);
    assert.ok(!names.includes("PATH"), "PATH is never part of the overlays");
    assert.ok(!("HOME" in Object.fromEntries(names.map((n) => [n, true]))), "no unrelated shell variable");
    assert.ok(!card.manualMethods![0]!.copyText!.includes("PATH"), "copy text carries no shell environment");
  });

  it("omits the block (and copyText) when no agent definition or cwd can be composed", () => {
    const flow = description({
      methods: [],
      methodIds: [],
      terminalMethods: [terminalMethod({ description: "Terminal login" })],
    });

    for (const c of [chat({ cwd: "" }), chat({ agentDefinition: () => ({ command: "" }) })]) {
      const manual = buildAuthCard("chat-1", flow, c).manualMethods![0]!;
      assert.equal(manual.copyText, undefined, "no copy action without a composed block");
      assert.deepEqual(manual, { id: "terminal-login", name: "Terminal login", description: "Terminal login" },
        "no fabricated executable, args, cwd, env or copy action");
    }
  });

  it("passes every flow state through and keeps retention/failure live", () => {
    for (const state of ["waiting-pick", "agent-running", "manual-waiting", "setup-failed", "auth-failed", "dismissed"] as const) {
      const card = buildAuthCard("chat-1", description({ state, retainedEstablishment: true, failure: "establishment-failed" }), chat());
      assert.equal(card.state, state);
      assert.equal(card.retainedEstablishment, true, "retention is projected, not cached");
      assert.equal(card.failure, "establishment-failed");
    }
    const none = buildAuthCard("chat-1", undefined, chat());
    assert.deepEqual(none, { t: "auth", chatId: "chat-1", state: "none", methods: [] });
  });

  it("omits manualMethods entirely when the agent advertises no terminal method", () => {
    const card = buildAuthCard("chat-1", description(), chat());
    assert.equal("manualMethods" in card, false);
  });

  it("never logs env values and never reads the shell environment", () => {
    const secret = "TOP-SECRET-ENV-VALUE";
    const calls: unknown[][] = [];
    const original = {
      log: console.log,
      info: console.info,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
    };
    for (const key of Object.keys(original) as Array<keyof typeof original>) {
      console[key] = (...args: unknown[]) => { calls.push(args); };
    }
    try {
      buildAuthCard(
        "chat-1",
        description({ terminalMethods: [terminalMethod({ env: { SECRET: secret } })] }),
        chat(),
      );
    } finally {
      Object.assign(console, original);
    }
    assert.deepEqual(calls, [], "the builder logs nothing");
    assert.ok(!JSON.stringify(calls).includes(secret));

    // Static pin: the one authorized env surface reads only agent definition/method
    // overlays — no process.env, no shell capture, no diagnostics sink.
    const source = readFileSync(resolve(process.cwd(), "src/server/authCard.ts"), "utf8");
    assert.ok(!source.includes("process.env"), "authCard must never read process.env");
    assert.ok(!source.includes("captureShellEnv"), "authCard must never capture the shell environment");
    assert.ok(!source.includes("console."), "authCard must never log (env values would leak)");
  });

  it("omits the copy block when an agent-supplied env name is not a POSIX identifier (REVIEW CR-02)", () => {
    const card = buildAuthCard(
      "chat-1",
      description({
        terminalMethods: [terminalMethod({ env: { OK: "1", "BAD; rm -rf /": "x" } })],
      }),
      chat(),
    );
    const manual = card.manualMethods?.[0];
    assert.ok(manual, "the terminal method is still manual guidance");
    assert.equal(manual.executable, "/opt/agent/bin/agent", "the inert guidance is retained");
    assert.equal(manual.copyText, undefined, "no runnable block with an unexportable name");
    assert.deepEqual(
      manual.env?.map((entry) => entry.name),
      ["SHARED", "ONLY_RECIPE", "OK", "BAD; rm -rf /"],
      "the display list still names every effective overlay",
    );
  });
});
