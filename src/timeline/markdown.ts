import { Marked, type Tokens } from "marked";

/** Only absolute HTTP/HTTPS URLs may appear in rendered links. */
function isAllowedUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href); // no base URL: relative/fragment/protocol-relative URLs throw
  } catch {
    return false;
  }
  return url.protocol === "http:" || url.protocol === "https:";
}

/** Escape untrusted text destined for HTML text context (fallback labels). */
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

const marked = new Marked({ gfm: true });

marked.use({
  renderer: {
    // Raw HTML tokens are dropped entirely — the only HTML in output is marked's own.
    html(_token: Tokens.HTML | Tokens.Tag) {
      return "";
    },
    link(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, token: Tokens.Link) {
      if (!isAllowedUrl(token.href ?? "")) {
        return this.parser.parseInline(token.tokens ?? []);
      }
      return false; // fall through to the default (safe) renderer
    },
    image(this: { link(token: Tokens.Link): string }, token: Tokens.Image) {
      const href = token.href ?? "";
      if (!isAllowedUrl(href)) {
        return escapeHtml(token.text ?? "");
      }
      // A remote image would load automatically (and leak through any host
      // that accepts it), so allowed images render as ordinary links instead.
      // The link renderer owns href/title escaping; the literal alt text is
      // passed as one text token so it stays escaped text.
      const alt = token.text ?? "";
      const label = alt === "" ? href : alt;
      return this.link({
        type: "link",
        raw: token.raw,
        href,
        title: token.title ?? null,
        text: label,
        tokens: [{ type: "text", raw: label, text: label }],
      });
    },
  },
});

/**
 * The ONLY producer of HTML destined for the webview. String in,
 * string out — no DOM library. Raw HTML tokens are dropped and link/image
 * URLs are restricted to absolute http/https; remote images render as links
 * rather than <img> so they never load on their own, and fallback labels are
 * escaped text.
 */
export function renderMarkdown(text: string): string {
  if (text.trim().length === 0) return "";
  return marked.parse(text, { async: false }) as string;
}

// --- Escaped-text path --------------------
//
// Raw JSON and diff bodies never pass through renderMarkdown — they render as
// escaped text with a host-side cap and an explicit truncation marker.

/** Host-side cap per rawInput/rawOutput/diff body (build-spec §4.5, 100 KB). */
export const RAW_DETAIL_CAP = 100_000;

export type EscapedText = { html: string; truncated: boolean };

/** Escape + cap + marker; the ONLY sanctioned rendering of raw detail. */
export function renderEscapedText(text: string): EscapedText {
  const truncated = text.length > RAW_DETAIL_CAP;
  const body = truncated ? text.slice(0, RAW_DETAIL_CAP) : text;
  return { html: escapeHtml(body) + (truncated ? "\n… truncated at 100 KB" : ""), truncated };
}

/** Short escaped excerpt (inline diff preview): cap + bare ellipsis marker. */
export function renderEscapedExcerpt(text: string, cap: number): string {
  const cut = text.length > cap;
  return escapeHtml(cut ? text.slice(0, cap) : text) + (cut ? "…" : "");
}
