// CSS attribute-selector escaping for webview queries (moved out of timelineView.ts).

export function cssEscape(s: string): string {
  return s.replace(/["\\]/g, "\\$&");
}
