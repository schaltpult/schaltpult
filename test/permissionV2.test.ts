// V4 P: v2 permission/elicitation handlers. Cards keep the v1 authority ports;
// v2 adds title/description copy and structured subjects. Every case runs the
// real v2 SDK over an in-process client↔agent app pair.

import assert from "node:assert/strict";
import {
  agent,
  client,
  methods,
  RequestError,
  type ClientApp,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import {
  registerV2ClientHandlers,
  type V2HandlerDeps,
} from "../src/protocol/v2/handlers.js";
import { initializeConnectionV2, v2ClientProfile } from "../src/protocol/v2/initialize.js";
import type { AgentRequestPort, RegisterPendingInteraction } from "../src/connection/agentRequestTypes.js";
import type { TrackOptions, TrackedRequest } from "../src/chat/requestTracker.js";
import type { RequestOwnerScope } from "../src/subagents/interactions.js";
import { noopLog } from "../src/util/log.js";


type Tracked = {
  id: string | number;
  options: TrackOptions<unknown>;
};

function makeHooks(overrides: Partial<AgentRequestPort> = {}) {
  const cards: RegisterPendingInteraction[] = [];
  const tracked: Tracked[] = [];
  const updates: unknown[] = [];
  const dismissed: Array<string | number> = [];
  const hooks: AgentRequestPort = {
    requestScope: (incoming) =>
      incoming === "s1" || incoming === undefined
        ? { state: "session", sessionId: "s1" }
        : { state: "unknown-session" },
    onUpdate: (params) => updates.push(params),
    trackAgentRequest<R>(requestId: string | number, options: TrackOptions<R>, _scope?: RequestOwnerScope): TrackedRequest<R> {
      tracked.push({ id: requestId, options: options as TrackOptions<unknown> });
      return {} as TrackedRequest<R>;
    },
    registerInteraction: (card) => cards.push(card),
    dismissInteraction: (id) => dismissed.push(id),
    ...overrides,
  };
  return { hooks, cards, tracked, updates, dismissed };
}

function makeAgent(
  handler: (client: import("@agentclientprotocol/sdk/experimental/v2/unstable").AgentContext, params: unknown) => Promise<unknown>,
) {
  const received: unknown[] = [];
  const app = agent({ name: "permission-agent" })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 2,
      info: { name: "permission-agent", version: "1" },
      capabilities: { session: {} },
      authMethods: [],
    }))
    .onRequest(methods.agent.session.new, () => ({ sessionId: "s1" }))
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      received.push(await handler(ctx.client, ctx.params));
      return { messageId: "m1" };
    });
  return { app, received };
}

async function connect(hooks: AgentRequestPort, agentApp: ReturnType<typeof makeAgent>["app"]) {
  const deps: V2HandlerDeps = { log: noopLog };
  const clientApp: ClientApp = registerV2ClientHandlers(client({ name: "test" }), hooks, deps);
  const conn = clientApp.connect(agentApp);
  await initializeConnectionV2(conn, { logLine: () => {} }, v2ClientProfile("test", "1"));
  await conn.agent.request(methods.agent.session.new, { cwd: "/ws" });
  return conn;
}

function prompt(conn: Awaited<ReturnType<typeof connect>>) {
  return conn.agent.request(methods.agent.session.prompt, {
    sessionId: "s1",
    prompt: [{ type: "text", text: "go" }],
  });
}

async function until(ready: () => boolean, maxTicks = 100): Promise<void> {
  for (let i = 0; i < maxTicks && !ready(); i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe("v2 permission handler (V4)", () => {
  it("uses title + description and applies a tool_call subject as a tool upsert", async () => {
    const { hooks, cards, tracked, updates } = makeHooks();
    let answer: unknown;
    const { app } = makeAgent(async (client) => {
      answer = await client.request(methods.client.session.requestPermission, {
        sessionId: "s1",
        title: "Run this script?",
        description: "The agent wants to execute it.",
        subject: {
          type: "tool_call",
          toolCall: {
            toolCallId: "c1",
            title: "Execute setup",
            kind: "execute",
            status: "pending",
            rawInput: { cmd: "setup.sh" },
            locations: [{ path: "/tmp/x.sh", line: 2 }],
          },
        },
        options: [
          { optionId: "allow", name: "Allow once", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      return answer;
    });
    const conn = await connect(hooks, app);
    const prompting = prompt(conn);
    await until(() => tracked.length === 1);
    assert.equal((cards[0] as { title: string }).title, "Run this script?\n\nThe agent wants to execute it.");
    assert.equal((cards[0] as { toolKind: string }).toolKind, "execute");
    assert.match((cards[0] as { rawInput: string }).rawInput, /setup\.sh/);
    assert.deepEqual((cards[0] as { locations: unknown }).locations, [{ path: "/tmp/x.sh", line: 2 }]);
    assert.deepEqual((cards[0] as { options: unknown }).options, [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ]);
    const tool = updates.find((update) =>
      (update as { update?: { kind?: string } }).update?.kind === "tool") as
      { update: { toolCallId: string; create: boolean; upsert?: boolean; fields: { title: { kind: string; value?: string } } } } | undefined;
    assert.ok(tool, "the subject's toolCall reaches the timeline as a normalized tool upsert");
    assert.equal(tool.update.toolCallId, "c1");
    assert.equal(tool.update.create, true);
    assert.equal(tool.update.upsert, true);
    assert.deepEqual(tool.update.fields.title, { kind: "set", value: "Execute setup" });

    tracked[0]!.options.responder.respond({ outcome: { outcome: "selected", optionId: "allow" } });
    await prompting;
    assert.deepEqual(answer, { outcome: { outcome: "selected", optionId: "allow" } });
  });

  it("renders a command subject as raw input text with kind execute", async () => {
    const { hooks, cards, tracked } = makeHooks();
    const { app } = makeAgent(async (client) => client.request(methods.client.session.requestPermission, {
      sessionId: "s1",
      title: "Run this command?",
      subject: { type: "command", command: "echo hi", cwd: "/tmp", toolCallId: "c2" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    }));
    const conn = await connect(hooks, app);
    const prompting = prompt(conn);
    await until(() => tracked.length === 1);
    const card = cards[0] as { title: string; toolKind: string; rawInput: string; locations: unknown[] };
    assert.equal(card.title, "Run this command?");
    assert.equal(card.toolKind, "execute");
    assert.match(card.rawInput, /echo hi/);
    assert.match(card.rawInput, /\/tmp/);
    assert.deepEqual(card.locations, []);
    tracked[0]!.options.responder.respond({ outcome: { outcome: "cancelled" } });
    await prompting;
  });

  it("renders a generic card without a subject and for an unknown subject type", async () => {
    for (const subject of [undefined, { type: "_future_subject", detail: "x" }]) {
      const { hooks, cards, tracked } = makeHooks();
      const { app } = makeAgent(async (client) => client.request(methods.client.session.requestPermission, {
        sessionId: "s1",
        title: "Approve?",
        ...(subject !== undefined ? { subject } : {}),
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      } as never));
      const conn = await connect(hooks, app);
      const prompting = prompt(conn);
      await until(() => tracked.length === 1);
      const card = cards[0] as { title: string; toolKind: string; rawInput: string; locations: unknown[] };
      assert.equal(card.title, "Approve?");
      assert.equal(card.toolKind, "other");
      assert.equal(card.rawInput, "");
      assert.deepEqual(card.locations, []);
      tracked[0]!.options.responder.respond({ outcome: { outcome: "cancelled" } });
      await prompting;
    }
  });

  it("answers an error/dismissed request as cancelled, never approval", async () => {
    const { hooks, tracked } = makeHooks();
    let answer: unknown;
    const { app } = makeAgent(async (client) => {
      answer = await client.request(methods.client.session.requestPermission, {
        sessionId: "s1",
        title: "Approve?",
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      return answer;
    });
    const conn = await connect(hooks, app);
    const prompting = prompt(conn);
    await until(() => tracked.length === 1);
    tracked[0]!.options.responder.respondWithError?.(new RequestError(-32000, "no"));
    await prompting;
    assert.deepEqual(answer, { outcome: { outcome: "cancelled" } });
  });

  it("settles cancelled when the card cannot be constructed", async () => {
    const { hooks, tracked } = makeHooks({
      registerInteraction: () => { throw new Error("card construction failed"); },
    });
    let answer: unknown;
    const { app } = makeAgent(async (client) => {
      answer = await client.request(methods.client.session.requestPermission, {
        sessionId: "s1",
        title: "Approve?",
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      return answer;
    });
    const conn = await connect(hooks, app);
    await prompt(conn);
    assert.deepEqual(answer, { outcome: { outcome: "cancelled" } });
    assert.equal(tracked.length, 0, "no unreachable resolver is parked");
  });
});

describe("v2 elicitation handler (V4)", () => {
  it("accepts a session-scoped URL elicitation and answers the chosen action", async () => {
    const { hooks, cards, tracked } = makeHooks();
    let answer: unknown;
    const { app } = makeAgent(async (client) => {
      answer = await client.request(methods.client.elicitation.create, {
        sessionId: "s1",
        mode: "url",
        message: "Complete the login",
        url: "https://example.com/login",
        elicitationId: "e1",
      });
      return answer;
    });
    const conn = await connect(hooks, app);
    const prompting = prompt(conn);
    await until(() => tracked.length === 1);
    const card = cards[0] as { kind: string; mode: string; message: string; url?: string; elicitationId?: string };
    assert.equal(card.kind, "elicitation");
    assert.equal(card.mode, "url");
    assert.equal(card.message, "Complete the login");
    assert.equal(card.url, "https://example.com/login");
    assert.equal(card.elicitationId, "e1");
    tracked[0]!.options.responder.respond({ action: "decline" });
    await prompting;
    assert.deepEqual(answer, { action: "decline" });
  });

  it("accepts a request-scoped elicitation (exactly one scope)", async () => {
    const { hooks, cards, tracked } = makeHooks();
    let answer: unknown;
    const { app } = makeAgent(async (client) => {
      answer = await client.request(methods.client.elicitation.create, {
        requestId: "r1",
        mode: "url",
        message: "Open this",
        url: "https://example.com/",
        elicitationId: "e2",
      });
      return answer;
    });
    const conn = await connect(hooks, app);
    const prompting = prompt(conn);
    await until(() => tracked.length === 1);
    assert.equal((cards[0] as { kind: string }).kind, "elicitation");
    tracked[0]!.options.responder.respond({ action: "accept" });
    await prompting;
    assert.deepEqual(answer, { action: "accept" });
  });

  it("answers an unconstructable elicitation with cancel", async () => {
    const { hooks } = makeHooks({
      registerInteraction: () => { throw new Error("unconstructable"); },
    });
    let answer: unknown;
    const { app } = makeAgent(async (client) => {
      answer = await client.request(methods.client.elicitation.create, {
        sessionId: "s1",
        mode: "url",
        message: "Open",
        url: "https://example.com/",
        elicitationId: "e3",
      });
      return answer;
    });
    const conn = await connect(hooks, app);
    await prompt(conn);
    assert.deepEqual(answer, { action: "cancel" });
  });
});
