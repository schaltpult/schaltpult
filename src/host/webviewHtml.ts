// Shared nonce'd CSP shell for the webview documents (the exact
// panel shape — Don't-Hand-Roll; randomBytes nonce over script+style,
// default-src 'none', no forked policy). Host-side only. The VS Code binding
// is injected rather than imported: tests re-resolve the provider against
// their own `vscode` stub, so the shell must follow that binding.

import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import { cspMeta } from "../webview/csp.js";

export type VscodeUriApi = {
  Uri: { joinPath(uri: vscode.Uri, ...pathSegments: string[]): vscode.Uri };
};

export function createHtmlShell(vscodeApi: VscodeUriApi) {
  return (args: {
    webview: vscode.Webview;
    extensionUri: vscode.Uri;
    /** Bundled script under dist/src/webview (e.g. "agentsView.js"). */
    scriptFile: string;
    title: string;
    styles: string;
  }): string => {
    const { webview, extensionUri, scriptFile, title, styles } = args;
    const nonce = randomBytes(16).toString("hex");
    const scriptUri = webview.asWebviewUri(
      vscodeApi.Uri.joinPath(extensionUri, "dist", "src", "webview", scriptFile),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${cspMeta(nonce)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<style nonce="${nonce}">${styles}</style>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  };
}
