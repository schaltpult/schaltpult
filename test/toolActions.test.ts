// 06.2-23 (R02/R07) Task 2: host tool-action adapter tests. Bounded ids and
// authoritative captured items go in; read-only location/diff/clipboard ports
// and explicit results come out. No permission settlement, no RPC.

import assert from "node:assert/strict";
import { createToolActions } from "../src/host/toolActions.js";
import type { ToolItem } from "../src/timeline/types.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";

function makePorts(opts?: {
  resolvePath?: (path: string, cwd: string) => string | undefined;
  openLocation?: (path: string, line?: number) => Promise<void>;
  openDiff?: (title: string, oldText: string | null, newText: string) => Promise<void>;
  copyText?: (text: string) => Promise<void>;
}) {
  const recorded = createRecordingLog();
  const opened: { path: string; line?: number }[] = [];
  const diffs: { title: string; oldText: string | null; newText: string }[] = [];
  const copies: string[] = [];
  const openLocation =
    opts && "openLocation" in opts
      ? opts.openLocation
      : async (path: string, line?: number) => {
          opened.push({ path, line });
        };
  const openDiff =
    opts && "openDiff" in opts
      ? opts.openDiff
      : async (title: string, oldText: string | null, newText: string) => {
          diffs.push({ title, oldText, newText });
        };
  const copyText =
    opts && "copyText" in opts
      ? opts.copyText
      : async (text: string) => {
          copies.push(text);
        };
  const actions = createToolActions({
    resolvePath:
      opts?.resolvePath ??
      ((path: string) => (path.trim() === "" ? undefined : path)),
    openLocation,
    openDiff,
    copyText,
    log: recorded.log,
  });
  return { actions, recorded, opened, diffs, copies };
}

describe("06.2-23 R02/R07 toolActions — openLocation", () => {
  it("opens the host-resolved path from the captured location", async () => {
    const t = makePorts();
    const out = await t.actions.openLocation({
      chatId: "c1",
      key: "tc1",
      locationIndex: 0,
      location: { path: "rel.ts", line: 4 },
      cwd: "/w",
    });
    assert.deepEqual(out, { status: "opened", path: "rel.ts" });
    assert.deepEqual(t.opened, [{ path: "rel.ts", line: 4 }]);
  });

  it("a missing stored location fails with an explicit notice, never a throw", async () => {
    const t = makePorts();
    const out = await t.actions.openLocation({
      chatId: "c1",
      key: "tc1",
      locationIndex: 7,
      location: undefined,
      cwd: "/w",
    });
    assert.deepEqual(out, {
      status: "failed",
      path: "(unknown)",
      reason: "location is not stored",
    });
    assert.equal(t.opened.length, 0);
  });

  it("a session without cwd cannot resolve relative agent paths", async () => {
    const t = makePorts();
    const out = await t.actions.openLocation({
      chatId: "c1",
      key: "tc1",
      locationIndex: 0,
      location: { path: "rel.ts" },
      cwd: undefined,
    });
    assert.ok(
      out.status === "failed" &&
        out.path === "rel.ts" &&
        out.reason === "session cwd unavailable",
    );
  });

  it("an unusable path fails with the resolved-unusable reason", async () => {
    const t = makePorts({
      resolvePath: () => undefined,
    });
    const out = await t.actions.openLocation({
      chatId: "c1",
      key: "tc1",
      locationIndex: 0,
      location: { path: "  " },
      cwd: "/w",
    });
    assert.ok(out.status === "failed" && out.reason === "path is empty or unusable");
  });

  it("a missing adapter is an explicit failure, not a silent no-op", async () => {
    const t = makePorts({ openLocation: undefined });
    const out = await t.actions.openLocation({
      chatId: "c1",
      key: "tc1",
      locationIndex: 0,
      location: { path: "a.ts" },
      cwd: "/w",
    });
    assert.ok(
      out.status === "failed" && out.reason === "no openLocation adapter configured",
    );
  });

  it("opener failures surface the error message", async () => {
    const t = makePorts({
      openLocation: async () => {
        throw new Error("editor exploded");
      },
    });
    const out = await t.actions.openLocation({
      chatId: "c1",
      key: "tc1",
      locationIndex: 0,
      location: { path: "a.ts" },
      cwd: "/w",
    });
    assert.ok(out.status === "failed" && out.reason === "editor exploded");
  });
});

describe("06.2-23 R02/R07 toolActions — reviewDiff / copyRaw", () => {
  const item: ToolItem = {
    type: "tool",
    toolCallId: "tc1",
    diffs: [
      { path: "a.ts", oldText: "x", newText: "y" },
      { path: "b.ts", oldTruncated: true, oldText: "xx", newText: "y" },
    ],
    rawInput: "in",
    rawOutput: "out",
  } as unknown as ToolItem;

  it("opens the captured, untruncated diff text read-only", async () => {
    const t = makePorts();
    const out = await t.actions.reviewDiff(item, 0);
    assert.equal(out.status, "opened");
    assert.deepEqual(t.diffs, [{ title: "a.ts (agent edit)", oldText: "x", newText: "y" }]);
  });

  it("uses the file basename and provenance as the diff tab title", async () => {
    const t = makePorts();
    const nested = {
      ...item,
      diffs: [{ path: "/x/y/client.ts", oldText: "old", newText: "new" }],
    } as unknown as ToolItem;
    const out = await t.actions.reviewDiff(nested, 0);
    assert.equal(out.status, "opened");
    assert.deepEqual(t.diffs, [{ title: "client.ts (agent edit)", oldText: "old", newText: "new" }]);
  });

  it("truncated or missing diffs are ignored with a log line", async () => {
    const t = makePorts();
    assert.equal((await t.actions.reviewDiff(item, 1)).status, "ignored");
    assert.equal((await t.actions.reviewDiff(item, 9)).status, "ignored");
    assert.equal(t.diffs.length, 0);
    assert.ok(
      t.recorded.entries.some((entry) => entry.level === "warn" && entry.line.includes("missing or truncated")),
      "ignored review diffs are logged at warn level",
    );
  });

  it("copy raw serves the captured (already-capped) content", async () => {
    const t = makePorts();
    assert.equal((await t.actions.copyRaw(item, "input")).status, "copied");
    assert.equal((await t.actions.copyRaw(item, "output")).status, "copied");
    assert.deepEqual(t.copies, ["in", "out"]);
  });

  it("refuses a truncated raw field without copying its partial text", async () => {
    const t = makePorts();
    const truncatedInput = { ...item, rawInputTruncated: true } as ToolItem;
    const truncatedOutput = { ...item, rawOutput: undefined, rawOutputTruncated: true } as ToolItem;
    assert.equal((await t.actions.copyRaw(truncatedInput, "input")).status, "ignored");
    assert.equal((await t.actions.copyRaw(truncatedOutput, "output")).status, "ignored");
    assert.deepEqual(t.copies, [], "no truncated text reaches the clipboard");
    assert.ok(t.recorded.entries.some((entry) => entry.level === "warn" && entry.line.includes("truncated")));
  });

  it("missing raw text and missing adapters are explicit no-ops", async () => {
    const t = makePorts({ copyText: undefined, openDiff: undefined });
    const bare = { type: "tool", toolCallId: "tc2" } as unknown as ToolItem;
    assert.equal((await t.actions.copyRaw(bare, "input")).status, "missing");
    assert.equal((await t.actions.copyRaw(item, "input")).status, "no-adapter");
    assert.equal((await t.actions.reviewDiff(item, 0)).status, "no-adapter");
  });

  it("adapter rejections become explicit failed outcomes", async () => {
    const t = makePorts({
      openDiff: () => Promise.reject(new Error("diff exploded")),
      copyText: () => Promise.reject(new Error("clipboard locked")),
    });
    const diff = await t.actions.reviewDiff(item, 0);
    assert.ok(diff.status === "failed" && diff.reason === "diff exploded");
    const copy = await t.actions.copyRaw(item, "input");
    assert.ok(copy.status === "failed" && copy.reason === "clipboard locked");
  });
});
