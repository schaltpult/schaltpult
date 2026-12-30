// Import-pure Agents/history component, extracted from the fused
// webview entry. No host API acquisition, no module-scope window
// listener, no document-global ids: the host supplies the root and the
// snapshot, the adapter owns the bridge. ARIA tree semantics, roving tabindex,
// the key map, always-visible tier-1 SVG action buttons,
// hover/focus-revealed tier-2 Copy/Forget and the row
// menu (overview card-menu pattern) are unchanged.
// Display-only: every label/description/tooltip comes verbatim from the
// snapshot via textContent/attributes; innerHTML is reserved for constant SVG
// templates.

import type {
  AgentsCommandHint,
  AgentsPermittedAction,
  AgentsRowView,
  AgentsSnapshot,
} from "../agentsView/contract.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { filterTokens } from "../presentation/textFilter.js";
import { filterTree } from "../presentation/treeFilter.js";
import { createActionMenu, type ActionMenu } from "./actionMenu.js";
import { h, toggleHidden } from "./dom.js";
import { createAgentsFilter } from "./agentsFilter.js";
import { stepIndex } from "./keyNav.js";
import { reconcileKeyed } from "./reconcile.js";
import { createAgentsInline } from "./agentsInline.js";
import { createAgentRows, type AgentsIntents, type RowEls, type ScopeBadges } from "./agentsRows.js";
import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import { SESSION_DELETION_COPY } from "../presentation/sessionDeletionCopy.js";

export interface AgentsComponent {
  readonly root: HTMLElement;
  update(snapshot: AgentsSnapshot): void;
  /** Show the entries with these words; `around` counts for all of them. False
   * when none is left. */
  filter(query: string, around?: readonly string[]): boolean;
  /** The first entry that the filter found; false when there is none. */
  focusFirst(): boolean;
  activateFirst(): boolean;
  dispose(): void;
}

/** Anchor the row menu to the row (position:relative) —
 * at the pointer for contextmenu, below/above the row for the ellipsis
 * button — clamped to the scroll container so it never clips. */
function positionMenu(list: HTMLElement, row: HTMLElement, menu: HTMLElement, pointer?: { x: number; y: number }): void {
  if (typeof row.getBoundingClientRect !== "function" || typeof list.getBoundingClientRect !== "function") {
    menu.style.top = "100%"; // fakeDom fallback: directly below the row
    return;
  }
  const listRect = list.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const menuH = menu.offsetHeight;
  const menuW = menu.offsetWidth;
  if (pointer !== undefined) {
    let left = pointer.x - rowRect.left;
    let top = pointer.y - rowRect.top;
    if (top + menuH > listRect.bottom - rowRect.top) top = Math.max(0, top - menuH);
    if (left + menuW > listRect.width - 4) left = Math.max(0, listRect.width - menuW - 4);
    menu.style.left = `${left}px`;
    menu.style.right = "auto";
    menu.style.top = `${top}px`;
    return;
  }
  const below = listRect.bottom - rowRect.bottom > menuH + 4;
  menu.style.top = below ? `${row.offsetHeight + 2}px` : `${-menuH - 2}px`;
}

/** The row action that a routing hint needs; the capability gates the hint. */
function hintAction(hint: AgentsCommandHint | undefined): AgentsPermittedAction | undefined {
  switch (hint) {
    case "schaltpult.chooseHistoryFolder": return "choose-folder";
    case "schaltpult.refreshSessions": return "refresh";
    case "schaltpult.treeAuthenticate": return "authenticate";
    case "schaltpult.grantAgentAccess": return "consent";
    case "schaltpult.loadMoreSessions": return "load-more";
    default: return undefined;
  }
}

export function createAgentsView(opts: {
  intents: AgentsIntents;
  /** Adapter-level fallback when the snapshot does not carry the hint. */
  capabilities?: { permittedActions?: readonly AgentsPermittedAction[] };
  /** Browser sets "non-global"; native keeps every scope label it is sent. */
  scopeBadges?: ScopeBadges;
  /** Row menus stay inside it; the view's own list by default. */
  scrollHost?: HTMLElement;
  /** False: the host has a filter box of its own, for several of these. */
  filterBox?: boolean;
  /** The name of the tree. */
  label?: string;
}): AgentsComponent {
  const { intents, scopeBadges = "all" } = opts;
  let disposed = false;
  /** Omitted = native/full surface. */
  let permitted: readonly AgentsPermittedAction[] | undefined = opts.capabilities?.permittedActions;

  const root = h("div", "agents");
  const list = h("div", "agents-list");
  list.dataset.role = "agents-list";
  list.setAttribute("role", "tree");
  list.setAttribute("aria-label", opts.label ?? COMMAND_COPY["panel.savedSessions"].surfaces.panel);
  const empty = h("div", "agents-empty");
  empty.dataset.role = "agents-empty";
  empty.setAttribute("hidden", "");
  const emptyText = h("div", "agents-empty-text");
  emptyText.textContent = SHARED_TERMS.emptyStates.noAgentsConfigured;
  empty.appendChild(emptyText);
  let rowsNow: readonly AgentsRowView[] = [];
  let tokens: readonly string[] = [];
  let wordsAround: readonly string[] = [];
  let firstFound: string | undefined;
  const box = opts.filterBox === false ? undefined : createAgentsFilter({
    filter: query => filter(query),
    focusFirst: () => { focusFirst(); },
    activateFirst: () => { activateFirst(); },
  });
  if (box !== undefined) {
    root.append(box.root);
    toggleHidden(box.root, true);
    box.listen(list);
  }
  root.append(list, empty);

  const rows = new Map<string, RowEls>();
  /** Latest applied row data — listeners read identities here, never from the
   * build-time closure (rows are patched, not rebuilt). */
  const current = new Map<string, AgentsRowView>();
  let lastRev = -1;
  let lastSnapshotJson = "";
  /** Roving-tabindex owner. */
  let focusedId: string | null = null;
  let menuOpener: HTMLElement | null = null;
  /** Row id whose menu button is the open menu's opener. */
  let menuOpenerRowId: string | null = null;
  let openActionMenu: ActionMenu | null = null;

  function permits(action: AgentsPermittedAction): boolean {
    return permitted === undefined || permitted.includes(action);
  }

  let emptyAddBtn: HTMLButtonElement | undefined;
  function syncEmptyAction(): void {
    if (permits("add")) {
      if (emptyAddBtn === undefined) {
        const button = h("button", "btn-secondary agents-empty-add") as HTMLButtonElement;
        button.type = "button";
        button.textContent = withEllipsis(COMMAND_COPY["agents.addDefinition"].short);
        button.addEventListener("click", () => intents.add());
        empty.appendChild(button);
        emptyAddBtn = button;
      }
      return;
    }
    if (emptyAddBtn !== undefined) {
      emptyAddBtn.remove();
      emptyAddBtn = undefined;
    }
  }
  syncEmptyAction();

  const inline = createAgentsInline({
    intents,
    current,
    rows,
    focusRow,
    isDisposed: () => disposed,
  });

  const agentRows = createAgentRows({
    intents,
    scopeBadges,
    current,
    inline,
    permits,
    openMenu,
    closeMenuForRow,
    activateRow,
    handleRowKey: rowKeys,
  });

  // --- Row menu (overview card-menu pattern) ---

  function closeMenu(): void {
    openActionMenu?.close();
  }

  function openMenu(rowId: string, opener: HTMLElement, pointer?: { x: number; y: number }): void {
    if (disposed) return;
    const row = current.get(rowId);
    if (!row || (row.type !== "agent" && row.type !== "session")) return;
    closeMenu(); // only one popup at a time
    const els = rows.get(rowId);
    if (!els) return;
    const items: { label: string; run(): void }[] = [];
    if (row.type === "agent") {
      if (permits("edit")) items.push({ label: COMMAND_COPY["agents.editDefinition"].short, run: () => { if (row.agentName !== undefined) intents.edit(row.agentName); } });
      if (permits("remove")) items.push({ label: COMMAND_COPY["agents.removeDefinition"].short, run: () => { if (row.agentName !== undefined) intents.remove(row.agentName); } });
    } else {
      if (permits("copy-session-id") && row.sessionId !== undefined) {
        items.push({ label: COMMAND_COPY["history.copySessionId"].label, run: () => {
          const cur = current.get(rowId);
          if (cur?.sessionId !== undefined) intents.copySessionId(cur.sessionId, cur.agentName, cur.cwd);
        } });
      }
      // Forget is a two-step action: the menu item only opens the local block.
      if (permits("forget-session") && row.source === "local" && row.confirm !== undefined) {
        items.push({ label: COMMAND_COPY["history.forgetSession"].label, run: () => inline.open(rowId) });
      }
      if (permits("delete-session") && row.deletion !== undefined) {
        items.push({ label: withEllipsis(SESSION_DELETION_COPY.action), run: () => inline.open(rowId, "delete") });
      }
    }
    if (items.length === 0) return;
    openActionMenu = createActionMenu({
      opener,
      host: els.item,
      items,
      className: "row-menu-popup",
      itemClassName: "row-menu-item",
      menuFor: rowId,
      position: (menu) => positionMenu(opts.scrollHost ?? list, els.item, menu, pointer),
      outsideClickHost: list,
      canFocus: () => !disposed,
      onClose: () => {
        openActionMenu = null;
        menuOpener = null;
        menuOpenerRowId = null;
      },
    });
    menuOpener = opener;
    menuOpenerRowId = rowId;
  }

  function closeMenuForRow(rowId: string): void {
    if (menuOpenerRowId === rowId) closeMenu();
  }

  // --- Row key policy -------------------------------

  function rowKeys(e: KeyboardEvent, rowId: string): void {
    // Only the row itself owns row keys; controls inside it keep native keys.
    const rowEl = rows.get(rowId)?.item;
    if (rowEl === undefined || e.target !== rowEl) return;
    if (menuOpener !== null) return; // the open menu owns key handling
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

  // --- Activation + hint routing ---

  function hintIntent(row: AgentsRowView): void {
    if (row.agentName === undefined) return;
    const action = hintAction(row.commandHint);
    if (action !== undefined && !permits(action)) return;
    // A confirm-bearing consent row only opens its local block (no bare grant).
    if (row.commandHint === "schaltpult.grantAgentAccess" && row.confirm !== undefined) {
      inline.open(row.id);
      return;
    }
    switch (row.commandHint) {
      case "schaltpult.chooseHistoryFolder": intents.chooseFolderHint(row.agentName); break;
      case "schaltpult.refreshSessions": intents.retry(row.agentName); break;
      case "schaltpult.treeAuthenticate": intents.authenticate(row.agentName, row.methodId); break;
      case "schaltpult.grantAgentAccess": intents.consent(row.agentName); break;
      case "schaltpult.loadMoreSessions": intents.loadMore(row.agentName); break;
      default: break; // non-clickable hints (Loading…, No history yet, …)
    }
  }

  function activateRow(rowId: string): void {
    const row = current.get(rowId);
    if (!row) return;
    // Inert rows stay visible and arrow-reachable but never activate.
    if (row.openable === false) return;
    if (row.type === "agent") {
      if (permits("toggle-expand") && row.agentName !== undefined) intents.toggleExpand(row.agentName);
    } else if (row.type === "session") {
      if (permits("open-session") && row.agentName !== undefined && row.cwd !== undefined && row.sessionId !== undefined) {
        intents.openSession(row.agentName, row.cwd, row.sessionId);
      }
    } else if (row.type === "load-more") {
      if (permits("load-more") && row.agentName !== undefined) intents.loadMore(row.agentName);
    } else {
      hintIntent(row);
    }
  }

  // --- Roving tabindex + key map ---

  function visibleIds(): string[] {
    // DOM order is authoritative — update() keeps the list in snapshot order
    // (prevItem.after), while the rows Map preserves only CREATION order.
    const out: string[] = [];
    for (const el of Array.from(list.children)) {
      if (el.hasAttribute("hidden")) continue;
      const id = (el as HTMLElement).dataset.rowId;
      if (id !== undefined) out.push(id);
    }
    return out;
  }

  function focusRow(id: string): void {
    const els = rows.get(id);
    if (!els) return;
    own(id);
    els.item.focus();
  }

  /** The one row that Tab goes to. */
  function own(id: string): void {
    focusedId = id;
    for (const [rid, re] of rows) {
      re.item.setAttribute("tabindex", rid === id ? "0" : "-1");
      re.item.classList.toggle("focused", rid === id);
    }
  }

  // --- Filter ---

  /** Hide what is folded, and what the filter does not find. */
  function showRows(): boolean {
    let expanded = false;
    const unfolded = rowsNow.filter(row => {
      if (row.level === 1) expanded = row.expanded === true;
      return row.level === 1 || expanded;
    });
    const { shown, first } = tokens.length === 0 ? { shown: undefined, first: 0 }
      : filterTree(unfolded.map(row => ({ level: row.level, words: row.label, unlisted: row.type === "load-more" })), tokens, wordsAround);
    const visible = new Set(unfolded.filter((_, at) => shown?.[at] !== false).map(row => row.id));
    for (const row of rowsNow) {
      const els = rows.get(row.id);
      if (els !== undefined) toggleHidden(els.item, !visible.has(row.id));
    }
    firstFound = first === undefined ? undefined : unfolded[first]?.id;
    return visible.size > 0;
  }

  function filter(query: string, around: readonly string[] = []): boolean {
    tokens = filterTokens(query);
    wordsAround = around;
    const some = showRows();
    const owner = tokens.length > 0 && firstFound !== undefined ? firstFound
      : focusedId !== null && rows.get(focusedId)?.item.hasAttribute("hidden") === false ? focusedId : visibleIds()[0];
    if (owner !== undefined) own(owner);
    return some || tokens.length === 0;
  }

  function focusFirst(): boolean {
    const id = firstFound ?? visibleIds()[0];
    if (id !== undefined) focusRow(id);
    return id !== undefined;
  }

  function activateFirst(): boolean {
    if (firstFound !== undefined) activateRow(firstFound);
    return firstFound !== undefined;
  }

  function agentParentOf(rowId: string): string | null {
    // The owning tier-1 id of a tier-2 row: walk back in DOM order.
    let el = rows.get(rowId)?.item.previousElementSibling ?? null;
    while (el !== null) {
      const id = (el as HTMLElement).dataset.rowId;
      if (id !== undefined) {
        const row = current.get(id);
        if (row !== undefined && row.level === 1) return id;
      }
      el = el.previousElementSibling;
    }
    return null;
  }

  // --- Row construction ---

  function update(snapshot: AgentsSnapshot): void {
    if (disposed) return;
    // Full-array snapshots with equality dedup + host-monotonic rev
    // gate — stale or byte-equal snapshots leave the DOM (and focus) untouched.
    const json = JSON.stringify(snapshot);
    if (json === lastSnapshotJson) return;
    if (snapshot.rev <= lastRev) return;
    lastRev = snapshot.rev;
    lastSnapshotJson = json;
    // The host hint is part of the snapshot; a per-mount capability is
    // the fallback for a snapshot that predates the additive field.
    permitted = snapshot.permittedActions ?? opts.capabilities?.permittedActions;
    syncEmptyAction();
    // Unpermitted affordances never render — including their routing rows.
    const visibleRows = snapshot.rows.filter((row) => {
      if (row.type === "load-more") return permits("load-more");
      if (row.type === "hint") {
        const action = hintAction(row.commandHint);
        return action === undefined || permits(action);
      }
      return true;
    });
    const focusedRow = focusedId !== null ? rows.get(focusedId)?.item : undefined;
    const restoreFocus = focusedRow !== undefined && document.activeElement === focusedRow;
    // Focus on a control inside the owner row (an action button, an inline
    // block) is lost the moment that row is removed, so it needs the same
    // fallback as focus on the row itself.
    const focusInsideRow = focusedRow !== undefined && focusedRow !== document.activeElement
      && focusedRow.contains(document.activeElement as never);
    // Capture the removed owner's parent before the removal loop loses it.
    const focusedParent = focusedId !== null ? agentParentOf(focusedId) : null;

    // Keyed in-place patch: keep element identity and creation order.
    reconcileKeyed<RowEls, AgentsRowView>({
      container: list,
      items: visibleRows,
      key: (row) => row.id,
      entries: rows,
      build: (row) => agentRows.buildRow(row),
      patch: (els, row) => agentRows.patchRow(els, row),
      element: (els) => els.item,
      removeStale: "after-pass",
      onRemove: (stale) => {
        for (const id of stale) {
          const els = rows.get(id);
          if (els === undefined) continue;
          // If the opener's row is removed while its menu is open, the
          // popup dies with the row. Detach first so close() cannot refocus the
          // removed opener button.
          els.item.remove();
          if (menuOpenerRowId === id) openActionMenu?.close();
          inline.teardown(id);
          rows.delete(id);
          current.delete(id);
        }
      },
    });

    // Deviation contract: the snapshot keeps EVERY tier-2 row; the
    // renderer hides collapsed branches via the host-owned expanded flags.
    rowsNow = visibleRows;
    if (box !== undefined) toggleHidden(box.root, visibleRows.length === 0);
    if (box !== undefined && tokens.length > 0) box.apply();
    else showRows();

    toggleHidden(empty, visibleRows.length !== 0);

    // Focus owner = snapshot focusedRowId if the row survives
    // VISIBLY, else the previous owner, else the first visible row. Exactly
    // one tabindex=0 row exists at any time — and a hidden row is not
    // focusable, so every candidate must be checked for visibility
    // (a hidden owner would leave the view with zero tab stops).
    const visibleOwner = (id: string | null): string | null => {
      if (id === null) return null;
      const els = rows.get(id);
      return els !== undefined && !els.item.hasAttribute("hidden") ? id : null;
    };
    const snapId = snapshot.focusedRowId;
    const owner =
      visibleOwner(snapId)
      ?? visibleOwner(snapId !== null ? agentParentOf(snapId) : null)
      ?? visibleOwner(focusedId)
      ?? visibleOwner(focusedId !== null ? agentParentOf(focusedId) : null)
      ?? visibleOwner(focusedParent)
      ?? visibleIds()[0]
      ?? null;
    if (owner !== null) {
      own(owner);
      if (restoreFocus && focusedRow !== rows.get(owner)?.item) rows.get(owner)?.item.focus();
      else if (focusInsideRow && focusedRow !== undefined && !focusedRow.isConnected) rows.get(owner)?.item.focus();
    } else {
      focusedId = null;
    }
  }

  function dispose(): void {
    disposed = true;
    rows.clear();
    current.clear();
    root.remove();
  }

  return { root, update, filter, focusFirst, activateFirst, dispose };
}
