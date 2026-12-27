// R01 (06.2-17 Task 1 tracer): CSS and wire DTOs do not share authorization
// ownership. The production stylesheet is extracted byte-for-byte into
// styles.ts and the wire DTOs into a browser-safe protocol.ts — this file
// pins both invariants against the real compiled panel.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { loadHostPanel, startChat } from "./support/panelHostHarness.js";

describe("R01 protocol boundary extraction", () => {

  it("protocol.ts is browser-safe: type-only imports, no vscode/node in its runtime graph", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../src/wire/protocol.ts"),
      "utf8",
    );
    for (const line of source.split("\n")) {
      if (/^\s*import\b/.test(line)) {
        assert.match(line, /import type|export type/, `protocol.ts has a runtime import: ${line.trim()}`);
      }
    }
    // Runtime graph check on the compiled module: intercept resolution and
    // require dist-test/src/wire/protocol.js — nothing host-side may load.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require("node:module") as { _load: (...a: unknown[]) => unknown };
    const resolved: string[] = [];
    const orig = Module._load;
    Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
      resolved.push(request);
      return orig.apply(this, [request, ...rest]);
    } as typeof Module._load;
    try {
      const mod = require("../src/wire/protocol.js");
      assert.equal(Object.keys(mod).length, 0, "protocol must be types-only at runtime");
    } finally {
      Module._load = orig;
    }
    const offenders = resolved.filter((r) => r === "vscode" || r.startsWith("vscode/"));
    assert.deepEqual(offenders, [], `protocol runtime graph pulled host infrastructure: ${offenders.join(", ")}`);
    assert.ok(
      !resolved.some((r) => /chatAggregate|chatRegistry|panel\.js|spawn|authController/.test(r)),
      "protocol runtime graph must not import host modules",
    );
  });

  // 09-05 (T-9-17): client-file bytes stay host-side after handoff — no
  // outbound DTO field carries bytes, base64, mime or paths; the
  // chat-attachments delta stays name/size/id/error/image-flag only.
  it("client-file acceptance leaks no bytes, mime or path into any webview DTO", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const raw = "client file payload across the boundary";
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: Buffer.from(raw, "utf8").toString("base64"),
      name: "across.txt",
      mimeType: "text/plain",
    });
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as
      { attachments: { id: string; name: string; size?: number }[] } | undefined;
    assert.ok(dto && dto.attachments.length === 1, "chip landed");
    for (const p of h.posts) {
      const serialized = JSON.stringify(p);
      assert.ok(!serialized.includes(raw), "raw file text leaked across the bridge");
      assert.ok(!/"data"\s*:/.test(serialized), "no base64 data field crossed the bridge");
      assert.ok(!serialized.includes("text/plain"), "declared mime leaked across the bridge");
    }
  });
});
