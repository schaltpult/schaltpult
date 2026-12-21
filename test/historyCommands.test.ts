// 57-03 Task 3: the shared Copy Session ID path must report a rejected
// clipboard write as a typed failure instead of failing silently.
// 4G: every history-command refusal is a catalog `Failure`; the command
// boundary turns it into the bar entry (or the native notification).

import assert from "node:assert/strict";
import { copySessionId, forgetSession, loadMoreSessions } from "../src/host/historyCommands.js";

const ROW = {
  contextValue: "acpSession.local",
  agentName: "claude",
  cwd: "/ws",
  sessionId: "session-1",
  label: "Fix build",
};

function deps(overrides: {
  copy?: (text: string) => void | PromiseLike<void>;
} = {}) {
  const calls = { copied: [] as string[] };
  return {
    calls,
    deps: {
      copy: (text: string) => {
        calls.copied.push(text);
        return overrides.copy?.(text);
      },
    },
  };
}

describe("copySessionId outcome (57-03)", () => {
  it("refuses a non-session row without touching the clipboard", async () => {
    for (const input of [undefined, null, {}, { sessionId: 5 }, { contextValue: "acpHint", sessionId: "s1" }]) {
      const { calls, deps: d } = deps();
      assert.deepEqual(await copySessionId(input, d), {
        ok: false,
        failure: { code: "history.copy-needs-row" },
      });
      assert.deepEqual(calls.copied, []);
    }
  });

  it("a resolved clipboard write is silent success", async () => {
    const { calls, deps: d } = deps({ copy: async () => undefined });
    assert.deepEqual(await copySessionId(ROW, d), { ok: true, reason: "applied" });
    assert.deepEqual(calls.copied, ["session-1"]);
  });

  it("a synchronous clipboard throw is caught the same way and never rejects the caller", async () => {
    const { calls, deps: d } = deps({ copy: () => { throw new Error("no api"); } });
    const outcome = await copySessionId(ROW, d);
    assert.equal(outcome.ok, false);
    assert.equal(!outcome.ok && "failure" in outcome ? outcome.failure.code : undefined, "history.copy-failed");
    assert.deepEqual(calls.copied, ["session-1"]);
  });
});

describe("history command refusals are catalog failures (4G)", () => {
  const entry = { sessionId: "session-1", title: "Fix build" };

  function forgetDeps(answer: boolean, options: { entryFound?: boolean } = {}) {
    const calls = { confirmed: [] as string[], forgotten: 0 };
    return {
      calls,
      deps: {
        entriesFor: () => (options.entryFound === false ? [] : [entry]),
        labelOf: () => "Fix build",
        confirm: async (text: string, label: string, opts?: { cancelLabel?: string }) => {
          calls.confirmed.push(`${label}/${opts?.cancelLabel ?? "-"}:${text}`);
          return answer;
        },
        forget: () => { calls.forgotten += 1; },
        applied: () => {},
      },
    };
  }

  it("a live row is refused with its own code and never reaches the confirmation", async () => {
    const { calls, deps: d } = forgetDeps(true);
    assert.deepEqual(await forgetSession({ ...ROW, contextValue: "acpSession.live" }, d), {
      ok: false,
      failure: { code: "history.forget-live" },
    });
    assert.deepEqual(calls.confirmed, []);
    assert.equal(calls.forgotten, 0);
  });

  it("a malformed row is refused with the row-requirement code", async () => {
    const { deps: d } = forgetDeps(true);
    assert.deepEqual(await forgetSession({ sessionId: 5 }, d), {
      ok: false,
      failure: { code: "history.forget-needs-row" },
    });
  });

  it("a row whose entry is gone is stale, not cancelled and not applied", async () => {
    const { calls, deps: d } = forgetDeps(true, { entryFound: false });
    assert.deepEqual(await forgetSession(ROW, d), {
      ok: false,
      failure: { code: "history.forget-stale" },
    });
    assert.deepEqual(calls.confirmed, []);
    assert.equal(calls.forgotten, 0);
  });

  it("the confirmation asks with the Forget/Cancel buttons; a dismissal is cancelled without a message", async () => {
    const { deps: d } = forgetDeps(false);
    assert.deepEqual(await forgetSession(ROW, d), { ok: false, reason: "cancelled" });
  });

  it("a confirmed forget applies", async () => {
    const { calls, deps: d } = forgetDeps(true);
    assert.deepEqual(await forgetSession(ROW, d), { ok: true, reason: "applied" });
    assert.deepEqual(calls.confirmed, [
      "Forget/Cancel:Forget 'Fix build' from local history? The agent's own record is not deleted.",
    ]);
    assert.equal(calls.forgotten, 1);
  });

  it("load-more refusals name the row, a previous folder, or a missing listing", () => {
    const base = {
      currentFolder: () => "/ws",
      targetFor: () => ({}),
      loadMore: () => {},
    };
    assert.deepEqual(loadMoreSessions(undefined, base), {
      ok: false,
      failure: { code: "history.load-more-needs-row" },
    });
    assert.deepEqual(loadMoreSessions({ agentName: "claude", cwd: "/old" }, base), {
      ok: false,
      failure: { code: "history.load-more-stale" },
    });
    assert.deepEqual(loadMoreSessions({ agentName: "claude", cwd: "/ws" }, { ...base, targetFor: () => undefined }), {
      ok: false,
      failure: { code: "history.load-more-unavailable" },
    });
    assert.deepEqual(loadMoreSessions({ agentName: "claude", cwd: "/ws" }, base), { ok: true, reason: "applied" });
  });
});
