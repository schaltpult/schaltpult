// Where the one chat surface lives: the sidebar Chat view or an editor tab. This is
// the location state machine; it owns the tab's lifecycle, the remembered location
// (workspaceState), the `schaltpult.defaultChatLocation` setting fallback and the
// `schaltpult.chatInEditor` context key, and talks to the panel controller through
// three ports (attach / detach / current), so everything per-surface stays in
// panel.ts. vscode-free: tests drive it with fakes.
//
// Invariant: the user can always reach the chat. The key hides the sidebar view
// only while a tab is attached (or, briefly after activation, while a restored tab
// is awaited); every failure path shows the sidebar instead.

import type { Log } from "../util/log.js";
import type { ChatSurface } from "./chatSurface.js";

export type ChatLocation = "sidebar" | "editor";

/** The `schaltpult.defaultChatLocation` setting; malformed values mean the sidebar. */
export function normalizeChatLocation(raw: unknown): ChatLocation {
  return raw === "editor" ? "editor" : "sidebar";
}

export const CHAT_LOCATION_STATE_KEY = "schaltpult.chatLocation";
export const CHAT_IN_EDITOR_CONTEXT_KEY = "schaltpult.chatInEditor";
export const CHAT_PANEL_VIEW_TYPE = "schaltpult.chat.panel";
/** How long a remembered editor location waits for VS Code to hand back the restored
 * tab before the sidebar view is shown instead. */
const CHAT_RESTORE_GRACE_MS = 4000;

/** Storage seam over `context.workspaceState`. */
type LocationMemento = {
  get(key: string): unknown;
  update(key: string, value: unknown): Thenable<void> | void;
};

export type ChatLocationDeps = {
  state: LocationMemento;
  /** `schaltpult.defaultChatLocation` in workspaces with no remembered location. */
  defaultLocation?: ChatLocation;
  setContext(key: string, on: boolean): Thenable<unknown> | void;
  /** Show and focus the sidebar Chat view. */
  focusSidebar(): Thenable<unknown> | void;
  /** True while the attached surface is the visible sidebar view. */
  sidebarVisible(): boolean;
  /** Create the editor tab in the active group. `preserveFocus` leaves keyboard focus
   * where it is. Throws on failure. */
  createTab(options: { preserveFocus: boolean }): ChatSurface;
  /** Make `surface` THE chat surface (replaying the current view into it). */
  attach(surface: ChatSurface, state: unknown): void;
  /** Retire `surface` if it is the attached one. */
  detach(surface: ChatSurface): void;
  log: Log;
  graceMs?: number;
  /** Schedules the restore-grace fallback; production uses setTimeout with unref. */
  schedule?(run: () => void, ms: number): unknown;
  /** Cancels a handle from `schedule`; production uses clearTimeout. */
  cancel?(handle: unknown): void;
};

export type ChatLocationController = {
  /** The effective location: the sidebar after the tab was closed in this window, else the
   * remembered one, else the setting default. */
  location(): ChatLocation;
  /** True while an editor tab is the chat surface. */
  hasTab(): boolean;
  /** True when resolving the Chat view should open the tab: the default is the editor, the
   * user has not moved the chat to the sidebar or closed its tab, and no tab is attached or awaited. */
  usesEditorDefault(): boolean;
  /** Set the context key from the remembered location; call once at activation. */
  start(): void;
  openInEditor(options?: { focus?: boolean }): Promise<void>;
  /** A settings edit: replaces the default and supersedes the remembered location. */
  setDefaultLocation(next: ChatLocation): void;
  /** Close the tab and show the sidebar view; `focus` false = leave focus alone. */
  moveToSidebar(options?: { focus?: boolean }): Promise<void>;
  /** `revealPanel`: the tab when the chat lives there, otherwise the sidebar view. */
  reveal(): Promise<void>;
  /** A restored tab (window reload) re-attaches as the one surface. */
  adoptRestored(tab: ChatSurface, state: unknown): void;
  /** Reset-all: later location writes are dropped (one-way). */
  latch(): void;
  /** Extension/window shutdown: a tab disposed from now on is not the user closing it. */
  dispose(): void;
};

function readRemembered(raw: unknown): ChatLocation | undefined {
  return raw === "sidebar" || raw === "editor" ? raw : undefined;
}

export function createChatLocation(deps: ChatLocationDeps): ChatLocationController {
  const { log } = deps;
  let remembered = readRemembered(deps.state.get(CHAT_LOCATION_STATE_KEY));
  let defaultLocation: ChatLocation = deps.defaultLocation ?? "sidebar";
  /** The user closed the tab: the sidebar has the chat until the window is reloaded. */
  let tabClosed = false;
  let tab: ChatSurface | undefined;
  let tabListener: { dispose(): void } | undefined;
  let latched = false;
  let shuttingDown = false;
  let graceTimer: unknown;

  function setKey(on: boolean): Promise<void> {
    const failed = (error: unknown): void => log.warn(`chat location: setContext failed: ${String(error)}`);
    try {
      return Promise.resolve(deps.setContext(CHAT_IN_EDITOR_CONTEXT_KEY, on)).then(() => undefined, failed);
    } catch (error) {
      failed(error);
      return Promise.resolve();
    }
  }

  const effective = (): ChatLocation => tabClosed ? "sidebar" : remembered ?? defaultLocation;

  /** `undefined` forgets the location: the setting decides in the next window. */
  function persist(next: ChatLocation | undefined): void {
    remembered = next;
    tabClosed = false;
    if (latched) return;
    Promise.resolve(deps.state.update(CHAT_LOCATION_STATE_KEY, next)).catch((error) =>
      log.warn(`chat location: could not remember location: ${String(error)}`));
  }

  function clearGrace(): void {
    if (graceTimer === undefined) return;
    if (deps.cancel !== undefined) deps.cancel(graceTimer);
    else clearTimeout(graceTimer as ReturnType<typeof setTimeout>);
    graceTimer = undefined;
  }

  /** Forget the tab without disposing it (identity guard: later events are inert). */
  function forgetTab(): ChatSurface | undefined {
    const old = tab;
    tab = undefined;
    tabListener?.dispose();
    tabListener = undefined;
    return old;
  }

  function adopt(next: ChatSurface, state: unknown): void {
    clearGrace();
    tab = next;
    tabListener = next.onDidDispose(() => onTabDisposed(next));
    deps.attach(next, state);
    persist("editor");
    void setKey(true);
    log.info("chat location: sidebar -> editor");
  }

  function onTabDisposed(disposed: ChatSurface): void {
    if (tab !== disposed) return; // a tab we already retired, or a duplicate
    forgetTab();
    deps.detach(disposed);
    // Window/extension shutdown disposes tabs too; that is not the user closing it.
    if (shuttingDown) return;
    log.info("chat location: tab closed, editor -> sidebar");
    persist(undefined);
    tabClosed = true;
    void setKey(false); // the sidebar view returns without taking focus
  }

  async function fallbackToSidebar(focus = true): Promise<void> {
    await setKey(false);
    if (focus) await deps.focusSidebar();
  }

  async function openInEditor(options?: { focus?: boolean }): Promise<void> {
    if (tab !== undefined) {
      tab.reveal(options?.focus === false);
      return;
    }
    let created: ChatSurface;
    try {
      created = deps.createTab({ preserveFocus: options?.focus === false });
    } catch (error) {
      log.error(`chat location: cannot create the editor tab, staying in the sidebar: ${String(error)}`);
      await fallbackToSidebar(options?.focus !== false);
      return;
    }
    adopt(created, undefined);
  }

  async function toSidebar(remember: ChatLocation | undefined, focus: boolean): Promise<void> {
    clearGrace();
    if (tab !== undefined) log.info("chat location: editor -> sidebar");
    persist(remember);
    // The tab is retired before the key flips: the flip can resolve the sidebar view
    // before setContext settles, and that resolve must find no tab.
    const old = forgetTab();
    if (old !== undefined) {
      deps.detach(old);
      old.dispose();
    }
    // The key flips before the focus command, or the view would still be hidden.
    await setKey(false);
    if (focus) await deps.focusSidebar();
  }

  const moveToSidebar = (options?: { focus?: boolean }): Promise<void> =>
    toSidebar("sidebar", options?.focus !== false);

  return {
    location: effective,
    hasTab: () => tab !== undefined,
    usesEditorDefault: () => defaultLocation === "editor" && effective() === "editor"
      && tab === undefined && graceTimer === undefined,
    start() {
      if (remembered !== "editor") {
        void setKey(false);
        return;
      }
      // The tab comes back through the serializer, shortly after activation. Until it
      // does, keep the sidebar hidden only for a grace period: a tab that never
      // arrives must not leave the chat unreachable.
      void setKey(true);
      const schedule = deps.schedule ?? ((run: () => void, ms: number) => {
        const timer = setTimeout(run, ms);
        timer.unref?.();
        return timer;
      });
      graceTimer = schedule(() => {
        graceTimer = undefined;
        if (tab !== undefined) return;
        log.info("chat location: no editor tab was restored, showing the sidebar view");
        void setKey(false);
      }, deps.graceMs ?? CHAT_RESTORE_GRACE_MS);
    },
    openInEditor,
    setDefaultLocation(next) {
      defaultLocation = next;
      if (latched) return;
      if (next === "editor") {
        if (tab === undefined) void openInEditor({ focus: false });
        else persist("editor");
        return;
      }
      void toSidebar(undefined, false);
    },
    moveToSidebar,
    reveal() {
      if (tab !== undefined) {
        tab.reveal(false);
        return Promise.resolve();
      }
      if (effective() === "editor") {
        // The grace period ended with the sidebar showing and no restored
        // tab: keep the chat where the user can see it. A default editor has
        // no restored tab to await: revealing opens the tab.
        if (remembered !== undefined && graceTimer === undefined && deps.sidebarVisible()) {
          return Promise.resolve(deps.focusSidebar()).then(() => undefined);
        }
        return openInEditor();
      }
      return Promise.resolve(deps.focusSidebar()).then(() => undefined);
    },
    adoptRestored(restored, state) {
      if (tab !== undefined) {
        log.info("chat location: duplicate restored tab disposed");
        restored.dispose();
        return;
      }
      adopt(restored, state);
    },
    latch() {
      latched = true;
      clearGrace();
    },
    dispose() {
      shuttingDown = true;
      clearGrace();
      tabListener?.dispose();
      tabListener = undefined;
    },
  };
}
