// The shared HTML shell is host-side (node:crypto), with the VS Code Uri API
// injected by the provider. The expected string is hand-written; the nonce is
// the only varying part and is normalised.

import assert from "node:assert/strict";
import { createHtmlShell } from "../src/host/webviewHtml.js";
import { AGENTS_STYLES } from "../src/webview/agentsStyles.js";
import { OVERVIEW_STYLES } from "../src/webview/overviewStyles.js";

const htmlShell = createHtmlShell({
  Uri: {
    joinPath: (base: { toString(): string }, ...parts: string[]) => ({
      toString: () => [base.toString(), ...parts].join("/"),
    }),
  },
} as never);

const extensionUri = { toString: () => "file:///ext" };
const webview = {
  asWebviewUri: (uri: { toString(): string }) => ({
    toString: () => `vscode-webview://${uri.toString()}`,
  }),
};

function expectedHtml(title: string, styles: string, scriptFile: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-NONCE'; style-src 'nonce-NONCE'; img-src https: http: data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<style nonce="NONCE">${styles}</style>
</head>
<body>
<div id="app"></div>
<script nonce="NONCE" src="vscode-webview://file:///ext/dist/src/webview/${scriptFile}"></script>
</body>
</html>`;
}

function rendered(scriptFile: string, title: string, styles: string): string {
  const html = htmlShell({ webview, extensionUri, scriptFile, title, styles } as never);
  const nonce = /<script nonce="([0-9a-f]+)" src=/.exec(html)?.[1];
  assert.ok(nonce !== undefined, "script tag carries a nonce");
  return html.replaceAll(nonce, "NONCE");
}

describe("htmlShell", () => {
  it("renders the shared shell for both titles with only the nonce normalised", () => {
    assert.equal(
      rendered("agentsView.js", "Agents", AGENTS_STYLES),
      expectedHtml("Agents", AGENTS_STYLES, "agentsView.js"),
    );
    assert.equal(
      rendered("agentOverview.js", "Running agents", OVERVIEW_STYLES),
      expectedHtml("Running agents", OVERVIEW_STYLES, "agentOverview.js"),
    );
  });
});
