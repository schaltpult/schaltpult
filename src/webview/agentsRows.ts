// The row builders out of createAgentsView: inline two-step confirmation,
// roving key handling, the permitted action surface and row build/patch.
// Shared mutable collections pass by reference; the permitted let and the row
// menu opener lets are read through port functions.

import { SESSION_DELETION_COPY } from "../presentation/sessionDeletionCopy.js";
import type {
  AgentsCommandHint,
  AgentsPermittedAction,
  AgentsRowConfirm,
  AgentsRowView,
} from "../agentsView/contract.js";
import { h, setText, toggleHidden } from "./dom.js";
import { stepIndex } from "./keyNav.js";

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
  inline?: HTMLElement;
  inlineKind?: AgentsRowConfirm["kind"];
  /** What the block asks: the row's own confirmation, or a deletion question. */
  inlineQuestion?: InlineQuestion;
  inlinePrompt?: HTMLElement;
  inlineFacts?: HTMLElement;
  inlineNotes?: HTMLElement;
  inlineConfirmBtn?: HTMLButtonElement;
  inlineCancelBtn?: HTMLButtonElement;
  /** Confirm payload this block currently renders. */
  inlineJson?: string;
  /** The consent revision the user was shown when the block was opened. The
   * grant echoes THIS value, never a later snapshot's. */
  inlineRevision?: string;
  /** The permitted-action surface this row was built with. */
  actionsSig: string;
};

export type InlineQuestion = "own" | "delete" | "delete-again";

/** The question the block shows, while the row still has it. */
export function shownConfirm(row: AgentsRowView | undefined, question: InlineQuestion = "own"): AgentsRowConfirm | undefined {
  if (question === "own") return row?.confirm;
  return row?.deletion?.[question === "delete" ? 0 : 1];
}

const ROW_STATUS_CLASS = "row-status";

function iconSpan(cls: string, svg: string): HTMLElement {
  const span = h("span", cls);
  span.innerHTML = svg; // constant markup only
  return span;
}

function actionBtn(cls: string, label: string, svg: string): HTMLButtonElement {
  const btn = h("button", `icon-btn${cls ? ` ${cls}` : ""}`) as HTMLButtonElement;
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.innerHTML = svg; // constant template, never a text glyph
  btn.setAttribute("tabindex", "-1"); // single tab stop per view
  return btn;
}


export type AgentsRowsPort = {
  readonly intents: AgentsIntents;
  readonly scopeBadges: ScopeBadges;
  /** Latest applied row data and live row elements, shared by reference. */
  readonly current: Map<string, AgentsRowView>;
  readonly rows: Map<string, RowEls>;
  readonly openBlocks: Set<string>;
  permits(action: AgentsPermittedAction): boolean;
  openMenu(rowId: string, opener: HTMLElement, pointer?: { x: number; y: number }): void;
  closeMenu(): void;
  activateRow(rowId: string): void;
  openBlock(rowId: string, question?: InlineQuestion): void;
  closeBlock(rowId: string, restoreFocus?: boolean): void;
  visibleIds(): string[];
  focusRow(id: string): void;
  agentParentOf(rowId: string): string | null;
  getMenuOpener(): HTMLElement | null;
  getMenuOpenerRowId(): string | null;
};

export function createAgentRows(port: AgentsRowsPort) {
  const {
    intents, scopeBadges, current, rows, openBlocks, permits, openMenu, closeMenu, activateRow,
    openBlock, closeBlock, visibleIds, focusRow, agentParentOf, getMenuOpener, getMenuOpenerRowId,
  } = port;

  function buildInline(els: RowEls, row: AgentsRowView): void {
    const confirm = shownConfirm(row, els.inlineQuestion);
    if (confirm === undefined) return;
    const block = h("div", "agents-inline");
    block.setAttribute("role", "group");
    block.setAttribute("tabindex", "-1");
    block.dataset.kind = confirm.kind;
    block.setAttribute("aria-labelledby", els.label.id);
    block.setAttribute("hidden", "");
    const prompt = h("p", "agents-inline-prompt");
    const facts = h("div", "agents-consent-facts");
    const notes = h("div", "agents-inline-notes");
    const actions = h("div", "agents-inline-actions");
    const confirmBtn = h("button", "agents-inline-action") as HTMLButtonElement;
    confirmBtn.type = "button";
    const cancelBtn = h("button", "agents-inline-cancel") as HTMLButtonElement;
    cancelBtn.type = "button";
    actions.append(confirmBtn, cancelBtn);
    block.append(prompt, facts, notes, actions);
    els.item.appendChild(block);
    els.inline = block;
    els.inlinePrompt = prompt;
    els.inlineFacts = facts;
    els.inlineNotes = notes;
    els.inlineConfirmBtn = confirmBtn;
    els.inlineCancelBtn = cancelBtn;
    confirmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = current.get(row.id);
      const reviewed = els.inlineRevision;
      if (els.inlineQuestion === "delete") return openBlock(row.id, "delete-again");
      closeBlock(row.id);
      if (els.inlineQuestion === "delete-again") {
        if (cur?.deletion !== undefined && cur.agentName !== undefined && cur.cwd !== undefined && cur.sessionId !== undefined) {
          intents.deleteSession(cur.agentName, cur.cwd, cur.sessionId);
        }
      } else if (cur?.confirm?.kind === "consent" && cur.agentName !== undefined) {
        // Only the revision the user opened can be granted; an agent definition that
        // changed since collapsed the block (patchInline) and needs a re-open.
        if (reviewed !== undefined) intents.consent(cur.agentName, reviewed);
      } else if (cur?.confirm?.kind === "forget" && cur.sessionId !== undefined) {
        intents.forgetSession(cur.sessionId, cur.agentName, cur.cwd);
      }
    });
    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeBlock(row.id);
    });
    block.addEventListener("click", (e) => e.stopPropagation()); // a click on the question is not one on its row
    block.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeBlock(row.id);
    });
    patchInline(els, row);
  }

  function patchInline(els: RowEls, row: AgentsRowView): void {
    const confirm = shownConfirm(row, els.inlineQuestion);
    if (confirm === undefined || els.inline === undefined) return;
    const json = JSON.stringify(confirm);
    if (json === els.inlineJson) return;
    // A changed consent revision under an open block means the command the user
    // is reading is no longer the effective one: close it so granting requires
    // an explicit re-open of the new facts.
    const supersedes = openBlocks.has(row.id)
      && confirm.kind === "consent"
      && els.inlineRevision !== undefined
      && confirm.revision !== els.inlineRevision;
    els.inlineJson = json;
    els.inlineKind = confirm.kind;
    els.inline.dataset.kind = confirm.kind;
    setText(els.inlinePrompt!, confirm.prompt);
    els.inlineNotes!.replaceChildren();
    const facts = els.inlineFacts!;
    facts.replaceChildren();
    for (const fact of confirm.facts) {
      const line = h("p", "agents-inline-fact");
      const label = h("span", "agents-inline-fact-label");
      label.textContent = fact.label;
      const value = h("span", fact.mono === true ? "agents-inline-mono" : "agents-inline-value");
      value.textContent = fact.value;
      line.append(label, value);
      facts.appendChild(line);
    }
    for (const note of confirm.notes) {
      const line = h("p", "agents-inline-note");
      line.textContent = note;
      els.inlineNotes!.appendChild(line);
    }
    setText(els.inlineConfirmBtn!, confirm.confirmLabel);
    setText(els.inlineCancelBtn!, confirm.cancelLabel);
    // The last question has "keep" where "continue" was: a double click deletes nothing.
    // Moved only when needed: a moved button loses the focus.
    const [first, last] = els.inlineQuestion === "delete-again"
      ? [els.inlineCancelBtn!, els.inlineConfirmBtn!]
      : [els.inlineConfirmBtn!, els.inlineCancelBtn!];
    const buttons = first.parentElement;
    if (buttons !== null && buttons.children[0] !== first) buttons.insertBefore(first, last);
    // A pushed snapshot is not a user action: only hand focus back to the row
    // when it was inside the block that is vanishing, never pull it from
    // elsewhere (the chat composer, another control).
    if (supersedes) closeBlock(row.id, els.inline.contains(document.activeElement as never));
  }

  function rowKeys(e: KeyboardEvent, rowId: string): void {
    // Only the row itself owns row keys; controls inside it keep native keys.
    const rowEl = rows.get(rowId)?.item;
    if (rowEl === undefined || e.target !== rowEl) return;
    if (getMenuOpener()) return; // the open menu owns key handling
    const row = current.get(rowId);
    if (!row) return;
    const order = visibleIds();
    const cur = order.indexOf(rowId);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = stepIndex(e.key, cur, order.length, { wrap: false });
      const inRange = e.key === "ArrowDown" ? cur + 1 < order.length : cur - 1 >= 0;
      if (next !== undefined && inRange) focusRow(order[next]);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next = stepIndex(e.key, cur, order.length, { wrap: false });
      if (next !== undefined) focusRow(order[next]);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (row.level === 1) {
        if (row.expanded === true) {
          // first visible child
          const child = order.find((id) => current.get(id)?.level === 2 && agentParentOf(id) === rowId);
          if (child !== undefined) focusRow(child);
        } else if (row.agentName !== undefined && permits("toggle-expand")) {
          intents.toggleExpand(row.agentName);
        }
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.level === 1) {
        if (row.expanded === true && row.agentName !== undefined && permits("toggle-expand")) intents.toggleExpand(row.agentName);
      } else {
        const parent = agentParentOf(rowId);
        if (parent !== null) focusRow(parent);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activateRow(rowId);
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey === true)) {
      e.preventDefault();
      const els = rows.get(rowId);
      if (row.type === "agent" && els?.menuBtn) openMenu(rowId, els.menuBtn);
      else if (row.type === "session" && els !== undefined) openMenu(rowId, els.item);
    }
  }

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
      if (canRefresh(row)) {
        const refresh = actionBtn("", "Refresh Sessions", REFRESH_SVG);
        refresh.addEventListener("click", (e) => {
          e.stopPropagation();
          const name = current.get(row.id)?.agentName;
          if (name !== undefined) intents.refresh(name);
        });
        actions.appendChild(refresh);
      }
      if (permits("choose-folder")) {
        const folder = actionBtn("", "Choose History Folder…", FOLDER_SVG);
        folder.addEventListener("click", (e) => {
          e.stopPropagation();
          intents.chooseFolder();
        });
        actions.appendChild(folder);
      }
      if (canMenu) {
        const menu = actionBtn("row-menu-btn", "More Actions", ELLIPSIS_SVG);
        menu.setAttribute("aria-haspopup", "menu");
        menu.setAttribute("aria-expanded", "false");
        menu.addEventListener("click", (e) => {
          e.stopPropagation();
          openMenu(row.id, menu);
        });
        actions.appendChild(menu);
        els.menuBtn = menu;
      }
      els.item.insertBefore(actions, els.inline ?? null);
      els.actions = actions;
      return;
    }
    if (row.type === "session") {
      const canCopy = permits("copy-session-id");
      const canForget = permits("forget-session") && row.source === "local";
      if (!canCopy && !canForget && !canDelete(row)) return;
      const actions = h("span", "row-actions");
      if (canCopy) {
        const copy = actionBtn("", "Copy Session ID", COPY_SVG);
        copy.addEventListener("click", (e) => {
          e.stopPropagation();
          const cur = current.get(row.id);
          if (cur?.sessionId !== undefined) intents.copySessionId(cur.sessionId, cur.agentName, cur.cwd);
        });
        actions.appendChild(copy);
        els.copyBtn = copy;
      }
      if (canForget) {
        const forget = actionBtn("", "Forget Session", TRASH_SVG);
        forget.addEventListener("click", (e) => {
          e.stopPropagation();
          const cur = current.get(row.id);
          if (cur === undefined) return;
          // Confirm-bearing rows open the local block; native rows keep the
          // immediate forget intent byte-for-byte.
          if (cur.confirm?.kind === "forget") openBlock(row.id);
          else if (cur.sessionId !== undefined) intents.forgetSession(cur.sessionId, cur.agentName, cur.cwd);
        });
        actions.appendChild(forget);
        els.forgetBtn = forget;
      }
      if (canDelete(row)) {
        const remove = actionBtn("row-delete", SESSION_DELETION_COPY.action, DELETE_SVG);
        remove.addEventListener("click", (e) => {
          e.stopPropagation();
          openBlock(row.id, "delete");
        });
        actions.appendChild(remove);
        els.deleteBtn = remove;
      }
      els.item.insertBefore(actions, els.inline ?? null);
      els.actions = actions;
    }
  }

  function buildRow(row: AgentsRowView): RowEls {
    const cls = row.type === "agent" ? "agents-row agents-agent"
      : row.type === "session" ? "agents-row agents-session"
      : "agents-row agents-hint";
    const item = h("div", cls);
    item.setAttribute("role", "treeitem");
    item.setAttribute("aria-level", String(row.level));
    item.setAttribute("tabindex", "-1");
    item.dataset.rowId = row.id;

    const els: RowEls = { item, label: h("span", "row-label"), desc: h("span", "row-desc"), actionsSig: actionsSignature(row) };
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
    item.addEventListener("keydown", (e) => rowKeys(e as KeyboardEvent, row.id));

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
        els.statusEl.setAttribute("role", "status");
        els.item.insertBefore(els.statusEl, els.actions ?? els.inline ?? null);
      }
      els.statusEl.dataset.tone = row.status.tone;
      setText(els.statusEl, row.status.text);
    }

    // Inline confirmation data: a removed confirm tears the block down; a
    // changed one patches in place so an open block keeps its facts and focus.
    if (shownConfirm(row, els.inlineQuestion) === undefined) {
      if (els.inline !== undefined) {
        els.inline.remove();
        els.inline = undefined;
        els.inlineKind = undefined;
        els.inlineJson = undefined;
        els.inlineRevision = undefined;
        els.inlineQuestion = undefined;
        els.item.classList.remove("has-inline");
        if (row.type !== "agent") els.item.removeAttribute("aria-expanded");
      }
      openBlocks.delete(row.id);
    } else if (els.inline !== undefined) {
      patchInline(els, row);
      if (openBlocks.has(row.id)) {
        els.inline.removeAttribute("hidden");
        els.item.classList.add("has-inline");
      }
    }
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
      if (getMenuOpenerRowId() === row.id) closeMenu();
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


  return { buildInline, patchInline, buildRow, patchRow };
}
