import assert from "node:assert/strict";
import { createCloneTickets } from "../src/server/cloneTickets.js";

const TICKET = /^[A-Za-z0-9_-]{43}$/;

type Payload = { draft: string; forms: { id: string }[] };

function trackedSource(tabId: string) {
  const events: ("cloned" | "expired" | "failed")[] = [];
  return { tabId, events, notify(event: "cloned" | "expired" | "failed") { events.push(event); } };
}

function clock(start = 1_000) {
  let at = start;
  return {
    now: () => at,
    set: (value: number) => { at = value; },
    advance: (ms: number) => { at += ms; },
  };
}

describe("48-07 clone tickets — one-use, source-bound authority", () => {
  it("mints 32 random bytes as 43 base64url characters expiring one TTL later", () => {
    const ticks = clock();
    const store = createCloneTickets<Payload>({ now: ticks.now, ttlMs: 500 });
    const source = trackedSource("tab-a");
    const minted = store.mint(source, "p1", { draft: "unsent", forms: [] });
    assert.match(minted.ticket, TICKET);
    assert.equal(minted.expiresAt, 1_500);
    const second = store.mint(source, "p1", { draft: "other", forms: [] });
    assert.match(second.ticket, TICKET);
    assert.notEqual(second.ticket, minted.ticket);
    store.dispose();
  });

  it("consumes once, returning a copied frozen payload and notifying the source once", () => {
    const store = createCloneTickets<Payload>();
    const source = trackedSource("tab-a");
    const payload = { draft: "unsent", forms: [{ id: "form-1" }] };
    const { ticket } = store.mint(source, "p1", payload);
    const outcome = store.consume(ticket, { boundProjectId: undefined });
    assert.ok(outcome.ok);
    assert.equal(outcome.projectId, "p1");
    assert.equal(outcome.sourceTabId, "tab-a");
    assert.deepEqual(outcome.payload, payload);
    assert.notEqual(outcome.payload, payload);
    assert.notEqual(outcome.payload.forms, payload.forms);
    assert.equal(Object.isFrozen(outcome.payload), true);
    // WR-06: consuming is not success — the caller notifies once it applied.
    assert.deepEqual(source.events, [], "no source notification before the clone is applied");
    outcome.notify("cloned");
    assert.deepEqual(source.events, ["cloned"]);
    assert.deepEqual(store.consume(ticket, { boundProjectId: undefined }), { ok: false, reason: "used" });
    assert.deepEqual(source.events, ["cloned"], "a replay notifies nothing");
    store.dispose();
  });

  it("refuses expired, unknown and malformed tickets as distinct reasons", () => {
    const ticks = clock();
    const store = createCloneTickets<Payload>({ now: ticks.now, ttlMs: 500 });
    const source = trackedSource("tab-a");
    const expired = store.mint(source, "p1", { draft: "", forms: [] }).ticket;
    ticks.set(1_501);
    assert.deepEqual(store.consume(expired, { boundProjectId: undefined }), { ok: false, reason: "expired" });
    assert.deepEqual(store.consume(expired, { boundProjectId: undefined }), { ok: false, reason: "expired" });

    assert.deepEqual(store.consume("A".repeat(43), { boundProjectId: undefined }), { ok: false, reason: "foreign" });
    assert.deepEqual(store.consume("A".repeat(42), { boundProjectId: undefined }), { ok: false, reason: "foreign" });
    assert.deepEqual(store.consume(`${"A".repeat(42)}+`, { boundProjectId: undefined }), { ok: false, reason: "foreign" });

    const live = store.mint(source, "p1", { draft: "kept", forms: [] }).ticket;
    const tampered = (live[0] === "A" ? "B" : "A") + live.slice(1);
    assert.deepEqual(store.consume(tampered, { boundProjectId: undefined }), { ok: false, reason: "foreign" });
    const outcome = store.consume(live, { boundProjectId: undefined });
    assert.ok(outcome.ok);
    assert.equal(outcome.payload.draft, "kept");
    store.dispose();
  });

  it("burns a ticket presented from another project without leaking its payload", () => {
    const store = createCloneTickets<Payload>();
    const source = trackedSource("tab-a");
    const foreign = store.mint(source, "p1", { draft: "private", forms: [] }).ticket;
    assert.deepEqual(store.consume(foreign, { boundProjectId: "p2" }), { ok: false, reason: "foreign" });
    assert.deepEqual(source.events, []);
    assert.deepEqual(store.consume(foreign, { boundProjectId: undefined }), { ok: false, reason: "used" });

    const own = store.mint(source, "p1", { draft: "mine", forms: [] }).ticket;
    const outcome = store.consume(own, { boundProjectId: "p1" });
    assert.ok(outcome.ok);
    assert.equal(outcome.payload.draft, "mine");
    store.dispose();
  });
});

function fakeTimers() {
  const handles: { fn: () => void; ms: number; cleared: boolean }[] = [];
  return {
    handles,
    setTimer: (fn: () => void, ms: number) => {
      const handle = { fn, ms, cleared: false };
      handles.push(handle);
      return handle;
    },
    clearTimer: (handle: unknown) => {
      (handle as { cleared: boolean }).cleared = true;
    },
    fire: (index: number) => { handles[index].fn(); },
  };
}

describe("48-07 clone tickets — bounded lifetime and source release", () => {
  it("expires an unconsumed ticket, notifying its source once", () => {
    const ticks = clock();
    const timers = fakeTimers();
    const store = createCloneTickets<Payload>({ now: ticks.now, ttlMs: 500, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    const source = trackedSource("tab-a");
    const { ticket } = store.mint(source, "p1", { draft: "unsent", forms: [] });
    assert.equal(timers.handles.length, 1);
    assert.equal(timers.handles[0].ms, 500);
    ticks.advance(500);
    timers.fire(0);
    assert.deepEqual(source.events, ["expired"]);
    assert.deepEqual(store.consume(ticket, { boundProjectId: undefined }), { ok: false, reason: "expired" });
    assert.deepEqual(source.events, ["expired"]);
    store.dispose();
  });

  it("revokes a closed source's tickets silently and leaves other sources alone", () => {
    const timers = fakeTimers();
    const store = createCloneTickets<Payload>({ setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    const a = trackedSource("tab-a");
    const b = trackedSource("tab-b");
    const aTicket = store.mint(a, "p1", { draft: "a", forms: [] }).ticket;
    const bTicket = store.mint(b, "p1", { draft: "b", forms: [] }).ticket;
    store.revokeSource("tab-a");
    assert.deepEqual(store.consume(aTicket, { boundProjectId: undefined }), { ok: false, reason: "expired" });
    assert.deepEqual(a.events, []);
    const kept = store.consume(bTicket, { boundProjectId: undefined });
    assert.ok(kept.ok);
    assert.equal(kept.payload.draft, "b");
    store.dispose();
  });

  it("keeps at most four live tickets per source, revoking the oldest", () => {
    const ticks = clock();
    const timers = fakeTimers();
    const store = createCloneTickets<Payload>({ now: ticks.now, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    const source = trackedSource("tab-a");
    const minted: string[] = [];
    for (let index = 0; index < 5; index++) {
      ticks.advance(1);
      minted.push(store.mint(source, "p1", { draft: `d${index}`, forms: [] }).ticket);
    }
    assert.deepEqual(store.consume(minted[0], { boundProjectId: undefined }), { ok: false, reason: "expired" });
    for (const ticket of minted.slice(1)) {
      const outcome = store.consume(ticket, { boundProjectId: undefined });
      assert.ok(outcome.ok);
    }
    store.dispose();
  });

  it("clears the expiry timer when a ticket is consumed", () => {
    const timers = fakeTimers();
    const store = createCloneTickets<Payload>({ setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    const source = trackedSource("tab-a");
    const { ticket } = store.mint(source, "p1", { draft: "unsent", forms: [] });
    assert.equal(timers.handles.length, 1);
    assert.ok(store.consume(ticket, { boundProjectId: undefined }).ok);
    assert.equal(timers.handles[0].cleared, true);
    timers.fire(0);
    assert.deepEqual(source.events, [], "a consumed ticket's timer notifies nothing");
    assert.deepEqual(store.consume(ticket, { boundProjectId: undefined }), { ok: false, reason: "used" });
    store.dispose();
  });

  it("drops tombstones once the original expiry window has passed", () => {
    const ticks = clock();
    const store = createCloneTickets<Payload>({ now: ticks.now, ttlMs: 100 });
    const source = trackedSource("tab-a");
    const { ticket } = store.mint(source, "p1", { draft: "unsent", forms: [] });
    assert.ok(store.consume(ticket, { boundProjectId: undefined }).ok);
    assert.deepEqual(store.consume(ticket, { boundProjectId: undefined }), { ok: false, reason: "used" });
    ticks.set(1_201);
    store.mint(trackedSource("tab-b"), "p1", { draft: "other", forms: [] });
    assert.deepEqual(store.consume(ticket, { boundProjectId: undefined }), { ok: false, reason: "foreign" });
    store.dispose();
  });

  it("dispose clears every pending expiry timer", () => {
    const timers = fakeTimers();
    const store = createCloneTickets<Payload>({ setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    const source = trackedSource("tab-a");
    store.mint(source, "p1", { draft: "a", forms: [] });
    store.mint(source, "p1", { draft: "b", forms: [] });
    assert.equal(timers.handles.length, 2);
    store.dispose();
    assert.deepEqual(timers.handles.map(handle => handle.cleared), [true, true]);
    for (const handle of timers.handles) handle.fn();
    assert.deepEqual(source.events, []);
  });
});
