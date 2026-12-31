// "This chat" beside the conversation, or in a window where the terminal is
// narrow: context use, the plan, what runs, what waits to be sent,
// and the uncommitted changes. The content comes from `client/chatSidebar.ts`.

import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { sidebarSections, type ChatSidebar, type SidebarSection, type SidebarSectionId, type SidebarTarget } from "../../client/chatSidebar.js";
import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import { foldSign } from "../foldSign.js";
import { cleanLine } from "../sanitize.js";
import type { Theme } from "../theme.js";
import { buttonAt, buttonRow, buttonsWidth, MANAGE_QUEUE, type ButtonSpot, type QueueButton } from "./buttonRow.js";
import { clickOf } from "./quickClick.js";
import { Scrollbar } from "./scrollbar.js";

const BAR_WIDTH = 20;

export type SidebarAction = SidebarTarget | { readonly kind: "stop"; readonly rowId: string } | { readonly kind: "queue"; readonly run: QueueButton["run"] };

type SidebarViewOptions = {
  theme: Theme;
  content(): ChatSidebar | undefined;
  height(): number;
  scrollbars(): boolean;
  /** Which sections are folded. */
  folded(): ReadonlySet<string>;
  onToggleFold(id: string): void;
  onAction(action: SidebarAction): void;
};

/** `id` is the same after an update, so the selection stays where it was. */
type Entry = { readonly id: string; readonly open?: SidebarAction; readonly stop?: SidebarAction; readonly buttons?: readonly QueueButton[]; readonly toggle?: string };
type Line = { readonly text: string; readonly entry?: Entry; /** Where "Stop" begins. */ readonly stopFrom?: number; readonly buttons?: readonly ButtonSpot[] };

export class SidebarView implements Component, Focusable {
  focused = false;
  /** Page keys move this pane, not the conversation. */
  readonly capturesViewportInput = true;
  private selected: string | undefined;
  /** Its place in the list, for when it goes away. */
  private selectedAt = 0;
  /** The chosen button of a line of buttons. */
  private button = 0;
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
    let at = entries.findIndex(entry => entry.id === this.selected);
    if (at === -1 && this.selected !== undefined && entries.length > 0) {
      // A removed message: the one in its place takes over.
      at = Math.min(this.selectedAt, entries.length - 1);
      this.selected = entries[at]!.id;
    }
    const page = Math.max(1, this.options.height() - 2);
    const current = entries[at];
    const select = (to: number): void => {
      this.selectedAt = Math.min(Math.max(to, 0), entries.length - 1);
      this.selected = entries[this.selectedAt]?.id;
      this.button = 0;
      this.follow = true;
    };
    if (matchesKey(data, "up")) select(at - 1);
    else if (matchesKey(data, "down")) select(at + 1);
    else if (matchesKey(data, "pageUp")) this.top -= page;
    else if (matchesKey(data, "pageDown")) this.top += page;
    else if (current?.buttons !== undefined && (matchesKey(data, "left") || matchesKey(data, "right"))) {
      const last = current.buttons.length - 1;
      this.button = Math.min(Math.max(Math.min(this.button, last) + (matchesKey(data, "left") ? -1 : 1), 0), last);
    } else if (matchesKey(data, "enter") && current?.buttons !== undefined) {
      const chosen = current.buttons[Math.min(this.button, current.buttons.length - 1)];
      this.selectedAt = at;
      if (chosen !== undefined) this.options.onAction({ kind: "queue", run: chosen.run });
    } else if (matchesKey(data, "enter") && current?.toggle !== undefined) {
      // Explicitly: the fallback for removed entries goes by index.
      if (at !== -1) select(at);
      this.options.onToggleFold(current.toggle);
    } else if (matchesKey(data, "enter")) { if (current?.open !== undefined) this.options.onAction(current.open); }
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
    const { entry, stopFrom, buttons } = line!;
    if (entry!.toggle !== undefined) {
      const entries = this.entries();
      const at = entries.findIndex(candidate => candidate.id === entry!.id);
      this.selected = entry!.id;
      this.selectedAt = at === -1 ? Math.min(this.selectedAt, Math.max(0, entries.length - 1)) : at;
      this.button = 0;
      this.follow = true;
      this.options.onToggleFold(entry!.toggle);
      return { handled: true };
    }
    if (buttons !== undefined) {
      const at = buttonAt(buttons, event.x);
      const pressed = at === undefined ? undefined : entry!.buttons?.[at];
      if (pressed !== undefined) this.options.onAction({ kind: "queue", run: pressed.run });
      return { handled: true };
    }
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
      if (line.buttons !== undefined) return text;
      return this.focused && line.entry !== undefined && line.entry.id === this.selected ? theme.selected(text) : text;
    });
    return this.bar.draw(drawn, head.length, { total: this.lines.length, fit, top: this.top });
  }

  private body(content: ChatSidebar, width: number): Line[] {
    const headings = sidebarSections(content);
    const folded = this.options.folded();
    const sections = headings.map((heading): Line[] => {
      if (heading.bare === true) return this.headingLines(heading, false, width);
      const isFolded = folded.has(heading.id);
      const body = isFolded ? [] : this.sectionBody(heading.id, content, width);
      return [...this.headingLines(heading, isFolded, width), ...body];
    });
    if (sections.length === 0) return ["", ...wrapTextWithAnsi(SHARED_TERMS.sidebar.empty, width)].map(text => ({ text: this.options.theme.dim(text) }));
    return sections.flatMap(lines => [{ text: "" }, ...lines]);
  }

  private sectionBody(id: SidebarSectionId, content: ChatSidebar, width: number): Line[] {
    switch (id) {
      case "context": return this.context(content.context!, width);
      case "quota": return this.quota(content.quota!, width);
      case "queue": return this.queue(content.queue!, width);
      case "plan": return this.plan(content.plan!, width);
      case "running": return this.running(content.running, width);
      case "changes": return this.changes(content.changes!, width);
    }
  }

  /** A heading is an entry: Enter or a click folds or unfolds it. The warning
   * belongs to the heading only while folded, on its own line when it does not fit. */
  private headingLines(section: SidebarSection, folded: boolean, width: number): Line[] {
    const { theme } = this.options;
    const label = `${section.bare === true ? "  " : foldSign(!folded)}${cleanLine(section.label)}`;
    const fact = cleanLine(section.fact);
    const warning = folded && section.warning !== undefined ? cleanLine(section.warning) : "";
    const entry: Entry = { id: `fold:${section.id}`, toggle: section.id };
    const line = (words: string): string => {
      const styled = `${theme.bold(label)}${words === "" ? "" : ` ${theme.warning(words)}`}`;
      if (fact === "") return styled;
      const used = visibleWidth(label) + (words === "" ? 0 : 1 + visibleWidth(words));
      return `${styled}${" ".repeat(Math.max(1, width - used - visibleWidth(fact)))}${theme.dim(fact)}`;
    };
    const used = visibleWidth(label) + (warning === "" ? 0 : 1 + visibleWidth(warning));
    if (section.bare === true) return [{ text: line("") }];
    const fits = warning === "" || used + (fact === "" ? 0 : 1 + visibleWidth(fact)) <= width;
    if (fits) return [{ text: line(warning), entry }];
    return [{ text: line(""), entry }, { text: theme.warning(warning), entry }];
  }

  private context(context: NonNullable<ChatSidebar["context"]>, width: number): Line[] {
    const { theme } = this.options;
    const { share, tokens, cost, full } = context;
    const style = full ? theme.warning : theme.accent;
    return [
      ...(share === undefined ? [] : [{ text: this.meter(share, `${Math.round(share * 100)}%`, style, width) }]),
      ...[tokens, cost].filter(text => text !== "").map(text => ({ text: cleanLine(text) })),
      ...(full ? [{ text: theme.warning(SHARED_TERMS.sidebar.nearlyFull) }] : []),
    ];
  }

  private meter(share: number, percent: string, style: (text: string) => string, width: number): string {
    const size = Math.max(1, Math.min(BAR_WIDTH, width - 5));
    const filled = Math.min(size, Math.round(share * size));
    return `${style("█".repeat(filled))}${this.options.theme.dim("░".repeat(size - filled))} ${percent}`;
  }

  private quota(quota: NonNullable<ChatSidebar["quota"]>, width: number): Line[] {
    const { theme } = this.options;
    return [
      ...quota.flatMap(({ label, percent, share, about, warn }): Line[] => [
        { text: truncateToWidth(cleanLine(label), width, "…") },
        ...(share === undefined ? [] : [{ text: this.meter(share, percent, warn ? theme.warning : theme.accent, width) }]),
        ...(about === "" ? [] : wrapTextWithAnsi(cleanLine(about), width).map(line => ({ text: theme.dim(line) }))),
      ]),
    ];
  }

  private plan(plan: NonNullable<ChatSidebar["plan"]>, width: number): Line[] {
    const { theme } = this.options;
    const entry: Entry = { id: "plan", open: { kind: "row", rowId: plan.rowId } };
    return [
      ...(plan.text === undefined ? [] : wrapTextWithAnsi(cleanLine(plan.text), width).map(text => ({ text, entry }))),
      ...plan.entries.flatMap(({ content, status, glyph }) => {
        const sign = cleanLine(glyph);
        const indent = visibleWidth(sign) + 1;
        const style = status === "in_progress" ? theme.accent : status === "completed" || status === "cancelled" ? theme.dim : (text: string) => text;
        return wrapTextWithAnsi(cleanLine(content), Math.max(1, width - indent)).map((text, at) => ({ text: style(`${at === 0 ? `${sign} ` : " ".repeat(indent)}${text}`), entry }));
      }),
    ];
  }

  private running(running: ChatSidebar["running"], width: number): Line[] {
    const { theme } = this.options;
    return [
      ...running.flatMap(({ key, label, about, depth, needsInput, target, stopRowId }): Line[] => {
        const indent = "  ".repeat(Math.min(depth, 3));
        const entry: Entry | undefined = target === undefined && stopRowId === undefined ? undefined : {
          id: key, ...(target === undefined ? {} : { open: target }), ...(stopRowId === undefined ? {} : { stop: { kind: "stop", rowId: stopRowId } }),
        };
        const stop = stopRowId === undefined ? "" : ` ${SHARED_TERMS.stop}`;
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

  private changes({ files, more, worktrees = [] }: NonNullable<ChatSidebar["changes"]>, width: number): Line[] {
    const { theme } = this.options;
    return [
      ...wrapTextWithAnsi(SHARED_TERMS.sidebar.changesScope, width).map(text => ({ text: theme.dim(text) })),
      ...files.map(({ path, name, about, letter }): Line => ({
        text: truncateToWidth(`${theme.accent(letter)} ${cleanLine(name)}${about === "" ? "" : `  ${theme.dim(cleanLine(about))}`}`, width, "…"),
        entry: { id: `change:${path}`, open: { kind: "changes", path } },
      })),
      ...(more === 0 ? [] : [{ text: SHARED_TERMS.sidebar.moreFiles({ count: more }), entry: { id: "changes:more", open: { kind: "changes" } } } satisfies Line]),
      ...worktrees.map(({ name, path, fact }): Line => ({
        text: truncateToWidth(`${cleanLine(SHARED_TERMS.worktreeNamed({ name }))}  ${theme.dim(fact)}`, width, "…"),
        entry: { id: `worktree:${path}`, open: { kind: "changes" } },
      })),
    ];
  }

  /** Buttons in one line; Left and Right choose one, Enter presses it. */
  private buttons(id: string, actions: readonly QueueButton[], indent: number): Line[] {
    if (actions.length === 0) return [];
    const chosen = this.focused && this.selected === id ? Math.min(this.button, actions.length - 1) : undefined;
    const { text, spots } = buttonRow(this.options.theme, actions.map(({ label }) => label), indent, chosen);
    return [{ text: `${" ".repeat(indent)}${text}`, buttons: spots, entry: { id, buttons: actions } }];
  }

  private queue(queue: NonNullable<ChatSidebar["queue"]>, width: number): Line[] {
    const { theme } = this.options;
    const { rows, actions } = queue;
    // Cut buttons could not be pressed: one for the whole list replaces them.
    const tight = [actions, ...rows.map(row => row.actions)].some(own => buttonsWidth(own) > width);
    return [
      ...this.buttons("queue", tight ? [MANAGE_QUEUE] : actions, 0),
      ...rows.flatMap(({ id, text, state, held, actions: own }): Line[] => [
        { text: truncateToWidth(cleanLine(text), width, "…") },
        ...(state === "" ? [] : wrapTextWithAnsi(state, Math.max(1, width - 2)).map(line => ({ text: `  ${held ? theme.warning(line) : theme.dim(line)}` }))),
        ...this.buttons(`queued:${id}`, tight ? [] : own, 2),
      ]),
    ];
  }
}
