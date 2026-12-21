// 45-01 (LOG-03, T-45-01/T-45-03): the standalone traffic ring. Capture is
// off on creation, the tap does zero work while off, every stored line is the
// unchanged VSIX-rendered/redacted text, and rings are per project.

import assert from "node:assert/strict";
import {
  createTrafficStore,
  DEFAULT_TRAFFIC_LIMIT,
  MAX_TRAFFIC_LINE_CHARS,
  type TrafficConnectionScope,
} from "../src/server/traffic.js";
import { oneLine, renderTrafficLine } from "../src/util/logging.js";

const chatScope: TrafficConnectionScope = { kind: "chat", chatId: "c1", generation: 2 };
const discoveryScope: TrafficConnectionScope = { kind: "discovery", agentName: "agent-x", operationId: "op-1" };

describe("traffic ring (45-01)", () => {
  it("defaults off with no lines and an unknown project reads undefined", () => {
    const store = createTrafficStore();
    assert.equal(DEFAULT_TRAFFIC_LIMIT, 200);
    assert.equal(store.read("p"), undefined);
    const enabled = store.setEnabled("p", true);
    assert.equal(enabled.enabled, true);
    assert.deepEqual(enabled.lines, []);
    assert.equal(store.projects(), 1);
    assert.equal(store.read("other"), undefined);
  });

  it("the tap's first statement is the enabled guard: no classification while off", () => {
    const store = createTrafficStore();
    const tap = store.tapFor("p", chatScope);
    let parsed = 0;
    // A sentinel frame whose stringification is observable: any classification
    // or redaction would coerce it.
    const sentinel = {
      toString() {
        parsed++;
        return '{"jsonrpc":"2.0","id":1,"result":{}}';
      },
    } as unknown as string;
    tap("agent->client", sentinel);
    assert.equal(parsed, 0, "capture off must not classify or redact");
    assert.deepEqual(store.read("p")?.lines, []);

    store.setEnabled("p", true);
    tap("agent->client", sentinel);
    assert.ok(parsed > 0, "capture on classifies the frame");
    assert.equal(store.read("p")?.lines.length, 1);
  });

  it("stores one record with connection, direction, class and the rendered text", () => {
    const store = createTrafficStore({ now: () => new Date("2026-11-14T00:00:00Z") });
    store.setEnabled("p", true);
    const frame = '{"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{}}';
    store.tapFor("p", chatScope)("client->agent", frame);
    const line = store.read("p")?.lines[0];
    assert.ok(line);
    assert.equal(line.connection, "chat");
    assert.equal(line.chatId, "c1");
    assert.equal(line.generation, 2);
    assert.equal(line.direction, "client->agent");
    assert.equal(line.class, "request");
    assert.equal(line.at, "2026-11-14T00:00:00.000Z");
    assert.equal(line.text, renderTrafficLine("[chat=c1 generation=2]", "client->agent", frame));
    assert.equal(line.seq, 1);
  });

  it("keeps RAW direction separately because the text omits it (VSIX parity)", () => {
    const store = createTrafficStore();
    store.setEnabled("p", true);
    const frame = "not json";
    store.tapFor("p", chatScope)("agent->client", frame);
    const line = store.read("p")?.lines[0];
    assert.ok(line);
    assert.equal(line.class, "raw");
    assert.equal(line.direction, "agent->client");
    assert.equal(line.text, renderTrafficLine("[chat=c1 generation=2]", "agent->client", frame));
    assert.ok(line.text.startsWith("[chat=c1 generation=2] RAW "));
  });

  it("uses the discovery prefix with the operation, never a chat identity", () => {
    const store = createTrafficStore();
    store.setEnabled("p", true);
    const frame = '{"jsonrpc":"2.0","method":"session/update","params":{}}';
    store.tapFor("p", discoveryScope)("agent->client", frame);
    const line = store.read("p")?.lines[0];
    assert.ok(line);
    assert.equal(line.connection, "discovery");
    assert.equal(line.agentName, "agent-x");
    assert.equal(line.operationId, "op-1");
    assert.equal(line.chatId, undefined);
    assert.equal(line.text, renderTrafficLine(`[discovery agent=${oneLine("agent-x")} op=op-1]`, "agent->client", frame));
  });

  it("is bounded, drop-oldest, with an explicit dropped counter", () => {
    const store = createTrafficStore({ limit: 2 });
    store.setEnabled("p", true);
    const tap = store.tapFor("p", chatScope);
    for (const frame of ['{"id":1,"result":{}}', '{"id":2,"result":{}}', '{"id":3,"result":{}}']) {
      tap("agent->client", frame);
    }
    const snapshot = store.read("p");
    assert.equal(snapshot?.lines.length, 2);
    assert.equal(snapshot?.dropped, 1);
    assert.equal(snapshot?.lines[0].seq, 2);
  });

  it("keeps projects isolated and repeated reads non-mutating", () => {
    const store = createTrafficStore();
    store.setEnabled("p1", true);
    store.setEnabled("p2", true);
    const frame = '{"id":1,"result":{}}';
    store.tapFor("p1", chatScope)("agent->client", frame);
    store.tapFor("p2", { kind: "chat", chatId: "c2", generation: 1 })("agent->client", frame);
    const first = store.read("p1");
    assert.ok(first);
    assert.equal(first.lines.length, 1);
    assert.equal(first.lines[0].chatId, "c1");
    first.lines[0].text = "tampered";
    (first.lines as unknown[]).length = 0;
    const second = store.read("p1");
    assert.equal(second?.lines.length, 1);
    assert.equal(second?.lines[0].chatId, "c1");
    assert.ok(second?.lines[0].text.startsWith("[chat=c1 generation=2] "));
    assert.equal(store.read("p2")?.lines[0].chatId, "c2");
  });

  it("disabling stops capture mid-stream and keeps already-captured lines", () => {
    const store = createTrafficStore();
    store.setEnabled("p", true);
    const tap = store.tapFor("p", chatScope);
    tap("agent->client", '{"id":1,"result":{}}');
    store.setEnabled("p", false);
    tap("agent->client", '{"id":2,"result":{}}');
    const snapshot = store.read("p");
    assert.equal(snapshot?.enabled, false);
    assert.equal(snapshot?.lines.length, 1);
  });

  it("clear removes lines and drops but never changes the enabled state", () => {
    const store = createTrafficStore();
    store.setEnabled("p", true);
    store.tapFor("p", chatScope)("agent->client", '{"id":1,"result":{}}');
    const cleared = store.clear("p");
    assert.deepEqual(cleared.lines, []);
    assert.equal(cleared.dropped, 0);
    assert.equal(cleared.enabled, true, "clear never re-enables (it also never disables)");

    store.setEnabled("p", false);
    const off = store.clear("p");
    assert.equal(off.enabled, false);
  });

  it("nests larger base64 payloads behind the untouched redaction contract", () => {
    const store = createTrafficStore();
    store.setEnabled("p", true);
    const data = "A".repeat(5000);
    const frame = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { data } });
    store.tapFor("p", chatScope)("client->agent", frame);
    const text = store.read("p")?.lines[0].text ?? "";
    assert.ok(text.includes("[5000 base64 chars omitted]"));
    assert.equal(text.includes(data), false);
  });

  it("bounds a single multi-megabyte line so one frame cannot exhaust the heap", () => {
    const store = createTrafficStore();
    store.setEnabled("p", true);
    // "~" is not base64, so the redaction path keeps the frame intact and only
    // the new per-line bound can trim it.
    const frame = "~".repeat(2 * 1024 * 1024);
    store.tapFor("p", chatScope)("agent->client", frame);
    const line = store.read("p")?.lines[0];
    assert.ok(line);
    const rendered = renderTrafficLine("[chat=c1 generation=2]", "agent->client", frame);
    assert.ok(rendered.length > MAX_TRAFFIC_LINE_CHARS, "fixture must exceed the bound");
    assert.equal(
      line.text,
      `${rendered.slice(0, MAX_TRAFFIC_LINE_CHARS)}…[${rendered.length - MAX_TRAFFIC_LINE_CHARS} chars omitted]`,
    );
    assert.ok(line.text.length < MAX_TRAFFIC_LINE_CHARS + 64);
  });
});
