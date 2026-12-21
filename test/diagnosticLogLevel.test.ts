// Explicit severity mapping for the shared diagnostic(kind, message) sinks.
// Integrity anomalies are warn or worse; unannounced traces are debug.

import assert from "node:assert/strict";
import { diagnosticLogLevel, type ChatDiagnosticKind } from "../src/subagents/diagnostic.js";

describe("diagnosticLogLevel mapping", () => {
  it("maps integrity anomalies at warn or above and unannounced traces at debug", () => {
    const expected: Record<ChatDiagnosticKind, string> = {
      crash: "warn",
      "cleanup failure": "error",
      stderr: "debug",
      "malformed-association": "warn",
      "invalid-directory": "warn",
      "unknown-participant": "warn",
      "inconsistent-participants": "warn",
      "unannounced-session-update": "debug",
      "unannounced-directed-message": "debug",
    };
    for (const [kind, level] of Object.entries(expected)) {
      assert.equal(diagnosticLogLevel(kind as ChatDiagnosticKind), level, kind);
    }
    for (const kind of ["unknown-participant", "inconsistent-participants"] as const) {
      assert.ok(
        ["error", "warn"].includes(diagnosticLogLevel(kind)),
        `${kind} must be warn or more severe`,
      );
    }
  });
});
