// 56-09 (SUB-11/SUB-12, UI-SPEC §13.4): the pure host sentence composer for
// the browser's child-recovery carrier. Every sentence is literal and is
// printed verbatim by the renderer; the composer owns the failed-restore
// parenthesis and the bounds that keep host-supplied text bounded.
import assert from "node:assert/strict";
import { CHILD_RECOVERY_COPY_BOUNDS, composeChildRecovery } from "../src/host/childRecoveryCopy.js";
import type { ChildRecoveryKind } from "../src/wire/protocol.js";

describe("child recovery copy", () => {
  it("returns the exact staging sentence", () => {
    assert.equal(
      composeChildRecovery({ kind: "staging" }),
      "Restoring this conversation. This subagent's current work is not confirmed.",
    );
  });

  it("returns the exact request-only sentence", () => {
    assert.equal(
      composeChildRecovery({ kind: "request-only" }),
      "This request is still available, but this subagent's earlier work was not restored. Answer it here or open an ancestor.",
    );
  });

  it("returns the exact unreachable sentence", () => {
    assert.equal(
      composeChildRecovery({ kind: "unreachable" }),
      "This subagent view cannot be shown. Open an ancestor to continue.",
    );
  });

  it("returns the exact unavailable sentence", () => {
    assert.equal(
      composeChildRecovery({ kind: "unavailable" }),
      "This subagent's transcript is unavailable.",
    );
  });

  it("returns the empty string for none so the renderer clears and hides the banner", () => {
    assert.equal(composeChildRecovery({ kind: "none" }), "");
  });

  it("composes the failed sentence with reason, source and timestamp", () => {
    assert.equal(
      composeChildRecovery({ kind: "failed", reason: "The conversation could not be restored", source: "agent", timestamp: "12:00" }),
      "The conversation could not be restored (agent, 12:00). This subagent view is read-only.",
    );
  });

  it("shows only the supplied parts of the failed parenthesis", () => {
    assert.equal(
      composeChildRecovery({ kind: "failed", reason: "The conversation could not be restored", source: "agent" }),
      "The conversation could not be restored (agent). This subagent view is read-only.",
    );
    assert.equal(
      composeChildRecovery({ kind: "failed", reason: "The conversation could not be restored", timestamp: "12:00" }),
      "The conversation could not be restored (12:00). This subagent view is read-only.",
    );
    assert.equal(
      composeChildRecovery({ kind: "failed", reason: "The conversation could not be restored" }),
      "The conversation could not be restored. This subagent view is read-only.",
    );
  });

  it("truncates an over-long reason to the bounded length", () => {
    const text = composeChildRecovery({ kind: "failed", reason: "x".repeat(CHILD_RECOVERY_COPY_BOUNDS.reason + 50) });
    assert.equal(text.slice(0, text.indexOf(". This subagent view")), "x".repeat(CHILD_RECOVERY_COPY_BOUNDS.reason));
  });

  it("strips control characters and collapses whitespace in host text", () => {
    const text = composeChildRecovery({
      kind: "failed",
      reason: "The conversation\n\tcould not\u0000be restored",
      source: "agent\n",
      timestamp: "12:00\u0007",
    });
    assert.equal(text, "The conversation could not be restored (agent, 12:00). This subagent view is read-only.");
    assert.ok(!/[\u0000-\u001f]/.test(text), "no control character reaches the banner");
  });

  it("bounds the source and timestamp the same way", () => {
    const text = composeChildRecovery({
      kind: "failed",
      reason: "Restore failed",
      source: "s".repeat(CHILD_RECOVERY_COPY_BOUNDS.source + 10),
      timestamp: "t".repeat(CHILD_RECOVERY_COPY_BOUNDS.timestamp + 10),
    });
    assert.ok(text.includes(`(${"s".repeat(CHILD_RECOVERY_COPY_BOUNDS.source)}, ${"t".repeat(CHILD_RECOVERY_COPY_BOUNDS.timestamp)})`));
  });

  it("offers one kind per literal sentence and never an empty fixed copy except none", () => {
    const kinds: Exclude<ChildRecoveryKind, "failed" | "none">[] = ["staging", "request-only", "retired", "unreachable", "unavailable"];
    for (const kind of kinds) {
      const text = composeChildRecovery({ kind });
      assert.notEqual(text, "", kind);
      assert.ok(!text.includes("!"), `${kind} carries no exclamation mark`);
      assert.ok(!text.includes("\n"), `${kind} is one line`);
    }
  });
});
