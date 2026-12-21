// Logging channel tests (G-01-3): lazy "Schaltpult Traffic" channel, live tap,
// and the pure schaltpult.logTraffic config handler seam.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { connectTransport } from "../src/connection/transport.js";
import {
  classifyTrafficFrame,
  createLogChannels,
  createTrafficConfigHandler,
  type LogChannel,
} from "../src/util/logging.js";
import type { LogLevel } from "../src/util/log.js";

const NOW = () => new Date("2026-12-15T10:00:00.000Z");
const STAMP = "2026-12-15T10:00:00.000Z";

function memoryChannel(): LogChannel & { lines: string[]; shown: number } {
  const lines: string[] = [];
  const ch: LogChannel & { lines: string[]; shown: number } = {
    lines,
    appendLine: (l) => lines.push(l),
    shown: 0,
    show: () => {
      ch.shown += 1;
    },
  };
  return ch;
}

function factoryLog(made: string[], byName: Map<string, ReturnType<typeof memoryChannel>>) {
  return (name: string) => {
    made.push(name);
    const ch = memoryChannel();
    byName.set(name, ch);
    return ch;
  };
}

function makeChannels(
  createChannel: (name: string) => LogChannel,
  logTraffic: boolean,
  logLevel: LogLevel = "info",
) {
  return createLogChannels({ createChannel, logTraffic, logLevel, now: NOW });
}

function stubChild(): { child: ChildProcess; stdin: PassThrough; stdout: PassThrough } {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  return { child: { stdin, stdout } as unknown as ChildProcess, stdin, stdout };
}

describe("logging", () => {
  it("bound taps capture immutable identity, preserve raw text and check live permission in both directions", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    const identity = { chatId: "chat-a", generation: 3 };
    const tap = channels.bindTraffic(identity);
    identity.chatId = "mutated"; identity.generation = 99;
    const raw = ' {"id":"same", "text":"€"} ';
    tap("client->agent", raw);
    assert.deepStrictEqual(made, ["Schaltpult"]);
    channels.enableTraffic();
    tap("client->agent", raw); tap("agent->client", raw);
    const traffic = byName.get("Schaltpult Traffic")!;
    assert.deepStrictEqual(traffic.lines.slice(1), [
      `[chat=chat-a generation=3] client->agent RESPONSE id=same ${raw}`,
      `[chat=chat-a generation=3] agent->client RESPONSE id=same ${raw}`,
    ]);
    createTrafficConfigHandler(channels)(false);
    const before = traffic.lines.length;
    tap("client->agent", "off"); tap("agent->client", "off");
    assert.equal(traffic.lines.length, before);
    channels.enableTraffic(); tap("agent->client", "final fragment");
    assert.equal(traffic.lines.at(-1), "[chat=chat-a generation=3] RAW final fragment");
  });

  it("a real transport renders classified request and response lines with identity", async () => {
    const { child, stdin, stdout } = stubChild();
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    const stream = connectTransport(child, channels.bindTraffic({ chatId: "chat-a", generation: 3 }));
    channels.enableTraffic();

    const writer = stream.writable.getWriter();
    await writer.write({ jsonrpc: "2.0", id: 7, method: "session/prompt", params: {} });
    writer.releaseLock();
    stdin.end();

    const reader = stream.readable.getReader();
    stdout.write('{"jsonrpc":"2.0","id":7,"result":{}}\n');
    await reader.read();

    const lines = byName.get("Schaltpult Traffic")!.lines;
    assert.match(lines.at(-2) ?? "", /^\[chat=chat-a generation=3\] client->agent REQUEST session\/prompt id=7 \{/);
    assert.match(lines.at(-1) ?? "", /^\[chat=chat-a generation=3\] agent->client RESPONSE id=7 \{/);

    // Disabled traffic: the same traffic appends nothing.
    channels.setTrafficEnabled(false);
    const before = lines.length;
    stdout.write('{"jsonrpc":"2.0","id":8,"result":{}}\n');
    await reader.read();
    assert.equal(lines.length, before);

    await reader.cancel();
    stdout.end();
  });

  it("creates no traffic channel when disabled; enableTraffic() lazily creates exactly one with the sensitivity warning", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    assert.deepStrictEqual(made, ["Schaltpult"]);
    channels.enableTraffic();
    assert.deepStrictEqual(made, ["Schaltpult", "Schaltpult Traffic"]);
    const first = byName.get("Schaltpult Traffic")?.lines[0] ?? "";
    assert.ok(/sensitive/i.test(first), `warning missing: ${first}`);
  });

  it("enableTraffic() is idempotent — same channel, no re-create, no re-warn", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), true);
    channels.enableTraffic();
    const a = byName.get("Schaltpult Traffic")!;
    const b = channels.enableTraffic();
    assert.strictEqual(a, b);
    assert.deepStrictEqual(made, ["Schaltpult", "Schaltpult Traffic"]);
    const warnings = a.lines.filter((l) => /sensitive/i.test(l));
    assert.strictEqual(warnings.length, 1);
  });

  it("tap drops frames while disabled and logs them after a mid-session enableTraffic()", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    channels.tap("client->agent", "dropped-frame");
    assert.deepStrictEqual(made, ["Schaltpult"]); // nothing created by the tap
    channels.enableTraffic();
    channels.tap("client->agent", '{"jsonrpc":"2.0"}');
    channels.tap("agent->client", '{"id":1}');
    const traffic = byName.get("Schaltpult Traffic");
    assert.ok(traffic);
    assert.deepStrictEqual(traffic.lines.slice(1), [
      'RAW {"jsonrpc":"2.0"}',
      'agent->client RESPONSE id=1 {"id":1}',
    ]);
  });

  it("createTrafficConfigHandler: true reveals the traffic channel; false logs one off-line and suppresses later frames until re-enabled", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    const onConfig = createTrafficConfigHandler(channels);

    onConfig(true);
    const traffic = byName.get("Schaltpult Traffic");
    assert.ok(traffic, "traffic channel must exist after enabling");
    assert.ok(traffic.shown >= 1, "traffic channel must be revealed");

    const client = byName.get("Schaltpult")!;
    const before = client.lines.length;
    onConfig(false);
    const offLines = client.lines.slice(before);
    assert.deepStrictEqual(offLines, [`${STAMP} [info] traffic logging off`]);

    // T-1-17: disable suppresses appends on the retained channel; the frames
    // dropped while off never surface after re-enable.
    const trafficLines = traffic.lines.length;
    channels.tap("client->agent", "suppressed");
    assert.strictEqual(traffic.lines.length, trafficLines);
    onConfig(true);
    channels.tap("agent->client", "resumed");
    assert.deepStrictEqual(traffic.lines.slice(trafficLines), ["RAW resumed"]);
  });

  it("classifies every JSON-RPC class, its detail, and the RAW fallbacks", () => {
    const cases: Array<{ frame: string; cls: string }> = [
      { frame: '{"jsonrpc":"2.0","id":"r1","method":"session/prompt","params":{}}', cls: "REQUEST session/prompt id=r1" },
      { frame: '{"jsonrpc":"2.0","id":42,"method":"m"}', cls: "REQUEST m id=42" },
      // CR-01: hostile JSON ids must not throw; format them as JSON text.
      { frame: '{"id":{"toString":1},"result":{}}', cls: 'RESPONSE id={"toString":1}' },
      { frame: '{"id":[{"toString":1}],"method":"m"}', cls: 'REQUEST m id=[{"toString":1}]' },
      // T-27-04: JSON-escaped newlines in agent-controlled tokens must not forge a second log line.
      { frame: '{"jsonrpc":"2.0","id":"x\\ny","method":"m\\nWARNING: forged"}', cls: "REQUEST m\\nWARNING: forged id=x\\ny" },
      { frame: '{"jsonrpc":"2.0","method":"session/update","params":{}}', cls: "NOTIFICATION session/update" },
      { frame: '{"id":1,"result":{}}', cls: "RESPONSE id=1" },
      { frame: '{"id":"same","error":{}}', cls: "RESPONSE id=same" },
      { frame: '{"id":null,"result":{}}', cls: "RESPONSE id=null" },
      { frame: "not json", cls: "RAW" },
      { frame: "42", cls: "RAW" },
      { frame: "null", cls: "RAW" },
      { frame: "[1,2]", cls: "RAW" },
      { frame: '"text"', cls: "RAW" },
      { frame: '{"jsonrpc":"2.0","method":', cls: "RAW" },
      { frame: '{"jsonrpc":"2.0"}', cls: "RAW" },
    ];
    for (const { frame, cls } of cases) {
      assert.equal(classifyTrafficFrame(frame), cls, `classification of ${frame}`);
    }

    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    const tap = channels.bindTraffic({ chatId: "c1", generation: 1 });
    channels.enableTraffic();
    const expected: string[] = [];
    for (const { frame, cls } of cases) {
      for (const direction of ["client->agent", "agent->client"] as const) {
        tap(direction, frame);
        expected.push(cls === "RAW"
          ? `[chat=c1 generation=1] RAW ${frame}`
          : `[chat=c1 generation=1] ${direction} ${cls} ${frame}`);
      }
    }
    const lines = byName.get("Schaltpult Traffic")!.lines.slice(1);
    assert.deepStrictEqual(lines, expected);
    for (const line of lines) {
      assert.ok(!line.includes("\n") && !line.includes("\r"), `traffic line carries a real newline: ${JSON.stringify(line)}`);
    }
    for (const line of lines.filter((l) => l.includes(" RAW "))) {
      assert.ok(!line.includes("client->agent") && !line.includes("agent->client"), `RAW line carries a direction: ${line}`);
    }

    // Direction is orthogonal to class: the unlabelled tap renders the same classes.
    channels.tap("client->agent", '{"id":5,"result":{}}');
    channels.tap("agent->client", '{"jsonrpc":"2.0","method":"n"}');
    assert.deepStrictEqual(byName.get("Schaltpult Traffic")!.lines.slice(-2), [
      'client->agent RESPONSE id=5 {"id":5,"result":{}}',
      'agent->client NOTIFICATION n {"jsonrpc":"2.0","method":"n"}',
    ]);
  });

  it("redacts base64-shaped class tokens and sanitizes the discovery prefix", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), true);
    const longId = "A".repeat(5000);
    channels.tap("agent->client", JSON.stringify({ id: longId, result: {} }));
    const discovery = channels.bindDiscoveryTraffic("probe\nforged-agent");
    discovery("client->agent", '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}');
    const lines = byName.get("Schaltpult Traffic")!.lines.slice(1);
    assert.ok(!lines.some((l) => l.includes(longId)), "base64-shaped id must be redacted in the class token");
    assert.ok(lines.some((l) => l.includes("[5000 base64 chars omitted]")), "length marker present in the class token");
    assert.ok(lines.some((l) => l.includes("[discovery agent=probe\\nforged-agent]")), "discovery agentName is one-line sanitized");
    assert.ok(!lines.some((l) => l.includes("\n")), "no traffic line carries a real newline");
  });

  it("preserves tap order across classes, including duplicate ids", () => {
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog([], byName), false);
    const tap = channels.bindTraffic({ chatId: "c1", generation: 1 });
    channels.enableTraffic();
    const request = '{"jsonrpc":"2.0","id":9,"method":"a"}';
    const response = '{"id":9,"result":{}}';
    const raw = "not json";
    const responseAgain = '{"id":9,"result":{"again":true}}';
    tap("client->agent", request);
    tap("agent->client", response);
    tap("agent->client", raw);
    tap("agent->client", responseAgain);
    assert.deepStrictEqual(byName.get("Schaltpult Traffic")!.lines.slice(1), [
      `[chat=c1 generation=1] client->agent REQUEST a id=9 ${request}`,
      `[chat=c1 generation=1] agent->client RESPONSE id=9 ${response}`,
      `[chat=c1 generation=1] RAW ${raw}`,
      `[chat=c1 generation=1] agent->client RESPONSE id=9 ${responseAgain}`,
    ]);
  });

  it("permission is checked before any classification: disabled taps classify nothing and replay nothing", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    const tap = channels.bindTraffic({ chatId: "c1", generation: 1 });
    tap("client->agent", '{"jsonrpc":"2.0","id":1,"method":"ignored"}');
    tap("agent->client", "malformed");
    channels.tap("agent->client", '{"id":2,"result":{}}');
    assert.deepStrictEqual(made, ["Schaltpult"]);
    channels.enableTraffic();
    tap("agent->client", '{"id":3,"result":{}}');
    assert.deepStrictEqual(byName.get("Schaltpult Traffic")!.lines.slice(1), [
      '[chat=c1 generation=1] agent->client RESPONSE id=3 {"id":3,"result":{}}',
    ]);
  });

  it("redaction runs after classification and preserves the identity prefix and class token", () => {
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog([], byName), false);
    const tap = channels.bindTraffic({ chatId: "c1", generation: 1 });
    channels.enableTraffic();
    const data = "A".repeat(5000);
    const frame = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { data } });
    tap("client->agent", frame);
    const line = byName.get("Schaltpult Traffic")!.lines.at(-1)!;
    assert.ok(
      line.startsWith("[chat=c1 generation=1] client->agent REQUEST session/prompt id=3 {"),
      `prefix and class token must survive redaction: ${line.slice(0, 120)}`,
    );
    assert.ok(line.includes("[5000 base64 chars omitted]"));
    assert.ok(!line.includes(data), "raw base64 payload must never appear in the log");
  });

  it("reveal forwards preserveFocus to the main channel and never reveals the traffic channel", () => {
    const showArgs: Array<boolean | undefined> = [];
    const trafficShows: Array<boolean | undefined> = [];
    const channels = createLogChannels({
      createChannel: (name) => name === "Schaltpult"
        ? { appendLine: () => {}, show: (preserveFocus) => { showArgs.push(preserveFocus); } }
        : { appendLine: () => {}, show: (preserveFocus) => { trafficShows.push(preserveFocus); } },
      logTraffic: false,
      logLevel: "info",
      now: NOW,
    });
    channels.reveal(true);
    channels.reveal(false);
    channels.reveal();
    assert.deepStrictEqual(showArgs, [true, false, undefined]);
    assert.deepStrictEqual(trafficShows, [], "reveal must not show the traffic channel");
    channels.enableTraffic();
    assert.deepStrictEqual(trafficShows, [], "enabling traffic does not reveal it");
  });

  it("reveal and logging tolerate a channel implementation without show", () => {
    const lines: string[] = [];
    const channels = createLogChannels({
      createChannel: () => ({ appendLine: (line) => lines.push(line) }),
      logTraffic: false,
      logLevel: "info",
      now: NOW,
    });
    assert.doesNotThrow(() => channels.reveal(true));
    assert.doesNotThrow(() => channels.reveal());
    channels.log.info("still-logs");
    assert.deepStrictEqual(lines, [`${STAMP} [info] still-logs`]);
  });
});

describe("discovery traffic binding (FIX-11/A-15)", () => {
  it("renders every class plus RAW under the discovery label, never a chat identity", () => {
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog([], byName), false);
    const tap = channels.bindDiscoveryTraffic("agent-x");
    channels.enableTraffic();
    const request = '{"jsonrpc":"2.0","id":1,"method":"initialize"}';
    const notification = '{"jsonrpc":"2.0","method":"session/update"}';
    const response = '{"id":1,"result":{}}';
    const raw = "final fragment";
    tap("client->agent", request);
    tap("agent->client", response);
    tap("agent->client", notification);
    tap("agent->client", raw);
    const lines = byName.get("Schaltpult Traffic")!.lines.slice(1);
    assert.deepStrictEqual(lines, [
      `[discovery agent=agent-x] client->agent REQUEST initialize id=1 ${request}`,
      `[discovery agent=agent-x] agent->client RESPONSE id=1 ${response}`,
      `[discovery agent=agent-x] agent->client NOTIFICATION session/update ${notification}`,
      `[discovery agent=agent-x] RAW ${raw}`,
    ]);
    for (const line of lines) {
      assert.ok(line.startsWith("[discovery agent=agent-x] "), `missing discovery prefix: ${line}`);
      assert.ok(!line.includes("[chat="), `discovery line carries a chat identity: ${line}`);
    }
  });

  it("checks permission before classifying: disabled appends nothing, later frames appear", () => {
    const made: string[] = [];
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog(made, byName), false);
    const tap = channels.bindDiscoveryTraffic("agent-x");
    tap("client->agent", '{"jsonrpc":"2.0","id":1,"method":"initialize"}');
    assert.deepStrictEqual(made, ["Schaltpult"]);
    channels.enableTraffic();
    tap("agent->client", '{"id":1,"result":{}}');
    assert.deepStrictEqual(byName.get("Schaltpult Traffic")!.lines.slice(1), [
      '[discovery agent=agent-x] agent->client RESPONSE id=1 {"id":1,"result":{}}',
    ]);
    createTrafficConfigHandler(channels)(false);
    const before = byName.get("Schaltpult Traffic")!.lines.length;
    tap("agent->client", '{"id":2,"result":{}}');
    assert.equal(byName.get("Schaltpult Traffic")!.lines.length, before);
  });

  it("redaction runs after classification and preserves the discovery prefix and class token", () => {
    const byName = new Map<string, ReturnType<typeof memoryChannel>>();
    const channels = makeChannels(factoryLog([], byName), false);
    const tap = channels.bindDiscoveryTraffic("agent-x");
    channels.enableTraffic();
    const data = "A".repeat(5000);
    const frame = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/list", params: { data } });
    tap("client->agent", frame);
    const line = byName.get("Schaltpult Traffic")!.lines.at(-1)!;
    assert.ok(
      line.startsWith("[discovery agent=agent-x] client->agent REQUEST session/list id=3 {"),
      `prefix and class token must survive redaction: ${line.slice(0, 120)}`,
    );
    assert.ok(line.includes("[5000 base64 chars omitted]"));
    assert.ok(!line.includes(data), "raw base64 payload must never appear in the log");
    assert.ok(!line.includes("[chat="), "discovery line carries a chat identity");
  });
});
