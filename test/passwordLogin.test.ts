import { strict as assert } from "node:assert";
import {
  createLoginThrottle,
  failureDelayMs,
  MAX_THROTTLE_CLIENTS,
  parsePasswordLoginBody,
  THROTTLE_ENTRY_IDLE_MS,
} from "../src/server/passwordLogin.js";

const VALID = { username: "alice", password: "correct-horse-battery-staple" };
const validBody = (): Buffer => Buffer.from(JSON.stringify(VALID), "utf8");
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), "utf8");

describe("password login body parsing", () => {
  it("accepts a valid object with application/json, including parameters and case variations", () => {
    for (const contentType of ["application/json", "application/json; charset=utf-8", "Application/JSON; charset=UTF-8", " application/json ; charset=utf-8"]) {
      assert.deepEqual(parsePasswordLoginBody(contentType, validBody()), { ok: true, ...VALID }, contentType);
    }
  });

  it("rejects missing, wrong or non-JSON Content-Type values", () => {
    for (const contentType of [undefined, "", "text/plain", "application/x-www-form-urlencoded", "application/json-patch+json", "application/jsonx"]) {
      assert.deepEqual(parsePasswordLoginBody(contentType, validBody()), { ok: false }, String(contentType));
    }
  });

  it("rejects invalid UTF-8, malformed JSON and non-object JSON values", () => {
    assert.deepEqual(parsePasswordLoginBody("application/json", Buffer.from([0x7b, 0xff, 0xfe, 0x7d])), { ok: false });
    assert.deepEqual(parsePasswordLoginBody("application/json", Buffer.from([0xc3, 0x28])), { ok: false });
    for (const text of ["", "{", "{not json", "null", "[]", "[1]", "1", '"str"', "true"]) {
      assert.deepEqual(parsePasswordLoginBody("application/json", Buffer.from(text, "utf8")), { ok: false }, text);
    }
  });

  it("requires exactly username and password keys, both non-empty strings within bounds", () => {
    const rejected: unknown[] = [
      { username: "alice" },
      { password: "pw" },
      { username: "alice", password: "pw", extra: true },
      { username: 1, password: "pw" },
      { username: "alice", password: null },
      { username: ["alice"], password: "pw" },
      { username: "alice", password: { value: "pw" } },
      { username: "", password: "pw" },
      { username: "alice", password: "" },
      { username: "a".repeat(257), password: "pw" },
      { username: "alice", password: "p".repeat(1025) },
    ];
    for (const value of rejected) {
      assert.deepEqual(parsePasswordLoginBody("application/json", json(value)), { ok: false }, JSON.stringify(value).slice(0, 80));
    }
  });

  it("accepts the exact username (256) and password (1024) length bounds", () => {
    const username = "u".repeat(256);
    const password = "p".repeat(1024);
    assert.deepEqual(parsePasswordLoginBody("application/json", json({ username, password })), { ok: true, username, password });
  });

  it("measures the password max on the NFC form: decomposed over 1024 code units is accepted", () => {
    const username = "alice";
    const password = "e\u0301".repeat(600); // 1200 code units, 600 after NFC
    assert.ok(password.length > 1024);
    assert.equal(password.normalize("NFC").length, 600);
    assert.deepEqual(parsePasswordLoginBody("application/json", json({ username, password })), { ok: true, username, password });
  });

  it("trims and NFC-normalizes the username and enforces the shared 256-character bound after normalization", () => {
    assert.deepEqual(
      parsePasswordLoginBody("application/json", json({ username: "  Cafe\u0301  ", password: "pw" })),
      { ok: true, username: "Caf\u00e9", password: "pw" },
    );
    assert.deepEqual(parsePasswordLoginBody("application/json", json({ username: "alice ", password: "pw" })), { ok: true, username: "alice", password: "pw" });
    for (const username of ["   ", ` ${"a".repeat(257)} `, "\t\n"]) {
      assert.deepEqual(parsePasswordLoginBody("application/json", json({ username, password: "pw" })), { ok: false }, JSON.stringify(username));
    }
    const paddedExact = ` ${"u".repeat(256)} `;
    assert.deepEqual(parsePasswordLoginBody("application/json", json({ username: paddedExact, password: "pw" })), { ok: true, username: "u".repeat(256), password: "pw" });
  });

  it("never throws, whatever the content type and body bytes", () => {
    const cases: Array<[string | undefined, Buffer]> = [
      [undefined, Buffer.from([0xff])],
      ["application/json", Buffer.alloc(0)],
      ["application/json", Buffer.from("{\"username\":\"a\",\"password\":\"b\"}")],
      ["application/json", Buffer.from([0x00, 0x01, 0x02])],
      ["text/plain", validBody()],
    ];
    for (const [contentType, body] of cases) {
      let parsed: ReturnType<typeof parsePasswordLoginBody> | undefined;
      assert.doesNotThrow(() => { parsed = parsePasswordLoginBody(contentType, body); });
      assert.ok(parsed !== undefined);
    }
  });
});

describe("password login throttle", () => {
  it("maps consecutive failures to 0, 1s, 2s, 4s, 8s and a 30s cap", () => {
    assert.equal(failureDelayMs(0), 0);
    assert.equal(failureDelayMs(1), 0);
    assert.equal(failureDelayMs(2), 1000);
    assert.equal(failureDelayMs(3), 2000);
    assert.equal(failureDelayMs(4), 4000);
    assert.equal(failureDelayMs(5), 8000);
    assert.equal(failureDelayMs(6), 30_000);
    for (const failures of [7, 8, 20, 100]) {
      assert.equal(failureDelayMs(failures), 30_000, "cap holds");
    }
  });

  it("allows the first run; a concurrent begin is limited and does not count as a failure", () => {
    let clock = 10_000;
    const throttle = createLoginThrottle(() => clock);
    assert.deepEqual(throttle.begin(), { kind: "run" });
    const concurrent = throttle.begin();
    assert.equal(concurrent.kind, "limited");
    assert.ok(concurrent.kind === "limited" && concurrent.retryAfterMs > 0);
    throttle.finish(false);
    // First failure has delay 0; if the concurrent attempt had counted, this would be limited.
    assert.deepEqual(throttle.begin(), { kind: "run" });
    throttle.finish(false);
    const limited = throttle.begin();
    assert.equal(limited.kind, "limited");
    assert.equal(limited.kind === "limited" ? limited.retryAfterMs : -1, 1000);
  });

  it("counts failures through the exact delay sequence and never exceeds the 30s cap", () => {
    let clock = 0;
    const throttle = createLoginThrottle(() => clock);
    const delays = [0, 1000, 2000, 4000, 8000, 30_000, 30_000, 30_000];
    for (const delay of delays) {
      // At the allowed instant (or immediately after a delay-0 failure) begin runs.
      assert.deepEqual(throttle.begin(), { kind: "run" }, `delay ${delay}`);
      const concurrent = throttle.begin();
      assert.equal(concurrent.kind, "limited");
      assert.ok(concurrent.kind === "limited" && concurrent.retryAfterMs > 0);
      throttle.finish(false);
      if (delay === 0) continue;
      // During the delay begin reports the remaining time and changes no state.
      const first = throttle.begin();
      assert.equal(first.kind, "limited");
      assert.equal(first.kind === "limited" ? first.retryAfterMs : -1, delay);
      const again = throttle.begin();
      assert.equal(again.kind, "limited");
      assert.equal(again.kind === "limited" ? again.retryAfterMs : -1, delay);
      const half = Math.floor(delay / 2);
      clock += half;
      const partial = throttle.begin();
      assert.equal(partial.kind, "limited");
      assert.equal(partial.kind === "limited" ? partial.retryAfterMs : -1, delay - half);
      clock += delay - half - 1;
      const justBefore = throttle.begin();
      assert.equal(justBefore.kind, "limited");
      assert.equal(justBefore.kind === "limited" ? justBefore.retryAfterMs : -1, 1);
      clock += 1;
      // The next loop iteration's begin at the expiry instant must run.
    }
    // The stored delay stayed capped: one more failure still yields 30s, never more.
    assert.deepEqual(throttle.begin(), { kind: "run" });
    throttle.finish(false);
    const capped = throttle.begin();
    assert.equal(capped.kind, "limited");
    assert.ok(capped.kind === "limited" && capped.retryAfterMs === 30_000);
  });

  it("finish(true) resets failures and delay so the next failure starts at delay 0 again", () => {
    let clock = 0;
    const throttle = createLoginThrottle(() => clock);
    throttle.begin();
    throttle.finish(false);
    throttle.begin();
    throttle.finish(false);
    assert.equal(throttle.begin().kind, "limited");
    clock = 1000;
    assert.deepEqual(throttle.begin(), { kind: "run" });
    throttle.finish(true);
    // No delay after success.
    assert.deepEqual(throttle.begin(), { kind: "run" });
    throttle.finish(false);
    // First failure after a success has delay 0, so an immediate retry is allowed.
    assert.deepEqual(throttle.begin(), { kind: "run" });
    throttle.finish(false);
    const limited = throttle.begin();
    assert.equal(limited.kind, "limited");
    assert.equal(limited.kind === "limited" ? limited.retryAfterMs : -1, 1000);
  });

  it("keys failures and in-flight state per client: client A's failures do not throttle client B", () => {
    let clock = 0;
    const throttle = createLoginThrottle(() => clock);
    assert.deepEqual(throttle.begin("a"), { kind: "run" });
    throttle.finish(false, "a");
    assert.deepEqual(throttle.begin("a"), { kind: "run" });
    throttle.finish(false, "a");
    const limitedA = throttle.begin("a");
    assert.equal(limitedA.kind, "limited");
    assert.equal(limitedA.kind === "limited" ? limitedA.retryAfterMs : -1, 1000);

    assert.deepEqual(throttle.begin("b"), { kind: "run" }, "client B is not limited by client A");
    const concurrentB = throttle.begin("b");
    assert.equal(concurrentB.kind, "limited", "B's own concurrent attempt is limited");
    throttle.finish(true, "b");
    assert.deepEqual(throttle.begin("b"), { kind: "run" }, "B's success resets only B");
    assert.equal(throttle.begin("a").kind, "limited", "A stays throttled");
  });

  it("bounds the client map by pruning idle-expired entries and evicting past the cap", () => {
    let clock = 0;
    const throttle = createLoginThrottle(() => clock);
    // Expired entries reset instead of staying forever.
    throttle.begin("idle");
    throttle.finish(false, "idle");
    throttle.begin("idle");
    throttle.finish(false, "idle");
    assert.equal(throttle.begin("idle").kind, "limited");
    clock += 1000 + THROTTLE_ENTRY_IDLE_MS + 1;
    assert.deepEqual(throttle.begin("idle"), { kind: "run" });
    throttle.finish(false, "idle");
    assert.deepEqual(throttle.begin("idle"), { kind: "run" }, "the idle window reset the failure count");
    throttle.finish(true, "idle");

    for (let i = 0; i < MAX_THROTTLE_CLIENTS; i += 1) {
      assert.deepEqual(throttle.begin(`c${i}`), { kind: "run" });
      throttle.finish(false, `c${i}`);
    }
    assert.deepEqual(throttle.begin("overflow"), { kind: "run" });
    throttle.finish(false, "overflow");
    // The oldest entry was evicted, so it starts a fresh delay-0 sequence.
    assert.deepEqual(throttle.begin("c0"), { kind: "run" });
    throttle.finish(false, "c0");
    assert.deepEqual(throttle.begin("c0"), { kind: "run" });
  });
});
