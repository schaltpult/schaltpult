// Extracted from ./historyCommands.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57-03 Task 3: the shared Copy Session ID path must report a rejected
// clipboard write as a typed failure instead of failing silently.
// 4G: every history-command refusal is a catalog `Failure`; the command
// boundary turns it into the bar entry (or the native notification).

import assert from "node:assert/strict";
import { copySessionId } from "../src/host/historyCommands.js";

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

  it("a rejected clipboard write becomes a reported copy-failed outcome", async () => {
    const { calls, deps: d } = deps({ copy: async () => { throw new Error("denied"); } });
    assert.deepEqual(await copySessionId(ROW, d), {
      ok: false,
      failure: { code: "history.copy-failed", cause: new Error("denied") },
    });
    assert.deepEqual(calls.copied, ["session-1"]);
  });
});
