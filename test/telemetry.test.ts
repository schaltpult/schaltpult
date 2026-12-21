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

  it("each wrapper event forwards exactly one logUsage with the payload passed through", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    const payloads: Partial<Record<(typeof TELEMETRY_EVENTS)[number], Record<string, number | string>>> = {
      connect_end: { durationMs: 1234 },
      spawn_mechanism: { mechanism: "posix" },
      permission_responded: { outcome: "responded" },
    };
    for (const name of TELEMETRY_EVENTS) t.event(name, payloads[name]);
    assert.strictEqual(rec.usage.length, TELEMETRY_EVENTS.length);
    assert.deepStrictEqual(
      rec.usage.map((c) => c.name),
      [...TELEMETRY_EVENTS],
    );
    assert.deepStrictEqual(rec.usage.find((c) => c.name === "connect_end")?.data, { durationMs: 1234 });
    assert.deepStrictEqual(rec.usage.find((c) => c.name === "spawn_mechanism")?.data, { mechanism: "posix" });
    assert.deepStrictEqual(rec.usage.find((c) => c.name === "permission_responded")?.data, { outcome: "responded" });
  });

  it("event and error payloads exclude prompt text and environment values", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    t.event("message_sent", { count: PROMPT_LIKE.length });
    t.event("connect_end", { durationMs: ENV_LIKE.length });
    t.error(sensitiveError());
    const calls: Array<Record<string, unknown>> = [
      ...rec.usage.map((c) => ({ name: c.name, data: c.data })),
      ...rec.errors.map((c) => ({ name: c.nameOrError instanceof Error ? c.nameOrError.message : c.nameOrError, data: c.data })),
    ];
    for (const call of calls) {
      const serialized = JSON.stringify(call);
      assert.ok(!serialized.includes(PROMPT_LIKE), `prompt text leaked: ${serialized}`);
      assert.ok(!serialized.includes(ENV_LIKE), `env value leaked: ${serialized}`);
    }
  });

  it("error() emits one fixed label without forwarding or mutating the source error", () => {
    const rec = recordingLogger();
    const t = createTelemetry(rec.logger);
    const err = sensitiveError();
    const before = Object.getOwnPropertyDescriptors(err);
    t.error(err);
    assert.deepStrictEqual(rec.errors, [{ nameOrError: "agent_error", data: undefined }]);
    assert.deepStrictEqual(rec.usage, []);
    assert.deepStrictEqual(Object.getOwnPropertyDescriptors(err), before);
  });
});
