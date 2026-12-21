// Shared webview CSP tokens: one source of truth feeds the VS Code webview
// meta and the web app header so no shell can drift from the others.

/** VS Code webviews load only host-validated inline data: image previews. */
export const CSP_IMG_SRC = "data:";

/** The web app additionally serves its favicon same-origin — the explicit
 * named difference between the browser shell and the VS Code webviews. */
export const WEBAPP_CSP_IMG_SRC = `'self' ${CSP_IMG_SRC}`;

/** Full CSP meta content string — byte-identical across all three webview
 * shells by construction (each template interpolates only the nonce). */
export function cspMeta(nonce: string): string {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src ${CSP_IMG_SRC};`;
}
