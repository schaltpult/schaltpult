// The row builders out of createAgentsView: inline two-step confirmation,
// roving key handling, the permitted action surface and row build/patch.
// Shared mutable collections pass by reference; the permitted let and the row
// menu opener lets are read through port functions.

import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import { SESSION_DELETION_COPY } from "../presentation/sessionDeletionCopy.js";
import type {
  AgentsCommandHint,
  AgentsPermittedAction,
  AgentsRowView,
} from "../agentsView/contract.js";
import { h, setText, toggleHidden } from "./dom.js";
import type { AgentsInlineController, InlineBlock } from "./agentsInline.js";

export { shownConfirm, type InlineBlock, type InlineQuestion } from "./agentsInline.js";

export interface AgentsIntents {
  ready(): void;
  add(): void;
  toggleExpand(agentName: string): void;
  refresh(agentName: string): void;
  chooseFolder(): void;
  edit(agentName: string): void;
  remove(agentName: string): void;
  copySessionId(sessionId: string, agentName?: string, cwd?: string): void;
  forgetSession(sessionId: string, agentName?: string, cwd?: string): void;
  deleteSession(agentName: string, cwd: string, sessionId: string): void;
  loadMore(agentName: string): void;
  openSession(agentName: string, cwd: string, sessionId: string): void;
  consent(agentName: string, revision?: string): void;
  authenticate(agentName: string, methodId?: string): void;
  retry(agentName: string): void;
  chooseFolderHint(agentName: string): void;
}

/** Whether every labelled scope renders a row badge or Global is omitted. */
export type ScopeBadges = "all" | "non-global";

// --- Constant inline SVG templates: 16×16, currentColor, aria-hidden.
const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';
const CHEVRON_SVG = `${SVG_OPEN}<path d="M6 4l4 4-4 4"/></svg>`;
const ROBOT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="4" y="6" width="8" height="6" rx="1"/><path d="M8 3v3M5.5 3.5v1M10.5 3.5v1M2.5 8v2M13.5 8v2"/><path d="M6.5 9.25v.01M9.5 9.25v.01"/></svg>';
const SPINNER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M8 2.5a5.5 5.5 0 1 0 5.5 5.5"/></svg>';
const REFRESH_SVG = `${SVG_OPEN}<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v2.6h-2.6"/></svg>`;
const FOLDER_SVG = `${SVG_OPEN}<path d="M2 4.5v8a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1H8L6.5 4H3a1 1 0 0 0-1 1z"/></svg>`;
const ELLIPSIS_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>';
const CHAT_SVG = `${SVG_OPEN}<path d="M3 3.5h10v7H8l-3 2.5v-2.5H3z"/></svg>`;
const COPY_SVG = `${SVG_OPEN}<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 3.5v0M3.5 10.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v1"/></svg>`;
/** A trash can with a cross: more than "forget". */
const DELETE_SVG =
  `${SVG_OPEN}<path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.5 7l3 3M9.5 7l-3 3"/></svg>`;
const TRASH_SVG = `${SVG_OPEN}<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5M6.8 7v4M9.2 7v4"/></svg>`;
const INFO_SVG = `${SVG_OPEN}<circle cx="8" cy="8" r="5.5"/><path d="M8 7.5v3.5M8 5.4v.01"/></svg>`;
const ERROR_SVG = `${SVG_OPEN}<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.5M8 11v.01"/></svg>`;
const KEY_SVG = `${SVG_OPEN}<circle cx="5.5" cy="10.5" r="2.5"/><path d="M7.3 8.7L13 3M10.5 5.5l1.8 1.8M12 4l1.8 1.8"/></svg>`;
const SHIELD_SVG = `${SVG_OPEN}<path d="M8 2l4.5 1.8v3.4c0 2.9-2 5.3-4.5 6.3-2.5-1-4.5-3.4-4.5-6.3V3.8z"/><path d="M5.8 8l1.6 1.6L10.4 6.6"/></svg>`;
const SLASH_SVG = `${SVG_OPEN}<circle cx="8" cy="8" r="5.5"/><path d="M4.2 11.8L11.8 4.2"/></svg>`;
const CHEVRON_RIGHT_SVG = CHEVRON_SVG;

/** Decorative hint glyph per routing discriminator (icons carry no meaning —
 * every state is its verbatim label string). */
function hintGlyphSvg(hint: AgentsCommandHint | undefined): string {
  switch (hint) {
    case "schaltpult.refreshSessions": return ERROR_SVG;
    case "schaltpult.treeAuthenticate": return KEY_SVG;
    case "schaltpult.grantAgentAccess": return SHIELD_SVG;
    case "schaltpult.loadMoreSessions": return CHEVRON_RIGHT_SVG;
    default: return INFO_SVG;
  }
}

/** Module-wide so ids stay unique across every mounted Agents view. */
let labelSeq = 0;

export type RowEls = {
  item: HTMLElement;
  label: HTMLElement;
  desc: HTMLElement;
  /** Browser-only source-scope chip; absent on native rows. */
  scope?: HTMLElement;
  /** Agent rows: chevron twistie. */
  chevron?: HTMLElement;
  /** Agent rows: robot glyph (hidden while spinner shows). */
  robot?: HTMLElement;
  /** Agent rows: spinner glyph (shown only while row.spinner). */
  spinnerEl?: HTMLElement;
  /** Tier-1/tier-2 action container; absent when no action is permitted. */
  actions?: HTMLElement;
  /** Agent rows: ellipsis menu opener. */
  menuBtn?: HTMLButtonElement;
  /** Session rows: copy button (hover/focus-revealed via CSS). */
  copyBtn?: HTMLButtonElement;
  /** Session rows: forget button — local rows only. */
  forgetBtn?: HTMLButtonElement;
  /** Session rows: delete at the agent, where it offers that. */
  deleteBtn?: HTMLButtonElement;
  /** Host-projected transient feedback; absent when none. */
  statusEl?: HTMLElement;
  /** Two-step inline confirmation block; built on open. */
  inline?: InlineBlock;
  /** The permitted-action surface this row was built with. */
  actionsSig: string;
};

const ROW_STATUS_CLASS = "row-status";

function iconSpan(cls: string, svg: string): HTMLElement {
  const span = h("span", cls);
  span.innerHTML = svg; // constant markup only
  return span;
}

function actionBtn(cls: string, label: string, svg: string, action: string): HTMLButtonElement {
  const btn = h("button", `icon-btn${cls ? ` ${cls}` : ""}`) as HTMLButtonElement;
  btn.type = "button";
  btn.dataset.action = action;
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.innerHTML = svg; // constant template, never a text glyph
  btn.setAttribute("tabindex", "-1"); // single tab stop per view
  return btn;
}


type AgentsRowsPort = {
  readonly intents: AgentsIntents;
  readonly scopeBadges: ScopeBadges;
  /** Latest applied row data and live row elements, shared by reference. */
  readonly current: Map<string, AgentsRowView>;
  readonly inline: AgentsInlineController;
  permits(action: AgentsPermittedAction): boolean;
  openMenu(rowId: string, opener: HTMLElement, pointer?: { x: number; y: number }): void;
  closeMenuForRow(rowId: string): void;
  activateRow(rowId: string): void;
  handleRowKey(e: KeyboardEvent, rowId: string): void;
};

export function createAgentRows(port: AgentsRowsPort) {
  const {
    intents, scopeBadges, current, inline, permits, openMenu, closeMenuForRow, activateRow,
    handleRowKey,
  } = port;

  /** Refresh needs both the capability and the host's per-row fact; absent
   * keeps the native surface unchanged. */
  function canRefresh(row: AgentsRowView): boolean {
    return permits("refresh") && row.refreshable !== false;
  }

  const canDelete = (row: AgentsRowView): boolean => permits("delete-session") && row.deletion !== undefined;

  function actionsSignature(row: AgentsRowView): string {
    if (row.type === "agent") {
      return [
        canRefresh(row) ? "refresh" : "",
        permits("choose-folder") ? "folder" : "",
        permits("edit") || permits("remove") ? "menu" : "",
      ].filter(Boolean).join("|");
    }
    if (row.type === "session") {
      return [
        permits("copy-session-id") ? "copy" : "",
        permits("forget-session") && row.source === "local" ? "forget" : "",
        canDelete(row) ? "delete" : "",
      ].filter(Boolean).join("|");
    }
    return "";
  }

  /** Build the permitted action surface; no actions permitted = no node. */
  function buildActions(row: AgentsRowView, els: RowEls): void {
    if (row.type === "agent") {
      const canMenu = permits("edit") || permits("remove");
      if (!canRefresh(row) && !permits("choose-folder") && !canMenu) return;
      const actions = h("span", "row-actions");
      actions.dataset.role = "row-actions";
      if (canRefresh(row)) {
        const refresh = actionBtn("", COMMAND_COPY["history.refreshSessions"].label, REFRESH_SVG, "refresh-sessions");
        refresh.addEventListener("click", (e) => {
          e.stopPropagation();
          const name = current.get(row.id)?.agentName;
          if (name !== undefined) intents.refresh(name);
        });
        actions.appendChild(refresh);
      }
      if (permits("choose-folder")) {
        const folder = actionBtn("", withEllipsis(COMMAND_COPY["history.chooseFolder"].label), FOLDER_SVG, "choose-history-folder");
        folder.addEventListener("click", (e) => {
          e.stopPropagation();
          intents.chooseFolder();
        });
        actions.appendChild(folder);
      }
      if (canMenu) {
        const menu = actionBtn("row-menu-btn", "More Actions", ELLIPSIS_SVG, "row-menu");
        menu.setAttribute("aria-haspopup", "menu");
        menu.setAttribute("aria-expanded", "false");
        menu.addEventListener("click", (e) => {
          e.stopPropagation();
          openMenu(row.id, menu);
        });
        actions.appendChild(menu);
        els.menuBtn = menu;
      }
      els.item.insertBefore(actions, els.inline?.element ?? null);
      els.actions = actions;
      return;
    }
    if (row.type === "session") {
      const canCopy = permits("copy-session-id");
      const canForget = permits("forget-session") && row.source === "local";
      if (!canCopy && !canForget && !canDelete(row)) return;
      const actions = h("span", "row-actions");
      actions.dataset.role = "row-actions";
      if (canCopy) {
        const copy = actionBtn("", COMMAND_COPY["history.copySessionId"].label, COPY_SVG, "copy-session-id");
        copy.addEventListener("click", (e) => {
          e.stopPropagation();
          const cur = current.get(row.id);
          if (cur?.sessionId !== undefined) intents.copySessionId(cur.sessionId, cur.agentName, cur.cwd);
        });
        actions.appendChild(copy);
        els.copyBtn = copy;
      }
      if (canForget) {
        const forget = actionBtn("", COMMAND_COPY["history.forgetSession"].label, TRASH_SVG, "forget-session");
        forget.addEventListener("click", (e) => {
          e.stopPropagation();
          const cur = current.get(row.id);
          if (cur === undefined) return;
          // Confirm-bearing rows open the local block; native rows keep the
          // immediate forget intent byte-for-byte.
          if (cur.confirm?.kind === "forget") inline.open(row.id);
          else if (cur.sessionId !== undefined) intents.forgetSession(cur.sessionId, cur.agentName, cur.cwd);
        });
        actions.appendChild(forget);
        els.forgetBtn = forget;
      }
      if (canDelete(row)) {
        const remove = actionBtn("row-delete", withEllipsis(SESSION_DELETION_COPY.action), DELETE_SVG, "delete-session");
        remove.addEventListener("click", (e) => {
          e.stopPropagation();
          inline.open(row.id, "delete");
        });
        actions.appendChild(remove);
        els.deleteBtn = remove;
      }
      els.item.insertBefore(actions, els.inline?.element ?? null);
      els.actions = actions;
    }
  }

  function buildRow(row: AgentsRowView): RowEls {
    const cls = row.type === "agent" ? "agents-row agents-agent"
      : row.type === "session" ? "agents-row agents-session"
      : "agents-row agents-hint";
    const item = h("div", cls);
    item.dataset.role = "agents-row";
    item.dataset.kind = row.type;
    item.setAttribute("role", "treeitem");
    item.setAttribute("aria-level", String(row.level));
    item.setAttribute("tabindex", "-1");
    item.dataset.rowId = row.id;

    const label = h("span", "row-label");
    label.dataset.role = "row-label";
    const desc = h("span", "row-desc");
    desc.dataset.role = "row-desc";
    const els: RowEls = { item, label, desc, actionsSig: actionsSignature(row) };
    // Opaque and whitespace-free: a row id embeds cwd/agent text and a DOM id
    // that contains a space cannot be referenced by aria-labelledby.
    els.label.id = `agents-label-${++labelSeq}`;

    if (row.type === "agent") {
      const chevron = iconSpan("row-chevron", CHEVRON_SVG);
      item.appendChild(chevron);
      els.chevron = chevron;
      const robot = iconSpan("row-icon", ROBOT_SVG);
      const spinnerEl = iconSpan("row-icon spinner", SPINNER_SVG);
      toggleHidden(spinnerEl, true);
      item.append(robot, spinnerEl);
      els.robot = robot;
      els.spinnerEl = spinnerEl;
    } else if (row.type === "session") {
      item.appendChild(iconSpan("row-icon", CHAT_SVG));
    } else {
      item.appendChild(iconSpan(
        row.hintGlyph === "spinner" ? "row-icon spinner" : "row-icon",
        row.hintGlyph === "spinner" ? SPINNER_SVG
          : row.hintGlyph === "slash" ? SLASH_SVG
          : hintGlyphSvg(row.commandHint),
      ));
      item.classList.toggle("hint-error", row.commandHint === "schaltpult.refreshSessions");
    }

    item.appendChild(els.label);
    item.appendChild(els.desc);
    buildActions(row, els);

    if (row.type === "agent") {
      // Contextmenu anywhere on the agent row opens the same menu.
      item.addEventListener("contextmenu", (e) => {
        if (!els.menuBtn) return;
        e.preventDefault();
        e.stopPropagation();
        openMenu(row.id, els.menuBtn, typeof e.clientX === "number" && typeof e.clientY === "number"
          ? { x: e.clientX, y: e.clientY }
          : undefined);
      });
    } else if (row.type === "session") {
      // Session rows expose Copy/Forget through the same popup.
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenu(row.id, els.item, typeof e.clientX === "number" && typeof e.clientY === "number"
          ? { x: e.clientX, y: e.clientY }
          : undefined);
      });
    }

    item.addEventListener("click", () => activateRow(row.id));
    item.addEventListener("keydown", (e) => handleRowKey(e as KeyboardEvent, row.id));

    return els;
  }

  function patchRow(els: RowEls, row: AgentsRowView): void {
    current.set(row.id, row);
    setText(els.label, row.label);
    if (row.tooltip !== undefined) els.label.title = row.tooltip;
    else els.label.removeAttribute("title"); // snapshot is the single source
    setText(els.desc, row.description ?? "");
    toggleHidden(els.desc, row.description === undefined);
    // The chip exists only while the snapshot carries the
    // browser-only scope fact, so native rows stay byte-identical.
    const scope = row.scopeLabel !== undefined && (scopeBadges === "all" || row.scopeLabel !== "Global")
      ? row.scopeLabel
      : undefined;
    if (scope !== undefined) {
      if (els.scope === undefined) {
        els.scope = h("span", "row-scope");
        els.item.insertBefore(els.scope, els.desc);
      }
      setText(els.scope, scope);
    } else if (els.scope !== undefined) {
      els.scope.remove();
      els.scope = undefined;
    }
    if (row.openable === false) els.item.setAttribute("aria-disabled", "true");
    else els.item.removeAttribute("aria-disabled");

    // Transient host feedback in the .row-status live region: absent when the
    // host projects none, so a later snapshot without it clears the element
    // (no stale Copied).
    if (row.status === undefined) {
      els.statusEl?.remove();
      els.statusEl = undefined;
    } else {
      if (els.statusEl === undefined) {
        els.statusEl = h("span", ROW_STATUS_CLASS);
        els.statusEl.dataset.role = "row-status";
        els.statusEl.setAttribute("role", "status");
        els.item.insertBefore(els.statusEl, els.actions ?? els.inline?.element ?? null);
      }
      els.statusEl.dataset.tone = row.status.tone;
      setText(els.statusEl, row.status.text);
    }

    // Inline confirmation data: a removed confirm tears the block down; a
    // changed one patches in place so an open block keeps its facts and focus.
    inline.patch(row);
    if (row.type === "agent") {
      els.item.classList.toggle("expanded", row.expanded === true);
      if (row.expanded === true) els.item.setAttribute("aria-expanded", "true");
      else els.item.setAttribute("aria-expanded", "false");
      toggleHidden(els.spinnerEl!, row.spinner !== true);
      toggleHidden(els.robot!, row.spinner === true);
    }
    // Gate build AND patch: a changed permitted surface rebuilds the actions.
    const sig = actionsSignature(row);
    if (sig !== els.actionsSig) {
      closeMenuForRow(row.id);
      els.actions?.remove();
      els.actions = undefined;
      els.menuBtn = undefined;
      els.copyBtn = undefined;
      els.forgetBtn = undefined;
      els.deleteBtn = undefined;
      buildActions(row, els);
      els.actionsSig = sig;
    }
  }


  return { buildRow, patchRow };
}
