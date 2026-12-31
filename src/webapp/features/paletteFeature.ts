// 8F5: the command palette out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state. Escape stays in main's one document listener; the palette
// only owns its toggle and the Ctrl-K listener.

import type { ProjectGroup } from "../../agentOverview/projectFeed.js";
import type { OtherTarget } from "../../webview/overviewGroups.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../../presentation/commandCopy.js";
import { SAVED_PROMPTS_COPY } from "../../presentation/savedPromptsView.js";
import { pressed } from "../../webview/shortcuts.js";
import { SHORTCUTS_COPY } from "../shortcutsDialog.js";
import { isThemeId, THEMES } from "../../presentation/themes.js";
import type { ThemeChoice } from "../appearance.js";
import { createCommandPalette, type PaletteEntry } from "../commandPalette.js";
import { isNarrow } from "../viewport.js";
import { compareRecents } from "../recentOrder.js";
import type {
  ViewPort,
  ConnectionPort,
  CatalogPort,
  DrawerPort,
} from "../featurePorts.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. The launcher entries are callbacks because the launcher and the
 * project catalog are separate modules. */
type PaletteFeatureCtx = ViewPort
  & Pick<ConnectionPort, "connectionIsUsable" | "lastOverviewSnapshot">
  & Pick<CatalogPort, "recentRecords" | "catalogEntries" | "launcherEntries">
  & Pick<DrawerPort, "openDrawer"> & {
  /** Ends the shortcut. */
  readonly signal: AbortSignal;
  chatIsLive(): boolean;
  /** Of the displayed chat. */
  openSavedPrompts?(): void;
  requestRootActivation(chatId: string): void;
  otherProjects?(): readonly ProjectGroup[];
  openOther?(target: OtherTarget): void;
  openRecent(projectId: string): Promise<void>;
  openLauncher(sourceChatId?: string): void;
  selectLauncherAgent(agentKey: string, card?: HTMLButtonElement): void;
  focusLauncherChoice(): void;
  setThemeChoice(next: ThemeChoice): void;
  openShortcuts(): void;
  /** Open the reset-all dialog (it never resets directly). */
  openReset(): void;
};

type PaletteFeature = {
  dispose(): void;
  mount(): void;
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
};

export function createPaletteFeature(ctx: PaletteFeatureCtx): PaletteFeature {
  const shell = ctx.shell;

  // --- 7.3: the command palette ----------------------------------------------
  // One modal over every local surface. Entries are read on each open and on
  // every keystroke, so the catalog, the rail snapshot and the appearance choice
  // are always current; activation reuses the existing paths.
  const palette = createCommandPalette({
    entries: paletteEntries,
    onActivate: activatePaletteEntry,
    onRequestClose: () => closePalette(true),
  });

  function openPalette(): void {
    if (palette.isOpen()) return;
    ctx.escapeStack.open("palette", () => closePalette(true));
    palette.open();
  }

  function closePalette(restoreFocus = true): void {
    if (!palette.isOpen()) return;
    ctx.escapeStack.close("palette");
    palette.close(restoreFocus);
  }

  function paletteEntryValue(entry: PaletteEntry): string {
    const separator = entry.id.indexOf(":");
    return separator < 0 ? entry.id : entry.id.slice(separator + 1);
  }

  function paletteEntries(): PaletteEntry[] {
    const recentRecords = ctx.recentRecords();
    const lastOverviewSnapshot = ctx.lastOverviewSnapshot();
    const selection = ctx.session.selection;
    const catalogEntries = ctx.catalogEntries();
    const entries: PaletteEntry[] = [];
    for (const record of [...recentRecords].sort(compareRecents)) {
      // Beside a chat its own project is open already.
      if (ctx.chatIsLive() && selection.kind === "present" && record.id === selection.projectId) continue;
      entries.push({
        id: `project:${record.id}`,
        kind: "project",
        title: record.displayName,
        detail: record.canonicalDir,
        keywords: COMMAND_COPY["projects.open"].label.toLowerCase(),
      });
    }
    for (const card of lastOverviewSnapshot?.cards ?? []) {
      entries.push({
        id: `conversation:${card.chatId}`,
        kind: "conversation",
        title: card.title,
        detail: `${card.agentDisplayName} · ${card.directoryLabel}`,
        keywords: "open conversation chat",
      });
    }
    for (const group of ctx.otherProjects?.() ?? []) {
      for (const card of group.cards) {
        entries.push({
          id: `other-conversation:${JSON.stringify([group.projectId, card.chatId])}`,
          kind: "conversation",
          title: card.title,
          detail: `Project ${group.name} · ${card.agentDisplayName}`,
          keywords: "open conversation chat project",
        });
      }
    }
    if (ctx.connectionIsUsable() && selection.kind === "present" && catalogEntries?.projectId === selection.projectId) {
      for (const agent of ctx.launcherEntries(catalogEntries.entries)) {
        entries.push({
          id: `new-conversation:${agent.agentKey}`,
          kind: "new-conversation",
          title: COMMAND_COPY["chat.newWithAgent"].withAgent({ agent: agent.displayName }),
          detail: agent.description ?? agent.title,
          keywords: "new conversation launcher start agent",
        });
      }
    }
    if (ctx.chatIsLive() && ctx.openSavedPrompts !== undefined) {
      entries.push({ id: "panel:saved-prompts", kind: "panel", title: SAVED_PROMPTS_COPY.title, detail: SAVED_PROMPTS_COPY.help, keywords: "prompt template snippet insert message" });
    }
    // A narrow window has tabs in place of the left pane.
    if (!isNarrow()) {
      entries.push({ id: "panel:left", kind: "panel", title: SHARED_TERMS.panels.agentsAndChats, detail: "Show or hide the left pane", keywords: "panel toggle sidebar left pane" });
    }
    entries.push(
      { id: "panel:files", kind: "panel", title: COMMAND_COPY["panel.files"].label, detail: "Toggle the Files panel", keywords: "panel toggle" },
      { id: "panel:projects", kind: "panel", title: SHARED_TERMS.panels.projects, detail: `Toggle the ${SHARED_TERMS.panels.projects} panel`, keywords: "panel toggle project" },
      { id: "panel:agent-management", kind: "panel", title: COMMAND_COPY["panel.agentDefinitions"].label, detail: "Manage agent definitions", keywords: "panel toggle agents definitions" },
      { id: "panel:settings", kind: "panel", title: SHARED_TERMS.panels.settings, detail: `Toggle the ${SHARED_TERMS.panels.settings} panel`, keywords: "panel toggle preferences appearance" },
      { id: "panel:diagnostics", kind: "panel", title: SHARED_TERMS.panels.diagnostics, detail: `Toggle the ${SHARED_TERMS.panels.diagnostics} panel`, keywords: "panel toggle logs" },
      { id: "panel:shortcuts", kind: "panel", title: COMMAND_COPY["panel.keyboardShortcuts"].label, detail: SHORTCUTS_COPY.help, keywords: "keys keyboard hotkeys help" },
      { id: "panel:reset-all", kind: "panel", title: withEllipsis(COMMAND_COPY["panel.resetSettings"].label), detail: "Remove all Schaltpult settings and state", keywords: "reset clear remove settings state destructive" },
      { id: "panel:messages", kind: "panel", title: COMMAND_COPY["panel.messages"].label, detail: "Current and recent messages", keywords: "messages notices errors status recent current" },
    );
    for (const theme of THEMES) {
      entries.push({
        id: `theme:${theme.id}`,
        kind: "theme",
        title: `Theme: ${theme.label}`,
        detail: theme.id === "mocha"
          ? "Dark palette (default)"
          : `${theme.scheme === "dark" ? "Dark" : "Light"} palette`,
        // The id is an ASCII alias ("frappe" for Frappé).
        keywords: `appearance ${theme.id}`,
      });
    }
    entries.push({ id: "theme:system", kind: "theme", title: "Theme: System", detail: "Follows the OS setting", keywords: "appearance" });
    return entries;
  }

  function activatePaletteEntry(entry: PaletteEntry): void {
    // The palette is outside #app, so connection gating does not reach its
    // entries: a launcher start is refused here while the connection is down.
    if (entry.kind === "new-conversation" && !ctx.connectionIsUsable()) return;
    const value = paletteEntryValue(entry);
    // Focus returns to the invoking control before the action moves the surface,
    // so a launcher opened from here captures its usual restore target.
    closePalette(true);
    if (entry.kind === "project") { void ctx.openRecent(value); return; }
    if (entry.id.startsWith("other-conversation:")) {
      const [projectId, chatId] = JSON.parse(value) as [string, string];
      ctx.openOther?.({ projectId, chatId });
      return;
    }
    if (entry.kind === "conversation") { ctx.requestRootActivation(value); return; }
    if (entry.kind === "new-conversation") {
      ctx.openLauncher();
      ctx.selectLauncherAgent(value);
      ctx.focusLauncherChoice();
      return;
    }
    if (entry.kind === "panel") {
      // Files is a docked column on wide screens and a drawer on narrow ones;
      // the header toggle owns that choice, so the palette presses it.
      if (value === "saved-prompts") ctx.openSavedPrompts?.();
      else if (value === "shortcuts") ctx.openShortcuts();
      else if (value === "reset-all") ctx.openReset();
      else if (value === "left") (shell.sizes().railHidden ? shell.regions.leftPaneShow : shell.regions.leftPaneClose).click();
      else if (value === "files") shell.regions.filesToggle.click();
      // The message list is the bottom bar's own overlay: open it and focus its tab.
      else if (value === "messages") shell.messages.open("current");
      else if (value === "projects" || value === "settings" || value === "agent-management" || value === "diagnostics") ctx.openDrawer(value);
      return;
    }
    ctx.setThemeChoice(value === "system" || isThemeId(value) ? value : "mocha");
  }

  function mount(): void {
    shell.regions.paletteToggle.addEventListener("click", () => openPalette());
    document.addEventListener("keydown", event => {
      if (!pressed("palette", event)) return;
      event.preventDefault();
      if (palette.isOpen()) return;
      openPalette();
    }, { signal: ctx.signal });
  }

  return {
    dispose: () => palette.dispose(),
    mount,
    open: openPalette,
    close: closePalette,
    isOpen: () => palette.isOpen(),
  };
}
