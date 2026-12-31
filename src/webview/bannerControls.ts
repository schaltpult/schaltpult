// Shared visibility controls — the reasoning and tool-call display modes.
// One eye-icon "View options" menu button (or, for the browser shell that
// owns the toggle itself, the menu's groups) backed by the per-{chatId, scope}
// view-only chatVisibility store. Selecting a radio mode reports the same
// `ui/display-mode` intent the old cycle button produced.

import {
  type ChatVisibility,
  type VisibilityKey,
} from "./chatVisibility.js";
import type { AuthAccountView } from "../wire/protocol.js";
import { MODE_CYCLE, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import { MODE_LABEL, MODE_SUBJECT } from "../presentation/displayModeCopy.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { createViewMenu, type ViewMenu } from "./viewMenu.js";

const REASONING_HELP = "Auto-collapse expands running reasoning and folds it when it finishes; Collapsed folds every reasoning row until you expand it.";
const TOOL_HELP = "Auto-collapse folds tool output and opens a failed call once; Hide keeps failed calls visible as a failure notice.";

const GROUPS: readonly { kind: DisplayModeKind; subject: string; help: string }[] = [
  { kind: "reasoning", subject: MODE_SUBJECT.reasoning, help: REASONING_HELP },
  { kind: "tool", subject: MODE_SUBJECT.tool, help: TOOL_HELP },
];

export type VisibilityModeSelect = (kind: DisplayModeKind, mode: VisibilityMode) => void;

type VisibilityControls = {
  span: HTMLElement;
  /** Show or remove the "Fork chat" item. */
  setForkOffered(offered: boolean): void;
  /** Show the agent's account, or remove it (null). */
  setAccount(account: AuthAccountView | null): void;
  refresh(): void;
  dispose(): void;
};

/** An item that does something with the chat, above "Fork chat". */
export type ViewMenuAction = {
  readonly role: string;
  readonly label: string;
  readonly help: string;
  /** It opens something that takes the focus. */
  readonly opens?: boolean;
  /** Present: the item comes and goes with what this says. */
  readonly offer?: { now(): boolean; subscribe(run: () => void): () => void };
  run(): void;
};

/** The account items' actions; absent = this menu never shows an account. */
type AccountActions = { signIn(): void; signOut(): void };

/** The radio groups alone, for a host-owned menu (the browser shell's View
 * menu). Selecting a mode updates the shared store and reports it once. */
export function buildVisibilityGroups(
  key: () => VisibilityKey,
  chatVisibility: ChatVisibility,
  onSelect?: VisibilityModeSelect,
  onFork?: () => void,
  accountActions?: AccountActions,
  actions: readonly ViewMenuAction[] = [],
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

  const ends: (() => void)[] = [];
  if (actions.length > 0) {
    const group = h("div", "view-menu-group");
    for (const action of actions) {
      const button = h("button", "view-menu-item") as HTMLButtonElement;
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.setAttribute("tabindex", "-1");
      button.dataset.role = action.role;
      button.dataset.menuAction = action.opens === true ? "leave" : "true";
      button.textContent = action.label;
      button.title = action.help;
      button.addEventListener("click", action.run);
      const { offer } = action;
      if (offer === undefined) {
        group.appendChild(button);
        continue;
      }
      // An empty text keeps its place while it is not offered.
      const place = document.createTextNode("");
      group.appendChild(place);
      const sync = (): void => {
        const offered = offer.now();
        if (offered === (button.parentNode === group)) return;
        if (offered) group.insertBefore(button, place);
        else button.remove();
      };
      sync();
      ends.push(offer.subscribe(sync));
    }
    element.appendChild(group);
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
    button.textContent = COMMAND_COPY["chat.fork"].label;
    button.title = COMMAND_COPY["chat.fork"].tooltip;
    button.addEventListener("click", onFork);
    forkGroup.appendChild(button);
    element.appendChild(forkGroup);
  }

  // Same rule: only the actions that are offered are in the DOM.
  let accountGroup: HTMLElement | undefined;
  let shownAccount: AuthAccountView | null = null;
  function accountItem(role: string, text: string, closesMenu: boolean, onClick: () => void): HTMLButtonElement {
    const button = h("button", "view-menu-item") as HTMLButtonElement;
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.setAttribute("tabindex", "-1");
    button.dataset.role = role;
    if (closesMenu) button.dataset.menuAction = "true";
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  }
  function accountText(text: string): HTMLElement {
    const line = h("div", "view-menu-account-text");
    line.textContent = text;
    return line;
  }
  function renderAccount(confirming: boolean): void {
    accountGroup?.remove();
    accountGroup = undefined;
    const account = shownAccount;
    if (account === null || accountActions === undefined) return;
    const group = h("div", "view-menu-group");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Agent account");
    group.dataset.role = "account-group";
    const label = h("div", "view-menu-group-label");
    label.textContent = "Agent account";
    label.setAttribute("aria-hidden", "true");
    group.appendChild(label);
    accountGroup = group;
    if (confirming) {
      group.appendChild(accountText(`${COMMAND_COPY["auth.signOut"].question} ${COMMAND_COPY["auth.signOut"].warning}`));
      const keep = accountItem("sign-out-cancel", COMMAND_COPY["auth.signOut"].cancel, false, () => {
        renderAccount(false);
        accountGroup?.querySelector<HTMLElement>("button")?.focus();
      });
      // "Stay signed in" takes the place of the clicked item, so a double click never signs out.
      group.append(keep, accountItem("sign-out-confirm", COMMAND_COPY["auth.signOut"].confirm, true, accountActions.signOut));
      element.appendChild(group);
      keep.focus();
      return;
    }
    group.appendChild(accountText(account.text));
    for (const entry of account.accounts) {
      group.appendChild(accountText(entry.detail.length > 0 ? `${entry.label} (${entry.detail})` : entry.label));
    }
    if (account.signIn) group.appendChild(accountItem("sign-in", withEllipsis(COMMAND_COPY["auth.signIn"].label), true, accountActions.signIn));
    if (account.signOut) group.appendChild(accountItem("sign-out", withEllipsis(COMMAND_COPY["auth.signOut"].label), false, () => renderAccount(true)));
    element.appendChild(group);
  }
  function setAccount(account: AuthAccountView | null): void {
    // The fact rides every turn frame: an unchanged one must not reset an open question.
    if (JSON.stringify(account) === JSON.stringify(shownAccount)) return;
    shownAccount = account;
    renderAccount(false);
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
    setAccount,
    refresh,
    dispose: () => {
      unsubscribe();
      for (const end of ends) end();
    },
  };
}

/** The self-contained menu button: one eye icon toggle opening the two
 * radio groups. Used in the VS Code chat header and the child strip. */
export function buildVisibilityControls(
  key: () => VisibilityKey,
  chatVisibility: ChatVisibility,
  onSelect?: VisibilityModeSelect,
  onFork?: () => void,
  accountActions?: AccountActions,
  actions: readonly ViewMenuAction[] = [],
): VisibilityControls {
  const span = h("span", "banner-controls view-menu-controls");
  const toggle = h("button", "view-menu-toggle") as HTMLButtonElement;
  toggle.type = "button";
  toggle.dataset.role = "view-menu-toggle";
  toggle.setAttribute("aria-label", COMMAND_COPY["view.options"].label);
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = COMMAND_COPY["view.options"].label;
  // The eye, not the sliders: the composer's session-options opener owns those.
  toggle.appendChild(icon("eye", 16));
  const menu = h("div", "view-menu");
  menu.dataset.role = "view-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", COMMAND_COPY["view.options"].label);
  // A browser makes a scrolling box a Tab stop of its own; Tab must leave the menu.
  menu.tabIndex = -1;
  menu.hidden = true;
  const body = h("div", "view-menu-body");
  const groups = buildVisibilityGroups(key, chatVisibility, onSelect, onFork, accountActions, actions);
  body.appendChild(groups.span);
  menu.appendChild(body);
  span.append(toggle, menu);
  let controller: ViewMenu | undefined = createViewMenu({
    toggle, menu, body, onOpen: groups.refresh,
  });
  return {
    span,
    setForkOffered: groups.setForkOffered,
    setAccount: groups.setAccount,
    refresh: groups.refresh,
    dispose: () => {
      controller?.dispose();
      controller = undefined;
      groups.dispose();
    },
  };
}
