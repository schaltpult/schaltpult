import assert from "node:assert/strict";

/**
 * Independent safe-output oracle: validates actual host HTML the way a
 * browser-consuming sink would see it, without reference to renderMarkdown.
 * Extracts real tags/attributes instead of whole-output substring bans, so
 * harmless escaped payload text is never rejected.
 */

export type UnsafeFinding = { tag: string; attribute: string; value: string; reason: string };

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

/** Collect every safety violation in a host-rendered HTML string. */
export function unsafeFindings(html: string): UnsafeFinding[] {
  const findings: UnsafeFinding[] = [];
  const tags = html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g);
  for (const tag of tags) {
    const name = tag[1].toLowerCase();
    const attrs = tag[2];
    if (name === "script") {
      findings.push({ tag: name, attribute: "<script>", value: tag[0], reason: "script element present" });
      continue;
    }
    for (const attr of attrs.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      const attribute = attr[1].toLowerCase();
      const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
      if (attribute.startsWith("on")) {
        findings.push({ tag: name, attribute, value, reason: "event-handler attribute" });
      }
      if (attribute === "href" || attribute === "src") {
        let protocol: string | null = null;
        try {
          protocol = new URL(value).protocol;
        } catch {
          protocol = null;
        }
        if (protocol === null || !ALLOWED_PROTOCOLS.has(protocol)) {
          findings.push({ tag: name, attribute, value, reason: "non-http(s) URL attribute" });
        }
      }
    }
  }
  return findings;
}

/** Assert host HTML contains only safe tags, attributes and URL values. */
export function assertSafeHtml(html: string | undefined, context?: string): void {
  const findings = unsafeFindings(html ?? "");
  assert.ok(
    findings.length === 0,
    `unsafe HTML${context ? ` (${context})` : ""}: ${JSON.stringify(findings)}\nhtml: ${html}`,
  );
}
