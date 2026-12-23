// The acp-diff: TextDocumentContentProvider serves captured
// in-memory tool-diff text under opaque tokens — never disk, never
// webview-controlled content. The editor-API surface is
// injected so the module stays unit-testable behind seams.

import { createBoundedContentStore } from "./boundedContentStore.js";

export const ACP_DIFF_SCHEME = "acp-diff";

/** Minimal URI shape (vscode.Uri stand-in for tests). */
export type DiffUri = { scheme: string; path: string; query: string };

export type DiffServiceEnv = {
  /** vscode.workspace.registerTextDocumentContentProvider equivalent. */
  registerContentProvider(
    scheme: string,
    provider: { provideTextDocumentContent(uri: DiffUri): string | undefined },
  ): { dispose(): void };
  /** vscode.commands.executeCommand("vscode.diff", ...) equivalent. */
  diff(
    left: DiffUri,
    right: DiffUri,
    title: string,
    options: { preview: boolean },
  ): Promise<unknown>;
  /** Open a single (new-file) side. */
  showText(uri: DiffUri, options: { preview: boolean }): Promise<unknown>;
  randomToken(): string;
};

export function createDiffService(env: DiffServiceEnv): {
  registration: { dispose(): void };
  /** Open a native read-only diff from captured text; null oldText (new
   * file) shows the newText side alone (UI-SPEC partial row). */
  openDiff(title: string, oldText: string | null, newText: string): Promise<void>;
} {
  const store = createBoundedContentStore<string>(); // token → captured text
  const put = (text: string): string => {
    const token = env.randomToken();
    store.set(token, text);
    return token;
  };
  const uri = (token: string, label: string): DiffUri => ({
    scheme: ACP_DIFF_SCHEME,
    path: `/${label}`,
    query: token,
  });
  const registration = env.registerContentProvider(ACP_DIFF_SCHEME, {
    provideTextDocumentContent: (u) => store.get(u.query),
  });
  return {
    registration,
    async openDiff(title, oldText, newText) {
      if (oldText === null) {
        await env.showText(uri(put(newText), "new file"), { preview: true });
        return;
      }
      await env.diff(
        uri(put(oldText), "original"),
        uri(put(newText), "modified"),
        title,
        { preview: true },
      );
    },
  };
}
