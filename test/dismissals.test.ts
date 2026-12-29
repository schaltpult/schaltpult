// Messages refactor 3A: dismissal sets and the workspace dismissal store.
import assert from "node:assert/strict";
import {
  DISMISSAL_TTL_MS,
  MAX_DISMISSALS,
  createDismissalSet,
  parseDismissalRecords,
} from "../src/messages/dismissals.js";
import { memoryState } from "./support/memoryState.js";
import {
  MESSAGE_DISMISSALS_STORAGE_KEY,
  MESSAGE_DISMISSALS_VERSION,
  createWorkspaceDismissals,
} from "../src/messages/workspaceDismissals.js";

describe("dismissal sets (3A)", () => {
  it("parseDismissalRecords keeps only well-formed records", () => {
    const good = { key: "k", episode: 0, expiresAt: 10 };
    assert.deepEqual(parseDismissalRecords([good, null, 3, [], { key: "", episode: 0, expiresAt: 1 },
      { key: "k", episode: -1, expiresAt: 1 }, { key: "k", episode: 1.5, expiresAt: 1 },
      { key: "k", episode: 0, expiresAt: Number.NaN }, { key: 4, episode: 0, expiresAt: 1 }]), [good]);
    assert.deepEqual(parseDismissalRecords("nope"), []);
  });

  it("prunes expired records on load and on add, and caps the set", () => {
    let at = 100;
    const set = createDismissalSet({
      now: () => at,
      records: [{ key: "old", episode: 0, expiresAt: 50 }, { key: "live", episode: 0, expiresAt: 500 }],
    });
    assert.deepEqual(set.records().map((r) => r.key), ["live"]);
    for (let i = 0; i < MAX_DISMISSALS + 10; i += 1) set.add(`k${i}`, 0, 1000 + i);
    assert.equal(set.records().length, MAX_DISMISSALS);
    assert.equal(set.has("k0", 0), false, "the soonest to expire went first");
    assert.equal(set.has(`k${MAX_DISMISSALS + 9}`, 0), true);
    at = 100_000;
    assert.deepEqual(set.records(), []);
  });

  it("reports every change to onChange", () => {
    const seen: number[] = [];
    const set = createDismissalSet({ now: () => 0, onChange: (records) => seen.push(records.length) });
    set.add("a", 0, 10);
    set.add("a", 1, 10);
    assert.deepEqual(seen, [1, 2]);
  });
});

describe("workspace dismissal store (3A)", () => {
  it("round-trips through a versioned workspaceState key", async () => {
    const ws = memoryState();
    const first = createWorkspaceDismissals(ws, { now: () => 1000 });
    first.add("turn.stalled:chat:c1", 2, 5000);
    await first.flush();
    assert.deepEqual(ws.get(MESSAGE_DISMISSALS_STORAGE_KEY), {
      version: MESSAGE_DISMISSALS_VERSION,
      dismissals: [{ key: "turn.stalled:chat:c1", episode: 2, expiresAt: 5000 }],
    });
    const second = createWorkspaceDismissals(ws, { now: () => 1000 });
    assert.equal(second.has("turn.stalled:chat:c1", 2), true);
    assert.equal(second.has("turn.stalled:chat:c1", 3), false);
  });

  it("prunes expired records on load and ignores a wrong version or a malformed value", () => {
    const ws = memoryState();
    ws.update(MESSAGE_DISMISSALS_STORAGE_KEY, {
      version: MESSAGE_DISMISSALS_VERSION,
      dismissals: [{ key: "old", episode: 0, expiresAt: 5 }, { key: "live", episode: 0, expiresAt: 5000 }, "junk"],
    });
    assert.deepEqual(createWorkspaceDismissals(ws, { now: () => 1000 }).records().map((r) => r.key), ["live"]);
    ws.update(MESSAGE_DISMISSALS_STORAGE_KEY, { version: 99, dismissals: [{ key: "live", episode: 0, expiresAt: 5000 }] });
    assert.deepEqual(createWorkspaceDismissals(ws).records(), []);
    ws.update(MESSAGE_DISMISSALS_STORAGE_KEY, "not an object");
    assert.deepEqual(createWorkspaceDismissals(ws).records(), []);
  });
});
