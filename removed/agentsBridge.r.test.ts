// Extracted from ./agentsBridge.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57-08 (HIST-07, T-57-29): the browser Agents bridge consumes exactly one
// intent — a copy with a full row identity — and reports its observed outcome
// back to the host. Every other intent is forwarded unchanged, and a missing,
// rejected or thrown clipboard never becomes a success claim.
import assert from "node:assert/strict";
import { createAgentsBridge } from "../src/webapp/agentsBridge.js";
import type { AgentsIntent } from "../src/agentsView/contract.js";
import type { CopyOutcome } from "../src/webapp/browserActions.js";

type Posted = Record<string, unknown>;

function bridgeWith(write: (text: string) => Promise<CopyOutcome>) {
  const posts: Posted[] = [];
  const calls: string[] = [];
  const bridge = createAgentsBridge({
    post: message => { posts.push(message); },
    actions: { copyText: text => { calls.push(text); return write(text); } },
  });
  return { bridge, posts, calls };
}

const COPY: Extract<AgentsIntent, { command: "agents/copy-session-id" }> = {
  command: "agents/copy-session-id",
  sessionId: "session-1",
  agentName: "smoke",
  cwd: "/work/project",
};

describe("agentsBridge: clipboard result routing (57-08)", () => {

  it("posts copy-failed when the clipboard reports a rejected write", async () => {
    const { bridge, posts } = bridgeWith(async () => "copy-failed");
    await bridge.route(COPY);
    assert.deepEqual(posts, [{
      command: "agents/copy-result",
      agentName: "smoke",
      cwd: "/work/project",
      sessionId: "session-1",
      outcome: "copy-failed",
    }]);
  });
});
