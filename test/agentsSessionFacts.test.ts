// 57 review WR-01/WR-02/WR-05, IN-01: the Agents session's fact propagation and
// bounded per-connection state, driven over the hand-built runtime harness.
import assert from "node:assert/strict";
import type { HistoryEntry } from "../src/chat/historyStore.js";
import type { AgentsRowView } from "../src/agentsView/contract.js";
import { agentsConsentRevision } from "../src/server/agentsListing.js";
import { AGENT, CWD, createHarness, tick } from "./support/agentsSessionHarness.js";

const NOW = 0;

function localEntry(sessionId: string): HistoryEntry {
  return { agentName: AGENT, cwd: CWD, sessionId, title: `Saved ${sessionId}`, createdAt: NOW, lastActiveAt: NOW };
}

function row(rows: readonly AgentsRowView[], id: string): AgentsRowView | undefined {
  return rows.find(candidate => candidate.id === id);
}

const localCaps = { sessionList: false, loadSession: true, sessionResume: false };

describe("agentsSession: forget goes through the notifying store seam (57 WR-01)", () => {
  it("removes the row via the recorder so every bound tab's change listener fires", async () => {
    const h = createHarness({ caps: localCaps, entries: [localEntry("s1")] });
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const sessionRow = h.session.snapshot().rows.find(candidate => candidate.type === "session");
    assert.ok(sessionRow !== undefined, "the local session row is projected");
    await h.session.forget({
      command: "agents/forget-session",
      agentName: AGENT,
      cwd: CWD,
      sessionId: "s1",
    } as never);
    assert.deepEqual(h.recorderForgets, ["s1"], "forget reached the notifying recorder");
    assert.deepEqual(h.rawForgets, [], "the raw store (no change notification) was not used directly");
    assert.equal(h.entries.length, 0);
  });
});

describe("agentsSession: refused names never become retained row state (57 WR-02)", () => {
  it("a refusal for a name outside the catalog leaves no status behind for a later agent of that name", () => {
    const h = createHarness();
    for (let index = 0; index < 50; index += 1) {
      h.session.refused("agents/refresh", { agentName: `ghost-${index}` });
      h.session.noteStatus(`ghost-${index}`, "No longer configured.");
    }
    // The catalog later gains one of the refused names: it must not inherit a
    // stale one-shot status from a refusal made while it was not a row.
    h.catalog.push({ name: "ghost-7", agentDefinition: { command: "ghost-agent" } });
    const ghost = row(h.session.snapshot().rows, "agent:ghost-7");
    assert.ok(ghost !== undefined, "the new agent row exists");
    assert.equal(ghost.status, undefined, "no phantom status from an earlier refusal");
  });

  it("a refusal for a listed agent still answers on its row and forces a snapshot", () => {
    const h = createHarness();
    h.session.refused("agents/refresh", { agentName: AGENT });
    assert.equal(h.posts.at(-1), true, "the refusal is always answered");
    assert.equal(row(h.session.snapshot().rows, `agent:${AGENT}`)?.status?.tone, "error");
  });
});

describe("agentsSession: a failed durable consent write withdraws what the transient grant started (57 WR-05)", () => {
  it("releases the operation another path started during the flush window and announces the revocation", async () => {
    const h = createHarness({ consented: false });
    const agentDefinition = h.catalog[0]!.agentDefinition;
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    assert.deepEqual(h.started, [], "an unconsented agent starts nothing");
    const flush = (() => {
      let reject!: (error: Error) => void;
      const promise = new Promise<void>((_resolve, rejectFn) => {
        reject = rejectFn;
      });
      return { promise, reject };
    })();
    h.setFlush(() => flush.promise);
    const consent = h.session.handle({
      command: "agents/consent",
      agentName: AGENT,
      revision: agentsConsentRevision(AGENT, agentDefinition),
    } as never);
    await tick();
    // The in-memory grant is already visible: another fact change starts the
    // listing while the durable write is still in flight.
    h.session.onFactsChanged();
    await tick();
    assert.deepEqual(h.started, ["op1"], "the transient grant started an operation");
    flush.reject(new Error("disk full"));
    await consent;
    assert.equal(h.granted.has(AGENT), false, "the in-memory grant was withdrawn");
    assert.deepEqual(h.live(), [], "the operation started under the transient grant was released");
    assert.ok(
      h.published.some(event => event.t === "agents/changed"),
      "other tabs are told the grant was withdrawn so they release theirs",
    );
  });
});

describe("agentsSession: the consent-failure cleanup is fenced on what was granted (57 iteration-2 WR-01)", () => {
  function failingFlush(): { promise: Promise<void>; reject(error: Error): void } {
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((_resolve, rejectFn) => {
      reject = rejectFn;
    });
    return { promise, reject };
  }

  it("a failed write after the connection rebound announces to the granted project and leaves the new binding alone", async () => {
    const h = createHarness({ consented: false });
    const agentDefinition = h.catalog[0]!.agentDefinition;
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const flush = failingFlush();
    h.setFlush(() => flush.promise);
    const consent = h.session.handle({
      command: "agents/consent",
      agentName: AGENT,
      revision: agentsConsentRevision(AGENT, agentDefinition),
    } as never);
    await tick();
    // The connection unbinds and rebinds to another project mid-flush, and the
    // user re-expands the same agent name there: a legitimate live listing.
    await h.session.dispose();
    h.setProjectId("p2");
    h.setFlush(async () => undefined);
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    assert.deepEqual(h.started, ["op1"], "the new binding started its own listing");
    flush.reject(new Error("disk full"));
    await consent;
    assert.equal(h.released.has("op1"), false, "the stale failure did not release the new binding's listing");
    assert.equal(
      row(h.session.snapshot().rows, `agent:${AGENT}`)?.status,
      undefined,
      "no stale consent-failed status on the rebound session",
    );
    const projects = h.published.filter(event => event.t === "agents/changed").map(event => event.projectId);
    assert.deepEqual(projects, ["p1"], "the revocation is announced to the project the grant was made in, not the new one");
  });

  it("an unchanged connection still reports the failure and releases its own listing", async () => {
    const h = createHarness({ consented: false });
    const agentDefinition = h.catalog[0]!.agentDefinition;
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const flush = failingFlush();
    h.setFlush(() => flush.promise);
    const consent = h.session.handle({
      command: "agents/consent",
      agentName: AGENT,
      revision: agentsConsentRevision(AGENT, agentDefinition),
    } as never);
    await tick();
    h.session.onFactsChanged();
    await tick();
    flush.reject(new Error("disk full"));
    await consent;
    assert.deepEqual(h.live(), []);
    assert.equal(row(h.session.snapshot().rows, `agent:${AGENT}`)?.status?.tone, "error");
    assert.equal(h.posts.at(-1), true, "the failure is answered with a forced snapshot");
  });

  it("the failure notice and the project announcement do not wait for a slow release", async () => {
    const h = createHarness({ consented: false });
    const agentDefinition = h.catalog[0]!.agentDefinition;
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const flush = failingFlush();
    h.setFlush(() => flush.promise);
    const consent = h.session.handle({
      command: "agents/consent",
      agentName: AGENT,
      revision: agentsConsentRevision(AGENT, agentDefinition),
    } as never);
    await tick();
    h.session.onFactsChanged();
    await tick();
    const release = h.holdRelease("op1");
    const postsBefore = h.posts.length;
    flush.reject(new Error("disk full"));
    await tick();
    assert.ok(h.published.some(event => event.t === "agents/changed"), "announced before the release settles");
    assert.ok(h.posts.length > postsBefore && h.posts.at(-1) === true, "notice posted before the release settles");
    assert.equal(row(h.session.snapshot().rows, `agent:${AGENT}`)?.status?.tone, "error");
    release.open();
    await consent;
  });
});

describe("agentsSession: the refreshing spinner survives until a terminal state (57 IN-01)", () => {
  it("the agent row spins while the first operation lists, and stops once the start settles", async () => {
    const h = createHarness();
    const start = h.holdStart();
    const expand = h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    await tick();
    assert.deepEqual(h.started, ["op1"]);
    assert.equal(
      row(h.session.snapshot().rows, `agent:${AGENT}`)?.spinner,
      true,
      "the first (pre-spawn) notification must not clear the spinner",
    );
    start.open();
    await expand;
    assert.equal(row(h.session.snapshot().rows, `agent:${AGENT}`)?.spinner, undefined, "settled start clears it");
  });
});

describe("agentsSession: a cold agent asks for permission, and the grant probes once", () => {
  it("an unconsented cold agent shows the consent block, and granting starts exactly one listing", async () => {
    const h = createHarness({ consented: false, caps: null });
    const agentDefinition = h.catalog[0]!.agentDefinition;
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    assert.deepEqual(h.started, [], "nothing is spawned before consent");
    const consentRow = row(h.session.snapshot().rows, `agent:${AGENT}:consent`);
    assert.equal(consentRow?.confirm?.kind, "consent", "the permission block is offered");
    await h.session.handle({
      command: "agents/consent",
      agentName: AGENT,
      revision: agentsConsentRevision(AGENT, agentDefinition),
    } as never);
    await tick();
    assert.deepEqual(h.started, ["op1"], "the grant probes the expanded cold agent once");
  });

  it("a plain expand of a consented cold agent still spawns nothing", async () => {
    const h = createHarness({ caps: null });
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    await tick();
    assert.deepEqual(h.started, []);
  });
});

describe("agentsSession: openTarget uses the shared pre-flight and VS Code label", () => {
  it("builds the label from the local history entry and refuses revoked consent", async () => {
    const h = createHarness({ caps: localCaps, entries: [localEntry("s1")] });
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    assert.deepEqual(h.session.openTarget(AGENT, CWD, "s1"), {
      kind: "open",
      via: "load",
      label: "Saved s1 · project",
      alreadyOpen: false,
    });

    const revoked = createHarness({ consented: false, caps: localCaps, entries: [localEntry("s1")] });
    await revoked.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    assert.deepEqual(revoked.session.openTarget(AGENT, CWD, "s1"), {
      kind: "refuse",
      reason: "consent-revoked",
      entry: revoked.catalog[0],
    });
  });
});
