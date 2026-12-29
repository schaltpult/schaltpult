// 06.3-03 (§6.2, D-01): the explicit Creating-session operation-start/settle
// presentation event at the chatService/chatAggregate seam. The fact rides
// the existing onStateChange payload as `creatingSession` — single source,
// no extra listener — and is never inferred from a Send click or turn timing.
// In-memory SDK pairs only (no real children — nothing can hold mocha open).

import assert from "node:assert";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ChatService } from "../src/application/chatService.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import {
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgentOverrides,
} from "./mocks/agent.js";
import type { InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { settleTicks } from "./support/ticks.js";
import { deferred } from "./support/deferred.js";
import type { TurnState } from "../src/domain/turn.js";
import { mockChatServiceFixture, type MockChatServiceFixture } from "./support/chatServiceFixture.js";
import { catalogEntry } from "./support/agentFixtures.js";

const liveFixtures: MockChatServiceFixture[] = [];
afterEach(async () => {
  const fixtures = liveFixtures.splice(0);
  for (const fixture of fixtures) await fixture.dispose();
});

const SESSION_CAPS: InitializeResponse = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } },
};

const ENTRY: CatalogEntry = catalogEntry("demo-agent");

type SeamState = {
  lifecycle: LifecycleState;
  turn: TurnState;
  binding?: SessionBinding;
  creatingSession: boolean;
};


type Fixture = {
  service: ChatService;
  states: SeamState[]; // every onStateChange the presentation seam observed
};

function serviceFixture(opts?: { agentOverrides?: MockAgentOverrides }): Fixture {
  const states: SeamState[] = [];
  const fixture = mockChatServiceFixture({
    agentOverrides: opts?.agentOverrides,
    catalog: () => [ENTRY],
    consent: true,
    resolveCwd: async () => ({ dir: "/w" }),
    initializeCaps: SESSION_CAPS,
    isAuthIntent: () => false,
    isAuthRequired: () => false,
    view: { onStateChange: (state) => states.push(state) },
  });
  liveFixtures.push(fixture);
  return { service: fixture.service, states };
}

async function startedChat(f: Fixture): Promise<string> {
  const outcome = await f.service.startConversation(ENTRY);
  assert.strictEqual(outcome.status, "started");
  return (outcome as { chatId: string }).chatId;
}

describe("chatCreatingSession (06.3-03, §6.2/D-01)", () => {
  it("first prompt fires onStateChange with creatingSession=true at session/new start, before any turn event", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = serviceFixture({
      agentOverrides: {
        newSession: async () => {
          entered.resolve();
          await release.promise;
          return { sessionId: "s1" };
        },
      },
    });
    const chatId = await startedChat(f);
    f.states.length = 0; // establishment noise out — only the first send matters
    const sending = f.service.submitPrompt(chatId, "hello");
    await entered.promise;
    const trues = f.states.filter((s) => s.creatingSession === true);
    assert.ok(trues.length >= 1, "creating-session fact observed at operation start");
    const first = trues[0];
    assert.strictEqual(first.turn.phase, "idle", "no turn event precedes the fact");
    assert.strictEqual(first.binding?.state, "provisional");
    release.resolve();
    assert.strictEqual((await sending).status, "sent");
  });

  it("session/new success settles the fact; the turn then proceeds normally", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = serviceFixture({
      agentOverrides: {
        newSession: async () => {
          entered.resolve();
          await release.promise;
          return { sessionId: "s1" };
        },
        prompt: async () => ({ stopReason: "end_turn" }),
      },
    });
    const chatId = await startedChat(f);
    const sending = f.service.submitPrompt(chatId, "hello");
    await entered.promise;
    release.resolve();
    const outcome = await sending;
    assert.strictEqual(outcome.status, "sent");
    assert.strictEqual((outcome as { firstPrompt: boolean }).firstPrompt, true);
    await settleTicks(5);
    // true only while session/new was in flight; false from settle onward
    const last = f.states[f.states.length - 1];
    assert.strictEqual(last.creatingSession, false, "fact settled false after success");
    assert.strictEqual(last.binding?.state, "established");
    assert.ok(last.binding && "sessionId" in last.binding && last.binding.sessionId === "s1");
    assert.strictEqual(f.states.filter((s) => s.creatingSession === true).length >= 1, true);
  });

  it("session/new failure yields failed-open intent first-send without a sessionId, fact settled false", async () => {
    const f = serviceFixture({
      agentOverrides: {
        newSession: async () => {
          throw new Error("agent cannot create sessions");
        },
      },
    });
    const chatId = await startedChat(f);
    const outcome = await f.service.submitPrompt(chatId, "doomed");
    assert.strictEqual(outcome.status, "failed");
    const last = f.states[f.states.length - 1];
    assert.strictEqual(last.creatingSession, false, "no stuck Creating session state");
    assert.strictEqual(last.binding?.state, "failed-open", "Session creation failed, not Open failed (§6.2/§10.5)");
    assert.ok(last.binding && last.binding.state === "failed-open" && last.binding.intent.kind === "first-send");
    assert.ok(!("sessionId" in (last.binding ?? {})) || (last.binding as { sessionId?: string }).sessionId === undefined, "no session id exists");
    await settleTicks(5);
    const entryStates = f.states.filter((s) => s.creatingSession === true);
    assert.ok(entryStates.length >= 1, "the operation start was visible before the failure");
  });

  it("cancellation during creation settles the fact — no stuck true", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const f = serviceFixture({
      agentOverrides: {
        newSession: async () => {
          entered.resolve();
          await release.promise;
          return { sessionId: "s1" };
        },
      },
    });
    const chatId = await startedChat(f);
    const sending = f.service.submitPrompt(chatId, "never lands");
    await entered.promise;
    await f.service.closeConversation(chatId);
    release.resolve();
    await settleTicks(5);
    await sending.catch(() => {}); // the closed-over send fails — the fact is what matters
    assert.ok(f.states.some((s) => s.creatingSession === true), "creation started visibly");
    const last = f.states[f.states.length - 1];
    assert.strictEqual(last.creatingSession, false, "cancellation settles the fact");
  });

  it("no fact for historical-open establishment or for plain turns on an established session", async () => {
    const f = serviceFixture({
      agentOverrides: { prompt: async () => ({ stopReason: "end_turn" }) },
    });
    const opened = await f.service.openSession({ agentName: "demo-agent", cwd: "/w", sessionId: "s-hist", via: "load" });
    assert.strictEqual(opened.status, "opened");
    const chatId = (opened as { chatId: string }).chatId;
    f.states.length = 0;
    await f.service.submitPrompt(chatId, "first on established session");
    await f.service.submitPrompt(chatId, "second turn");
    await settleTicks(5);
    assert.strictEqual(
      f.states.filter((s) => s.creatingSession === true).length,
      0,
      "historical open + established-session sends never set the fact",
    );
  });
});
