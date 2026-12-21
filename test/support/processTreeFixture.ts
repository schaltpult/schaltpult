// Readiness handshake of the process-tree fixture: the fixture prints one line
// of JSON ({ pid, grandchild }) on stdout once its tree is up.
import assert from "node:assert/strict";
import type { Readable } from "node:stream";

/** Reads the fixture's one-line readiness JSON, rejecting on early exit/deadline. */
export function readReadyTree(agent: { child: { stdout: Readable | null } }): Promise<{ pid: number; grandchild: number }> {
  assert.ok(agent.child.stdout);
  const stream = agent.child.stdout;
  return new Promise((resolveTree, reject) => {
    let text = "";
    const timer = setTimeout(() => { detach(); reject(new Error("fixture readiness deadline exceeded")); }, 10000);
    const detach = () => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
    };
    const onData = (bytes: Buffer) => {
      text += bytes.toString("utf8");
      if (!text.includes("\n")) return;
      detach();
      try { resolveTree(JSON.parse(text.slice(0, text.indexOf("\n")))); } catch (error) { reject(error); }
    };
    const onEnd = () => { detach(); reject(new Error("fixture exited before readiness")); };
    stream.on("data", onData);
    stream.once("end", onEnd);
  });
}
