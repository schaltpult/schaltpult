// 49-05: the only module that touches resume storage. It holds opaque resume
// tokens and pending action ids — never draft text, form values or titles
// (D-01/D-12, UI-SPEC §17).

import assert from "node:assert/strict";
import {
  MAX_PENDING_ACTIONS,
  MAX_RESUME_PROJECTS,
  PENDING_ACTIONS_KEY,
  RESUME_KEY,
  forgetPendingAction,
  mintActionId,
  pendingActions,
  readResumeToken,
  rememberPendingAction,
  writeResumeToken,
  type StorageLike,
} from "../src/webapp/resumeToken.js";

const TOKEN = "A".repeat(22);
/** 22 URL-safe chars, distinct per index. */
const tokenFor = (n: number): string => `${"b".repeat(20)}${n.toString(36).padStart(2, "0")}`;

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { raw(): Record<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    raw: () => Object.fromEntries(map),
  };
}

const throwing = (): StorageLike => ({
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
});

describe("49-05 resume tokens — text-free per-project storage", () => {

  it("round-trips one opaque token per project", () => {
    const storage = memoryStorage();
    writeResumeToken(storage, "p1", TOKEN);
    assert.equal(readResumeToken(storage, "p1"), TOKEN);
    assert.equal(readResumeToken(storage, "p2"), undefined);
  });

  it("keeps projects independent and overwrites the same project's token", () => {
    const storage = memoryStorage();
    writeResumeToken(storage, "p1", TOKEN);
    writeResumeToken(storage, "p2", tokenFor(2));
    assert.equal(readResumeToken(storage, "p1"), TOKEN);
    writeResumeToken(storage, "p1", tokenFor(3));
    assert.equal(readResumeToken(storage, "p1"), tokenFor(3));
    assert.equal(readResumeToken(storage, "p2"), tokenFor(2));
  });

  it("evicts the oldest project when the cap is exceeded", () => {
    const storage = memoryStorage();
    for (let i = 0; i < MAX_RESUME_PROJECTS + 1; i += 1) {
      writeResumeToken(storage, `p${i}`, tokenFor(i));
    }
    assert.equal(readResumeToken(storage, "p0"), undefined, "oldest entry evicted");
    assert.equal(readResumeToken(storage, "p1"), tokenFor(1));
    assert.equal(readResumeToken(storage, `p${MAX_RESUME_PROJECTS}`), tokenFor(MAX_RESUME_PROJECTS));
  });

  it("rejects a token that is not exactly 22 URL-safe characters", () => {
    const storage = memoryStorage();
    for (const bad of ["not a token", "short", "c".repeat(23), `${"d".repeat(21)}+`]) {
      writeResumeToken(storage, "p1", bad);
      assert.equal(readResumeToken(storage, "p1"), undefined, `must refuse ${JSON.stringify(bad)}`);
    }
  });

  it("returns undefined for a non-JSON blob, a non-array blob or an invalid entry", () => {
    const nonJson = memoryStorage({ [RESUME_KEY]: "not a token" });
    assert.equal(readResumeToken(nonJson, "p1"), undefined);

    const nonArray = memoryStorage({ [RESUME_KEY]: JSON.stringify({ p1: TOKEN }) });
    assert.equal(readResumeToken(nonArray, "p1"), undefined);

    const invalidEntry = memoryStorage({
      [RESUME_KEY]: JSON.stringify([{ projectId: "p1", token: "not a token" }]),
    });
    assert.equal(readResumeToken(invalidEntry, "p1"), undefined);
  });

  it("treats any storage exception as absent and never throws", () => {
    const storage = throwing();
    assert.equal(readResumeToken(storage, "p1"), undefined);
    assert.doesNotThrow(() => writeResumeToken(storage, "p1", TOKEN));
  });
});

describe("49-05 pending action ids — text-free per-project storage", () => {
  it("returns an empty list for an absent or malformed store", () => {
    assert.deepEqual(pendingActions(memoryStorage(), "p1"), []);
    assert.deepEqual(pendingActions(memoryStorage({ [PENDING_ACTIONS_KEY]: "{" }), "p1"), []);
  });

  it("round-trips a pending action and scopes it to its project", () => {
    const storage = memoryStorage();
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "a1" });
    assert.deepEqual(pendingActions(storage, "p1"), [{ projectId: "p1", chatId: "c1", actionId: "a1" }]);
    assert.deepEqual(pendingActions(storage, "p2"), []);
  });

  it("keeps identical-text submissions distinct by action id", () => {
    const storage = memoryStorage();
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "a1" });
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "a2" });
    assert.deepEqual(
      pendingActions(storage, "p1").map((entry) => entry.actionId),
      ["a1", "a2"],
    );
  });

  it("is idempotent for a repeated action id and forgets by id", () => {
    const storage = memoryStorage();
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "a1" });
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "a1" });
    assert.equal(pendingActions(storage, "p1").length, 1);
    forgetPendingAction(storage, "a1");
    assert.deepEqual(pendingActions(storage, "p1"), []);
  });

  it("rejects an action id outside [A-Za-z0-9_-]", () => {
    const storage = memoryStorage();
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "bad id!" });
    rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "x".repeat(129) });
    assert.deepEqual(pendingActions(storage, "p1"), []);
  });

  it("evicts the oldest action id at the cap", () => {
    const storage = memoryStorage();
    for (let i = 0; i < MAX_PENDING_ACTIONS + 1; i += 1) {
      rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: `a${i}` });
    }
    const ids = pendingActions(storage, "p1").map((entry) => entry.actionId);
    assert.equal(ids.length, MAX_PENDING_ACTIONS);
    assert.equal(ids[0], "a1");
    assert.equal(ids.at(-1), `a${MAX_PENDING_ACTIONS}`);
  });
});

describe("49-05 mintActionId", () => {
  it("mints a URL-safe action id and never repeats", () => {
    const first = mintActionId();
    const second = mintActionId();
    const pattern = /^[A-Za-z0-9_-]{1,128}$/;
    assert.match(first, pattern);
    assert.match(second, pattern);
    assert.notEqual(first, second);
  });
});
