import { testV1Peer } from "./support/testInitialize.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
// E2 (F16/F17, D6): the rail's absolute activity time and the browser
// agent-row source-scope chip. The time label is pure; the card DOM is the
// compiled shared overview entry under the shared fake DOM (AGENTS.md), and
// the session/list parse is exercised through the real discovery listing.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import { createDiscoveryListing } from "../src/discovery/discoveryListing.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import { formatActivityTime, type OverviewComponent, type OverviewClock, type OverviewIntents } from "../src/webview/overviewComponent.js";
import { loadWebviewModule, minimalContext, overviewRenderer } from "./support/fakeDom.js";
import { noopLog } from "../src/util/log.js";


function snapshot(overrides: Partial<OverviewSnapshot["cards"][number]> = {}, rev = 1): OverviewSnapshot {
  return {
    overviewRev: rev,
    selection: { t: "none" },
    cards: [{
      chatId: "chat-1",
      title: "Conversation 1",
      agentDisplayName: "Demo Agent",
      agentKey: "demo-agent",
      directoryLabel: "project",
      directoryFull: "/work/project",
      primary: "ready",
      unread: false,
      draft: false,
      permittedActions: ["rename"],
      ...overrides,
    }],
    counts: { open: 1 },
  };
}

describe("formatActivityTime (E2 relative label boundaries)", () => {
  const now = new Date(2026, 5, 15, 18, 0, 0).getTime();

  it("labels activity relative to now", () => {
    assert.equal(formatActivityTime(now - 5 * 60_000, now)?.label, "5m ago");
    assert.equal(formatActivityTime(new Date(2026, 5, 15, 9, 5, 3).getTime(), now)?.label, "8h ago");
    assert.equal(formatActivityTime(new Date(2026, 5, 15, 17, 59, 30).getTime(), now)?.label, "just now");
    assert.equal(formatActivityTime(new Date(2026, 5, 14, 18, 0, 0).getTime(), now)?.label, "1d ago");
  });

  it("keeps the full local date and time in the tooltip plus the ISO attribute", () => {
    const at = new Date(2026, 10, 29, 14, 32, 7).getTime();
    const formatted = formatActivityTime(at, now);
    assert.equal(formatted?.title, "2026-11-29 14:32:07");
    assert.equal(formatted?.iso, new Date(at).toISOString());
  });

  it("invalid input renders nothing", () => {
    assert.equal(formatActivityTime(Number.NaN, now), undefined);
    assert.equal(formatActivityTime(Number.POSITIVE_INFINITY, now), undefined);
    assert.equal(formatActivityTime(1e20, now), undefined);
  });
});

describe("overview card time (E2)", () => {
  it("renders a relative <time> inside the status line, never inside the state word", () => {
    const r = overviewRenderer();
    const at = Date.now() - 5 * 60_000;
    r.receive({ t: "overview", snapshot: snapshot({ lastActivityAt: at }) });
    const time = r.root.querySelector(".card-time");
    assert.ok(time !== undefined, "the native (non-browser) card carries the time");
    assert.equal(time.parent?.className, "card-status");
    assert.equal(r.root.querySelector(".card-state time"), undefined, "the state word owns no time");
    assert.equal(time.attrs.datetime, new Date(at).toISOString());
    assert.equal(time.attrs.title, formatActivityTime(at, at)?.title);
    assert.equal(time.textContent, "5m ago");
  });

  it("renders no <time> when no truthful activity exists", () => {
    const r = overviewRenderer();
    r.receive({ t: "overview", snapshot: snapshot({ lastActivityAt: new Date(2026, 10, 29, 14, 32, 7).getTime() }) });
    assert.ok(r.root.querySelector(".card-time") !== undefined);
    r.receive({ t: "overview", snapshot: snapshot({}, 2) });
    assert.equal(r.root.querySelector(".card-time"), undefined, "no field, no node");
  });

  it("refreshes the label when the injected clock advances and clears the timer on dispose", () => {
    const ctx = minimalContext();
    type ComponentModule = {
      createOverview(opts: { intents: OverviewIntents } & OverviewClock): OverviewComponent;
    };
    const mod = loadWebviewModule(
      ctx.context,
      resolve(__dirname, "../src/webview/overviewComponent.js"),
    ) as unknown as ComponentModule;
    const base = new Date(2026, 11, 20, 12, 0, 0).getTime();
    let clock = base;
    const scheduled: Array<{ run: () => void; ms: number }> = [];
    const cleared: unknown[] = [];
    const noop = (): void => undefined;
    const intents: OverviewIntents = {
      ready: noop, localUi: noop, activate: noop, find: noop, start: noop, nextInput: noop, rename: noop, pin: noop, markUnread: noop,
      cancelTurn: noop, restartRequest: noop, closeRequest: noop, closeConfirm: noop, closeCancel: noop,
      selectChild: noop, toggleExpand: noop, toggleIdleGroup: noop, cancelChild: noop, dismissHealth: noop,
    };
    const view = mod.createOverview({
      intents,
      now: () => clock,
      setInterval: (run, ms) => {
        scheduled.push({ run, ms });
        return scheduled.length;
      },
      clearInterval: (handle) => { cleared.push(handle); },
    });
    view.update(snapshot({ lastActivityAt: base - 5 * 60_000 }));
    const time = view.root.querySelector(".card-time");
    assert.ok(time !== undefined, "the card renders its time");
    assert.equal(time!.textContent, "5m ago");
    assert.equal(scheduled.length, 1, "one refresh interval per overview");
    clock = base + 60_000;
    scheduled[0]!.run();
    assert.equal(time!.textContent, "6m ago", "advancing the clock updates the label");
    view.dispose();
    assert.deepEqual(cleared, [1], "dispose clears the refresh interval");
  });
});

describe("session/list updatedAt (E2)", () => {
  it("carries a valid ISO updatedAt and ignores an unparseable one", async () => {
    const listing = createDiscoveryListing({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => mockSpawnedAgent(),
      connect: () => ({
        peer: testV1Peer({
          agent: {
            request: async () => ({
              sessions: [
                { sessionId: "valid", cwd: "/ws", updatedAt: "2026-11-29T14:32:07Z" },
                { sessionId: "invalid", cwd: "/ws", updatedAt: "not-a-date" },
                { sessionId: "missing", cwd: "/ws" },
              ],
              nextCursor: null,
            }),
          },
        } as never),
        close() {},
      }),
      initialize: async () => ({
        protocolVersion: 1,
        agentInfo: { name: "mock", version: "1" },
        capabilities: {
          loadSession: false, prompt: true, mcp: false, session: true,
          sessionList: true, sessionResume: false, sessionClose: false,
        },
        authMethods: [],
      } as unknown as InitializeResult),
      isAuthIntent: () => false,
      log: noopLog,
      onEvent: () => {},
    });
    try {
      const outcome = await listing.expand(
        { agentName: "mock", cwd: "/ws", generation: 0, launchIdentity: "mock" },
        { command: "c", args: [] },
      );
      assert.equal(outcome.status, "ok");
      if (outcome.status !== "ok") return;
      const byId = new Map(outcome.rows.map((row) => [row.sessionId, row]));
      assert.equal(byId.get("valid")?.lastActiveAt, Date.parse("2026-11-29T14:32:07Z"));
      assert.equal(byId.get("invalid")?.lastActiveAt, undefined);
      assert.equal(byId.get("missing")?.lastActiveAt, undefined);
    } finally {
      await listing.dispose();
    }
  });
});
