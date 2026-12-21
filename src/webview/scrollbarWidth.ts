// Shared chat/child shell scrollbar gutter sync: keeps `--chat-scrollbar-width`
// aligned with the transcript scrollbar so the bottom region tracks its edge.

type StyleTarget = { style?: { setProperty?: (name: string, value: string) => void } };
type LayoutBox = { offsetWidth: number; clientWidth: number };

/** Write `--chat-scrollbar-width` from `timeline` (or reset to 0px without one). */
export function syncScrollbarWidth(app: StyleTarget, timeline: LayoutBox | null): void {
  const appStyle = app.style;
  if (appStyle === undefined || typeof appStyle.setProperty !== "function") return;
  if (timeline === null) {
    appStyle.setProperty("--chat-scrollbar-width", "0px");
    return;
  }
  const width = timeline.offsetWidth - timeline.clientWidth;
  if (!Number.isFinite(width) || width < 0) return;
  appStyle.setProperty("--chat-scrollbar-width", `${width}px`);
}
