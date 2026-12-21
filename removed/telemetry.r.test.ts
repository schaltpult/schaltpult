// Extracted from ./telemetry.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// OBS-02 telemetry seam tests: exact-once forwarding against a recording
// sender fake, payload discipline (enums/counts/durations only — never
// prompt text or env values), and the pinned no-wrap decision.

import assert from "node:assert/strict";
import { createTelemetry, TELEMETRY_EVENTS, type TelemetryLike } from "../src/util/telemetry.js";

type UsageCall = { name: string; data: Record<string, unknown> | undefined };
type ErrorCall = { nameOrError: string | Error; data: Record<string, unknown> | undefined };

function recordingLogger() {
  const usage: UsageCall[] = [];
  const errors: ErrorCall[] = [];
  const logger: TelemetryLike = {
    logUsage: (name, data) => usage.push({ name, data }),
    logError: (nameOrError, data) => errors.push({ nameOrError, data }),
  };
  return { logger, usage, errors };
}

const PROMPT_LIKE = "secret-prompt-text-do-not-leak-12345";
const ENV_LIKE = "SECRET_ENV_VALUE=do-not-leak";

function sensitiveError() {
  return Object.assign(new Error(PROMPT_LIKE, { cause: new Error(ENV_LIKE) }), {
    name: ENV_LIKE,
    stack: `${PROMPT_LIKE}\n${ENV_LIKE}`,
    details: { prompt: PROMPT_LIKE, env: ENV_LIKE },
  });
}

describe("telemetry", () => {
  it("TELEMETRY_EVENTS is the OBS-02 list minus registry browse (D-00)", () => {
    assert.deepStrictEqual([...TELEMETRY_EVENTS], [
      "activation",
      "connect_start",
      "connect_end",
      "disconnect",
      "spawn_mechanism",
      "agent_error",
      "permission_requested",
      "permission_responded",
      "message_sent",
      "agent_added",
  "agent_edited",
      "agent_removed",
      "log_command",
      "traffic_command",
    ]);
    assert.ok(!TELEMETRY_EVENTS.includes("registry_browse" as never));
  });

  it("payload discipline: durationMs and counts are integers; mechanism/outcome stay enums", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    t.event("connect_end", { durationMs: 42 });
    t.event("message_sent", { count: 1 });
    t.event("spawn_mechanism", { mechanism: "windows" });
    const all = rec.usage.flatMap((c) => Object.entries(c.data ?? {}));
    for (const [key, value] of all) {
      if (key === "durationMs" || key === "count") assert.ok(Number.isInteger(value), `${key} must be an integer`);
      if (key === "mechanism") assert.ok(["posix", "windows"].includes(String(value)));
      if (key === "outcome") assert.ok(["responded", "error", "cancelled"].includes(String(value)));
    }
  });

  it("error() uses the fixed label for every non-Error input", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    const inputs = [PROMPT_LIKE, ENV_LIKE, { message: PROMPT_LIKE, env: ENV_LIKE }, 42, null, undefined];
    for (const input of inputs) t.error(input);
    assert.deepStrictEqual(rec.errors, inputs.map(() => ({ nameOrError: "agent_error", data: undefined })));
  });

  it("error() does not read source-error properties", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    const err = sensitiveError();
    let reads = 0;
    for (const field of ["name", "message", "stack", "cause", "details"]) {
      Object.defineProperty(err, field, {
        get() {
          reads++;
          return PROMPT_LIKE;
        },
      });
    }
    t.error(err);
    assert.strictEqual(reads, 0);
    assert.deepStrictEqual(rec.errors, [{ nameOrError: "agent_error", data: undefined }]);
  });

  it("error() does not inspect an opaque thrown value", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    t.error(proxy);
    assert.deepStrictEqual(rec.errors, [{ nameOrError: "agent_error", data: undefined }]);
  });

  it("pinned design decision: no defensive wrap — a throwing logger propagates to the caller", () => {
    const throwing: TelemetryLike = {
      logUsage: () => {
        throw new Error("sender broken");
      },
      logError: () => {
        throw new Error("sender broken");
      },
    };
    const t = createTelemetry(throwing);
    assert.throws(() => t.event("activation"), /sender broken/);
    assert.throws(() => t.error(new Error("x")), /sender broken/);
  });
});
