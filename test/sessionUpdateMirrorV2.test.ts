// V3: the generated v2 mirror parses every raw v2 fixture, keeps the
// extensibility catch-all semantics, rejects malformed known variants, and is
// reproducible. The header pin proves it was generated from the installed SDK
// (same TESTED_SDK_INTEGRITY as the v1 mirror and test/sdkPin.ts).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { sessionUpdateMirror } from "../src/protocol/v2/sessionUpdateMirror.js";
import { v2SessionUpdateParser } from "../src/protocol/v2/sessionUpdateParser.js";

const ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES = path.join(ROOT, "test", "fixtures", "protocol", "v2");
const MIRROR = path.join(ROOT, "src", "protocol", "v2", "sessionUpdateMirror.ts");

const fixtures = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => ({
    name,
    update: JSON.parse(readFileSync(path.join(FIXTURES, name), "utf8")) as Record<string, unknown>,
  }));

describe("v2 sessionUpdateMirror", () => {
  it("has at least one fixture per fixture family", () => {
    assert.ok(fixtures.length >= 30, `expected the v2 fixture set, found ${fixtures.length}`);
    for (const expected of [
      "agent-message.json", "state-idle.json", "tool-call-update.json", "tool-diff-modify.json",
      "plan-update-items.json", "terminal-update.json", "available-commands.json",
      "config-option-update.json", "usage-update.json", "notice.json", "unknown-variant.json",
    ]) {
      assert.ok(fixtures.some((f) => f.name === expected), `missing fixture ${expected}`);
    }
  });

  it("parses every fixture through the mirror and the notification parser", () => {
    for (const { name, update } of fixtures) {
      const parsed = sessionUpdateMirror.safeParse(update);
      assert.ok(parsed.success, `${name}: ${parsed.success ? "" : parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message).join("; ")}`);
      const frame = v2SessionUpdateParser.parse({ sessionId: "sess_fixture", update });
      assert.equal(frame.sessionId, "sess_fixture");
      assert.deepEqual(frame.update, parsed.data, `${name}: parser and mirror disagree`);
    }
  });

  it("keeps a custom variant's raw payload (extensibility catch-all)", () => {
    const update = fixtures.find((f) => f.name === "unknown-variant.json")!.update;
    const parsed = sessionUpdateMirror.parse(update) as Record<string, unknown>;
    assert.equal(parsed.sessionUpdate, "_com.example/widget");
    assert.equal(parsed.widgetId, "w1");
    assert.deepEqual(parsed.payload, { nested: true });
  });

  it("rejects a known tag whose payload does not match its variant", () => {
    const malformed = [
      { sessionUpdate: "agent_message" }, // messageId required
      { sessionUpdate: "user_message_chunk", messageId: "m" }, // content required
      { sessionUpdate: "tool_call_update", toolCallId: 4 },
      { sessionUpdate: "state_update", state: 4 },
      { sessionUpdate: "available_commands_update" },
      { sessionUpdate: "terminal_output_chunk", terminalId: "t", data: 7 },
    ];
    for (const update of malformed) {
      assert.equal(sessionUpdateMirror.safeParse(update).success, false, JSON.stringify(update));
    }
  });

  it("rejects a known tag whose value names a known variant but misses its shape", () => {
    // The catch-all must not swallow a malformed known discriminator.
    const result = sessionUpdateMirror.safeParse({ sessionUpdate: "agent_message", content: [] });
    assert.equal(result.success, false);
    if (result.success) return;
    assert.ok(result.error.issues.some((issue) => issue.path.includes("sessionUpdate")));
  });

  it("is deterministic and the committed v2 mirror is current", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "acpv2-mirror-"));
    try {
      const first = path.join(tmp, "first.ts");
      const second = path.join(tmp, "second.ts");
      const script = path.join(ROOT, "scripts", "generateSessionUpdateMirror.mjs");
      execFileSync(process.execPath, [script, "--version", "2", "--out", first], { cwd: ROOT });
      execFileSync(process.execPath, [script, "--version", "2", "--out", second], { cwd: ROOT });
      const one = readFileSync(first, "utf8");
      assert.equal(one, readFileSync(second, "utf8"), "two generator runs must be byte-identical");
      assert.equal(one, readFileSync(MIRROR, "utf8"), "regenerate src/protocol/v2/sessionUpdateMirror.ts");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
