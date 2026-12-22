// Shared visibility controls — the reasoning and tool-call display modes.
// One eye-icon "View options" menu button (or, for the browser shell that
// owns the toggle itself, the menu's groups) backed by the per-{chatId, scope}
// view-only chatVisibility store. Selecting a radio mode reports the same
// `ui/display-mode` intent the old cycle button produced.

import {
  chatVisibility as defaultVisibility,
  type ChatVisibility,
  type VisibilityKey,
} from "./chatVisibility.js";
import { MODE_CYCLE, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { createViewMenu, type ViewMenu } from "./viewMenu.js";

const MODE_LABEL: Record<VisibilityMode, string> = {
  auto: "Auto-collapse", collapsed: "Collapsed", show: "Show", hide: "Hide",
};

const REASONING_HELP = "Auto-collapse expands running reasoning and folds it when it finishes; Collapsed folds every reasoning row until you expand it.";
const TOOL_HELP = "Auto-collapse folds tool output and opens a failed call once; Hide keeps failed calls visible as a failure notice.";

const GROUPS: readonly { kind: DisplayModeKind; subject: string; help: string }[] = [
  { kind: "reasoning", subject: "Reasoning", help: REASONING_HELP },
  { kind: "tool", subject: "Tool calls", help: TOOL_HELP },
];

export type VisibilityModeSelect = (kind: DisplayModeKind, mode: VisibilityMode) => void;

export type VisibilityControls = {
  span: HTMLElement;
  /** Show or remove the "Fork chat" item. */
  setForkOffered(offered: boolean): void;
  refresh(): void;
  dispose(): void;
};

/** The radio groups alone, for a host-owned menu (the browser shell's View
 * menu). Selecting a mode updates the shared store and reports it once. */
export function buildVisibilityGroups(
  key: () => VisibilityKey,
  chatVisibility: ChatVisibility = defaultVisibility,
  onSelect?: VisibilityModeSelect,
  onFork?: () => void,
): VisibilityControls {
  const element = h("div", "view-menu-groups");
  const entries: { kind: DisplayModeKind; mode: VisibilityMode; button: HTMLButtonElement }[] = [];

  for (const group of GROUPS) {
    const groupEl = h("div", "view-menu-group");
    groupEl.setAttribute("role", "group");
    groupEl.setAttribute("aria-label", group.subject);
    groupEl.dataset.role = "visibility-group";
    groupEl.dataset.kind = group.kind;
    const label = h("div", "view-menu-group-label");
    label.textContent = group.subject;
    label.setAttribute("aria-hidden", "true");
    groupEl.appendChild(label);
    for (const mode of MODE_CYCLE) {
      const button = h("button", "view-menu-item") as HTMLButtonElement;
      button.type = "button";
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", "false");
      button.setAttribute("tabindex", "-1");
      button.dataset.role = "visibility-option";
      button.dataset.kind = group.kind;
      button.dataset.mode = mode;
      button.textContent = MODE_LABEL[mode];
      button.title = group.help;
      button.addEventListener("click", () => {
        const k = key();
        const current = group.kind === "reasoning"
          ? chatVisibility.reasoningMode(k)
          : chatVisibility.toolMode(k);
        if (current === mode) {
          refresh();
          return;
        }
        const changed = group.kind === "reasoning"
          ? chatVisibility.setReasoningMode(k, mode)
          : chatVisibility.setToolMode(k, mode);
        refresh();
        if (changed) onSelect?.(group.kind, mode);
      });
      groupEl.appendChild(button);
      entries.push({ kind: group.kind, mode, button });
    }
    element.appendChild(groupEl);
  }

  // The item leaves the DOM when it is not offered: the menu's focus chain is its buttons.
  let forkGroup: HTMLElement | undefined;
  function setForkOffered(offered: boolean): void {
    if (!offered || onFork === undefined) {
      forkGroup?.remove();
      forkGroup = undefined;
      return;
    }
    if (forkGroup !== undefined) return;
    forkGroup = h("div", "view-menu-group");
    const button = h("button", "view-menu-item") as HTMLButtonElement;
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.setAttribute("tabindex", "-1");
    button.dataset.role = "fork-chat";
    button.dataset.menuAction = "true";
    button.textContent = "Fork chat";
    button.title = "Copy this conversation into a new chat";
    button.addEventListener("click", onFork);
    forkGroup.appendChild(button);
    element.appendChild(forkGroup);
  }

  function refresh(): void {
    const k = key();
    const current: Record<DisplayModeKind, VisibilityMode> = {
      reasoning: chatVisibility.reasoningMode(k),
      tool: chatVisibility.toolMode(k),
    };
    for (const entry of entries) {
      entry.button.setAttribute("aria-checked", String(entry.mode === current[entry.kind]));
    }
  }

  const unsubscribe = chatVisibility.subscribe(key(), () => {
    if (!element.isConnected) {
      unsubscribe();
      return;
    }
    refresh();
  });
  refresh();

  return {
    span: element,
    setForkOffered,
    refresh,
    dispose: () => { unsubscribe(); },
  };
}

/** The self-contained menu button: one eye icon toggle opening the two
 * radio groups. Used in the VS Code chat header and the child strip. */
export function buildVisibilityControls(
  key: () => VisibilityKey,
  chatVisibility: ChatVisibility = defaultVisibility,
  onSelect?: VisibilityModeSelect,
  onFork?: () => void,
): VisibilityControls {
  const span = h("span", "banner-controls view-menu-controls");
  const toggle = h("button", "view-menu-toggle") as HTMLButtonElement;
  toggle.type = "button";
  toggle.dataset.role = "view-menu-toggle";
  toggle.setAttribute("aria-label", "View options");
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = "View options";
  // The eye, not the sliders: the composer's session-options opener owns those.
  toggle.appendChild(icon("eye", 16));
  const menu = h("div", "view-menu");
  menu.dataset.role = "view-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "View options");
  menu.hidden = true;
  const body = h("div", "view-menu-body");
  const groups = buildVisibilityGroups(key, chatVisibility, onSelect, onFork);
  body.appendChild(groups.span);
  menu.appendChild(body);
  span.append(toggle, menu);
  let controller: ViewMenu | undefined = createViewMenu({
    toggle, menu, body, onOpen: groups.refresh,
  });
  return {
    span,
    setForkOffered: groups.setForkOffered,
    refresh: groups.refresh,
    dispose: () => {
      controller?.dispose();
      controller = undefined;
      groups.dispose();
    },
  };
}
