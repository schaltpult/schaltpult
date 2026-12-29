// Shared nonce'd CSP shell for the webview documents (the exact
// panel shape — Don't-Hand-Roll; randomBytes nonce over script+style,
// default-src 'none', no forked policy). Host-side only. The VS Code binding
// is injected rather than imported: tests re-resolve the provider against
// their own `vscode` stub, so the shell must follow that binding.

import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import { cspMeta } from "../webview/csp.js";

type VscodeUriApi = {
  Uri: { joinPath(uri: vscode.Uri, ...pathSegments: string[]): vscode.Uri };
};

export type HtmlShellArgs = {
  webview: vscode.Webview;
  extensionUri: vscode.Uri;
  /** Bundled script path segments under the extension root
   * (e.g. ["dist", "webview.js"] or ["dist", "src", "webview", "agentsView.js"]). */
  scriptSegments: readonly string[];
  title: string;
  styles: string;
};

export function createHtmlShell(vscodeApi: VscodeUriApi) {
  return (args: HtmlShellArgs): string => {
    const { webview, extensionUri, scriptSegments, title, styles } = args;
    const nonce = randomBytes(16).toString("hex");
    const scriptUri = webview.asWebviewUri(
      vscodeApi.Uri.joinPath(extensionUri, ...scriptSegments),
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

/** The sidebar view shown while the chat lives in a tab (a late or racing resolve):
 * one surface only, so it carries no chat. */
export function placeholderShell(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body><p style="padding:8px;font-family:var(--vscode-font-family);color:var(--vscode-descriptionForeground)">The chat is open in an editor tab.</p></body>
</html>`;
}
