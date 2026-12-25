// "This chat" beside the conversation, or in a window where the terminal is
// narrow: context use, the plan, and what runs. The content comes from
// `client/chatSidebar.ts`.

import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { SIDEBAR_COPY, type ChatSidebar, type SidebarTarget } from "../../client/chatSidebar.js";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { clickOf } from "./quickClick.js";
import { Scrollbar } from "./scrollbar.js";

const BAR_WIDTH = 20;

export type SidebarAction = SidebarTarget | { readonly kind: "stop"; readonly rowId: string };

export type SidebarViewOptions = {
  theme: Theme;
  content(): ChatSidebar | undefined;
  height(): number;
  scrollbars(): boolean;
  onAction(action: SidebarAction): void;
};

/** `id` is the same after an update, so the selection stays where it was. */
type Entry = { readonly id: string; readonly open?: SidebarAction; readonly stop?: SidebarAction };
type Line = { readonly text: string; readonly entry?: Entry; /** Where "Stop" begins. */ readonly stopFrom?: number };

export class SidebarView implements Component, Focusable {
  focused = false;
  /** Page keys move this pane, not the conversation. */
  readonly capturesViewportInput = true;
  private selected: string | undefined;
  private top = 0;
  /** Bring the selection into view with the next draw. */
  private follow = false;
  private lines: readonly Line[] = [];
  /** The lines before it are the title. */
  private shown: readonly Line[] = [];
  private readonly bar: Scrollbar;

  constructor(private readonly options: SidebarViewOptions) { this.bar = new Scrollbar(options.theme, options.scrollbars); }

  invalidate(): void {}

  private entries(): Entry[] {
    return this.lines.flatMap((line, at) => line.entry === undefined || this.lines[at - 1]?.entry?.id === line.entry.id ? [] : [line.entry]);
  }

  handleInput(data: string): void {
    const entries = this.entries();
    const at = entries.findIndex(entry => entry.id === this.selected);
    const page = Math.max(1, this.options.height() - 2);
    const current = entries[at];
    const select = (to: number): void => {
      this.selected = entries[Math.min(Math.max(to, 0), entries.length - 1)]?.id;
      this.follow = true;
    };
    if (matchesKey(data, "up")) select(at - 1);
    else if (matchesKey(data, "down")) select(at + 1);
    else if (matchesKey(data, "pageUp")) this.top -= page;
    else if (matchesKey(data, "pageDown")) this.top += page;
    else if (matchesKey(data, "enter")) { if (current?.open !== undefined) this.options.onAction(current.open); }
    else if (data === "s" && current?.stop !== undefined) this.options.onAction(current.stop);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const bar = this.bar.mouse(event);
    if (bar !== undefined) {
      if (bar.top !== undefined) this.top = bar.top;
      return { handled: true, render: true, ...(event.type === "press" ? { capture: true } : {}) };
    }
    if (event.type === "wheel") {
      this.top += Math.sign(event.wheelDelta ?? 0) * 2;
      return { handled: true };
    }
    const line = this.shown[event.y];
    const click = line?.entry === undefined ? undefined : clickOf(event);
    if (click === undefined) return undefined;
    if (click === "claim") return { handled: true };
    const { entry, stopFrom } = line!;
    const action = stopFrom !== undefined && event.x >= stopFrom ? entry!.stop : entry!.open;
    if (action !== undefined) this.options.onAction(action);
    return { handled: true };
  }

  render(width: number): string[] {
    const content = this.options.content();
    if (content === undefined) return [];
    const { theme } = this.options;
    const height = Math.max(3, this.options.height());
    const title = cleanLine(content.title);
    const head: Line[] = [
      { text: this.focused ? theme.bold(theme.accent(title)) : theme.bold(title) },
      { text: theme.dim(content.facts.map(cleanLine).join(" · ")) },
    ];
    const fit = height - head.length;
    this.lines = this.body(content, width);
    const overflows = this.lines.length > fit;
    const inner = this.bar.room(width, overflows);
    if (inner < width) this.lines = this.body(content, inner);
    if (this.follow) {
      this.follow = false;
      const first = this.lines.findIndex(line => line.entry?.id === this.selected);
      const size = this.lines.filter(line => line.entry?.id === this.selected).length;
      if (first !== -1) this.top = Math.min(Math.max(this.top, first + size - fit), first);
    }
    this.top = Math.min(Math.max(this.top, 0), Math.max(0, this.lines.length - fit));
    this.shown = [...head, ...this.lines.slice(this.top, this.top + fit)];
    const drawn = this.shown.map((line, at) => {
      const text = truncateToWidth(line.text, at < head.length ? width : inner);
      return this.focused && line.entry !== undefined && line.entry.id === this.selected ? theme.selected(text) : text;
    });
    return this.bar.draw(drawn, head.length, { total: this.lines.length, fit, top: this.top });
  }

  private body(content: ChatSidebar, width: number): Line[] {
    const sections = [this.context(content, width), this.plan(content, width), this.running(content, width)].filter(lines => lines.length > 0);
    if (sections.length === 0) return ["", ...wrapTextWithAnsi(SIDEBAR_COPY.empty, width)].map(text => ({ text: this.options.theme.dim(text) }));
    return sections.flatMap(lines => [{ text: "" }, ...lines]);
  }

  /** The heading on the left, a fact at the right edge. */
  private heading(text: string, fact: string, width: number): string {
    const { theme } = this.options;
    return `${theme.bold(text)}${" ".repeat(Math.max(1, width - visibleWidth(text) - visibleWidth(fact)))}${theme.dim(fact)}`;
  }

  private context({ context }: ChatSidebar, width: number): Line[] {
    if (context === undefined) return [];
    const { theme } = this.options;
    const { share, tokens, cost, full } = context;
    const style = full ? theme.warning : theme.accent;
    const size = Math.min(BAR_WIDTH, width - 5);
    const filled = Math.min(size, Math.round((share ?? 0) * size));
    return [
      { text: this.heading(SIDEBAR_COPY.context, "", width) },
      ...(share === undefined ? [] : [{ text: `${style("█".repeat(filled))}${theme.dim("░".repeat(size - filled))} ${Math.round(share * 100)}%` }]),
      ...[tokens, cost].filter(text => text !== "").map(text => ({ text: cleanLine(text) })),
      ...(full ? [{ text: theme.warning(SIDEBAR_COPY.full) }] : []),
    ];
  }

  private plan({ plan }: ChatSidebar, width: number): Line[] {
    if (plan === undefined) return [];
    const { theme } = this.options;
    const entry: Entry = { id: "plan", open: { kind: "row", rowId: plan.rowId } };
    return [
      { text: this.heading(SIDEBAR_COPY.plan, plan.progress, width), entry },
      ...(plan.text === undefined ? [] : wrapTextWithAnsi(cleanLine(plan.text), width).map(text => ({ text, entry }))),
      ...plan.entries.flatMap(({ content, status, glyph }) => {
        const sign = cleanLine(glyph);
        const indent = visibleWidth(sign) + 1;
        const style = status === "in_progress" ? theme.accent : status === "completed" || status === "cancelled" ? theme.dim : (text: string) => text;
        return wrapTextWithAnsi(cleanLine(content), Math.max(1, width - indent)).map((text, at) => ({ text: style(`${at === 0 ? `${sign} ` : " ".repeat(indent)}${text}`), entry }));
      }),
    ];
  }

  private running({ running }: ChatSidebar, width: number): Line[] {
    if (running.length === 0) return [];
    const { theme } = this.options;
    return [
      { text: this.heading(SIDEBAR_COPY.running, String(running.length), width) },
      ...running.flatMap(({ key, label, about, depth, needsInput, target, stopRowId }): Line[] => {
        const indent = "  ".repeat(Math.min(depth, 3));
        const entry: Entry | undefined = target === undefined && stopRowId === undefined ? undefined : {
          id: key, ...(target === undefined ? {} : { open: target }), ...(stopRowId === undefined ? {} : { stop: { kind: "stop", rowId: stopRowId } }),
        };
        const stop = stopRowId === undefined ? "" : ` ${SIDEBAR_COPY.stop}`;
        const stopFrom = width - stop.length;
        const first = `${truncateToWidth(`${indent}${cleanLine(label)}`, Math.max(1, stopFrom), "…", true)}${theme.accent(stop)}`;
        const second = `${indent}${cleanLine(about)}`;
        return [
          { text: first, ...(entry === undefined ? {} : { entry }), ...(stop === "" ? {} : { stopFrom }) },
          { text: needsInput ? theme.warning(second) : theme.dim(second), ...(entry === undefined ? {} : { entry }) },
        ];
      }),
    ];
  }
}
