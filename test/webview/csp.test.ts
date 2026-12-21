// 15-01 (T-15-01): CSP lockstep — one shared constant + one meta builder feed
// all three webview shells; no template can drift (agentsView semicolon drift
// eliminated by migrating it to the shared composition).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { CSP_IMG_SRC, WEBAPP_CSP_IMG_SRC, cspMeta } from "../../src/webview/csp.js";

describe("webview CSP lockstep (15-01)", () => {
  it("CSP_IMG_SRC is exactly 'data:' and the web app adds 'self'", () => {
    assert.equal(CSP_IMG_SRC, "data:");
    assert.equal(WEBAPP_CSP_IMG_SRC, "'self' data:");
  });

  it("cspMeta keeps default-src 'none' and nonce gating, widens only img-src", () => {
    const meta = cspMeta("deadbeef");
    assert.ok(meta.startsWith("default-src 'none';"));
    assert.ok(meta.includes("script-src 'nonce-deadbeef';"));
    assert.ok(meta.includes("style-src 'nonce-deadbeef';"));
    assert.ok(meta.endsWith(`img-src ${CSP_IMG_SRC};`));
  });

  it("all three webview shells compose their CSP meta via cspMeta", () => {
    const root = join(__dirname, "..", "..", "..");
    // 3D: the two view providers build their document through the shared
    // shell (src/host/webviewHtml.ts), which is where cspMeta is interpolated.
    for (const rel of ["src/vscode/panelSurface.ts", "src/host/webviewHtml.ts"]) {
      const text = readFileSync(join(root, rel), "utf8");
      assert.ok(
        text.includes("${cspMeta(nonce)}"),
        `${rel} must interpolate the shared cspMeta(nonce) in its CSP meta`,
      );
      assert.ok(!/img-src (https|http)/.test(text), `${rel} must not carry a hand-edited img-src literal`);
    }
    const server = readFileSync(join(root, "src/server/server.ts"), "utf8");
    assert.ok(server.includes("img-src ${WEBAPP_CSP_IMG_SRC}"), "server header must use the shared web app img-src token");
    assert.ok(!/img-src (https|http)/.test(server), "server must not allow remote image sources");
    for (const rel of ["src/agentOverview/provider.ts", "src/agentsView/provider.ts"]) {
      const text = readFileSync(join(root, rel), "utf8");
      assert.ok(text.includes("createHtmlShell("), `${rel} must build its document through the shared shell`);
      assert.ok(!text.includes("Content-Security-Policy"), `${rel} must not carry its own CSP meta`);
    }
  });
});
