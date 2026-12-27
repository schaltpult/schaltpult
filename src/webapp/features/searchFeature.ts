// 8F5: search over the shared roots projection and the pending-request
// strip out of main.ts. The moved bodies are the pre-split text; only
// module-scope reads became `ctx.*`. No module-scope mutable state. The feature
// owns `pendingRequests` and `renderPendingStrip`; main's `setDisplay` calls it.

import type { ClientCommand } from "../../wire/clientCommands.js";
import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import { projectOtherPending, projectPendingStrip } from "../../agentOverview/pendingStrip.js";
import { PRIMARY_STATE_LABELS } from "../../agentOverview/projection.js";
import { backgroundTaskText } from "../../presentation/backgroundText.js";
import { queuedBadgeLabel } from "../../presentation/queueText.js";
import type { ProjectGroup } from "../../agentOverview/projectFeed.js";
import type { OtherTarget } from "../../webview/overviewGroups.js";
import { matchSummary, searchOtherProjects, searchOverview, type OtherSearchHit, type SearchHit } from "../../agentOverview/search.js";
import type { EscapeStack } from "../escapeStack.js";
import { focusableIn } from "../focusable.js";
import { createPendingRequestsStrip } from "../pendingRequestsStrip.js";
import { cardById } from "../../client/overviewLookup.js";
import type { ShellController } from "../shell.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
type State = "connecting" | "authorized" | "unauthorized" | "disconnected";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `closeLauncher` is the launcher feature's close; the strip is
 * created here and its listeners are registered by `mount()`. */
export type SearchFeatureCtx = {
  readonly shell: ShellController;
  readonly escapeStack: EscapeStack;
  lastOverviewSnapshot(): OverviewSnapshot | undefined;
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId" | "currentChildId">;
  connectionState(): State;
  connectionIsLive(): boolean;
  pendingStripFocusChatId(): string | undefined;
  setPendingStripFocusChatId(next: string | undefined): void;
  requestRootActivation(chatId: string): void;
  closeLauncher(restoreFocus: boolean): void;
  postToHost(message: ClientCommand): void;
  /** The chats of the other projects and the way to them. */
  otherProjects?(): readonly ProjectGroup[];
  openOther?(target: OtherTarget): void;
};

export type SearchFeature = {
  mount(): void;
  open(): void;
  close(restoreFocus?: boolean): void;
  renderResults(): void;
  renderPendingStrip(): void;
  openPendingRequest(chatId: string, childId?: string): void;
  focusAfterRootReveal(): void;
};

export function createSearchFeature(ctx: SearchFeatureCtx): SearchFeature {
  const shell = ctx.shell;

  /** The pending-request strip. Rows come from the same roots
   * snapshot the cards do; Open requests the one existing selection intent and
   * the strip itself never answers, declines, cancels or selects. */
  const pendingRequests = createPendingRequestsStrip({
    region: shell.regions.pendingRequests,
    list: shell.regions.pendingRequestList,
    overflow: shell.regions.pendingRequestsOverflow,
    status: shell.regions.pendingRequestsStatus,
    onOpen: (chatId: string, childId?: string, projectId?: string) => {
      if (projectId === undefined) return openPendingRequest(chatId, childId);
      if (ctx.otherProjects?.().find(group => group.projectId === projectId)?.cards.some(card => card.chatId === chatId) !== true) return pendingRequests.staleOpen();
      ctx.openOther?.({ projectId, chatId, ...(childId === undefined ? {} : { childId }) });
    },
    focusFallback: () => document.getElementById("new-conversation"),
  });

  // --- Search over the shared roots projection ---------------

  /** Pure presentation over facts already delivered: the mounted card list is
   * never reordered, disposed or used as the result store. The
   * same snapshot also yields child hits, so Find reaches a child behind a
   * collapsed branch or an idle group without a request, a frame or an ACP call. */
  let searchOpen = false;
  let searchQuery = "";
  /** `<chatId>\u0000<childId>`; the child id is empty for a root hit. */
  let searchFocusKey: string | undefined;

  function searchKey(chatId: string, childId?: string, projectId?: string): string {
    return `${chatId}\u0000${childId ?? ""}${projectId === undefined ? "" : `\u0000${projectId}`}`;
  }

  function searchResultButtons(): HTMLButtonElement[] {
    return Array.from(shell.regions.searchResults.querySelectorAll<HTMLButtonElement>(".search-result"));
  }

  function focusSearchResult(index: number): void {
    const buttons = searchResultButtons();
    const target = buttons[index];
    if (target === undefined) return;
    for (const button of buttons) button.tabIndex = button === target ? 0 : -1;
    searchFocusKey = searchKey(target.dataset.chatId ?? "", target.dataset.childId, target.dataset.projectId);
    target.focus();
  }

  function buildSearchHit(hit: SearchHit, focus: boolean): HTMLElement {
    const { card } = hit;
    const item = document.createElement("div");
    item.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.type = "button";
    button.className = hit.kind === "child" ? "search-result search-result-child" : "search-result";
    button.dataset.chatId = card.chatId;
    button.dataset.kind = hit.kind;
    button.dataset.primary = card.primary;
    if (hit.kind === "child") button.dataset.childId = hit.row.childId;
    button.tabIndex = focus ? 0 : -1;
    const title = document.createElement("span");
    title.className = "search-result-title";
    // Host-projected text only, always through textContent.
    title.textContent = hit.kind === "child" ? hit.row.title : card.title;
    const meta = document.createElement("span");
    meta.className = "search-result-meta";
    // A child's secondary line is its host ancestor path; a root keeps
    // the shipped agent · directory line.
    meta.textContent = hit.kind === "child"
      ? hit.ancestryLabel
      : `${card.agentDisplayName} · ${card.directoryLabel}`;
    meta.title = hit.kind === "child" ? hit.ancestryLabel : card.directoryFull;
    const state = document.createElement("span");
    state.className = "search-result-state";
    state.textContent = hit.kind === "child" ? "Subagent" : PRIMARY_STATE_LABELS[card.primary];
    const badges = document.createElement("span");
    badges.className = "search-result-badges";
    if (hit.kind === "child") {
      if (hit.row.needsInput) badges.append(chip("Needs input"));
      else if (hit.row.unread) badges.append(chip("New activity"));
    } else {
      if (card.unread) badges.append(chip("New activity"));
      if (card.draft) badges.append(chip("Draft"));
      const queuedLabel = queuedBadgeLabel(card.queued ?? 0);
      if (queuedLabel !== undefined) badges.append(chip(queuedLabel));
      if ((card.background ?? 0) > 0) badges.append(chip(backgroundTaskText(card.background ?? 0)));
    }
    button.append(title, meta, state, badges);
    button.addEventListener("click", () => activateSearchHit(hit));
    item.append(button);
    return item;
  }

  /** A result in another project names it; choosing it switches. */
  function buildOtherHit(hit: OtherSearchHit, focus: boolean): HTMLElement {
    const { card, child, group } = hit;
    const item = document.createElement("div");
    item.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.type = "button";
    button.className = `search-result search-result-other${child === undefined ? "" : " search-result-child"}`;
    button.dataset.projectId = group.projectId;
    button.dataset.chatId = card.chatId;
    button.dataset.primary = card.primary;
    if (child !== undefined) button.dataset.childId = child.childId;
    button.tabIndex = focus ? 0 : -1;
    const title = document.createElement("span");
    title.className = "search-result-title";
    title.textContent = child?.title ?? card.title;
    const meta = document.createElement("span");
    meta.className = "search-result-meta";
    meta.textContent = `Project ${group.name} · ${child === undefined ? card.agentDisplayName : card.title}`;
    const state = document.createElement("span");
    state.className = "search-result-state";
    state.textContent = child === undefined ? PRIMARY_STATE_LABELS[card.primary] : "Subagent";
    const badges = document.createElement("span");
    badges.className = "search-result-badges";
    if (child?.needsInput === true) badges.append(chip("Needs input"));
    button.append(title, meta, state, badges);
    button.addEventListener("click", () => {
      const now = ctx.otherProjects?.().find(candidate => candidate.projectId === group.projectId)?.cards.find(candidate => candidate.chatId === card.chatId);
      if (now === undefined || (child !== undefined && now.activeChildren?.some(candidate => candidate.childId === child.childId) !== true)) {
        shell.regions.searchStatus.textContent = "That conversation is no longer open.";
        return;
      }
      ctx.openOther?.({ projectId: group.projectId, chatId: card.chatId, ...(child === undefined ? {} : { childId: child.childId }) });
    });
    item.append(button);
    return item;
  }

  function chip(text: string): HTMLElement {
    const badge = document.createElement("span");
    badge.className = "search-result-badge";
    badge.textContent = text;
    return badge;
  }

  /** Revalidate against the CURRENT snapshot membership at
   * click time; a gone card changes nothing but the status line.
   * A child hit posts the local select intent only — the host reveals the
   * whole path, and no search request or ACP call is introduced. */
  function activateSearchHit(hit: SearchHit): void {
    const chatId = hit.card.chatId;
    const lastOverviewSnapshot = ctx.lastOverviewSnapshot();
    const card = lastOverviewSnapshot === undefined ? undefined : cardById(lastOverviewSnapshot.cards, chatId);
    if (card === undefined) {
      shell.regions.searchStatus.textContent = "That conversation is no longer open.";
      return;
    }
    if (hit.kind === "child") {
      const row = (card.children ?? []).find(candidate =>
        candidate.childId === hit.row.childId && candidate.idleGroup === undefined);
      if (row === undefined) {
        shell.regions.searchStatus.textContent = "That conversation is no longer open.";
        return;
      }
      if (ctx.escapeStack.isOpen("launcher")) ctx.closeLauncher(false);
      ctx.postToHost({ command: "overview/select-child", chatId, childId: row.childId });
      closeSearch(false);
      shell.regions.runningSearch.focus();
      return;
    }
    ctx.requestRootActivation(chatId);
    closeSearch(false);
    // Focus the selected card's activation control; fall back to the toggle.
    const cards = Array.from(shell.regions.runningMount.querySelectorAll<HTMLElement>(".card"));
    const target = cards.find(element => element.dataset.chatId === chatId)?.querySelector<HTMLElement>(".card-main");
    (target ?? shell.regions.runningSearch).focus();
  }

  /** The strip reveals, never answers. A row whose root left the
   * current snapshot is inert apart from the one status sentence. */
  function openPendingRequest(chatId: string, childId?: string): void {
    const lastOverviewSnapshot = ctx.lastOverviewSnapshot();
    const card = lastOverviewSnapshot === undefined ? undefined : cardById(lastOverviewSnapshot.cards, chatId);
    if (card === undefined) {
      pendingRequests.staleOpen();
      return;
    }
    // A child row opens the child itself through the shipped
    // local selection intent — zero ACP calls, membership revalidated host-side.
    if (childId !== undefined) {
      if (!(card.children ?? []).some((row) => row.childId === childId)) {
        pendingRequests.staleOpen();
        return;
      }
      if (ctx.escapeStack.isOpen("launcher")) ctx.closeLauncher(false);
      ctx.postToHost({ command: "overview/select-child", chatId, childId });
      ctx.setPendingStripFocusChatId(chatId);
      return;
    }
    // The launcher closes through its own Cancel-launch path: no launch, no
    // cancel-turn and no stored values are sent anywhere.
    if (ctx.escapeStack.isOpen("launcher")) ctx.closeLauncher(false);
    ctx.requestRootActivation(chatId);
    ctx.setPendingStripFocusChatId(chatId);
  }

  /** The strip is a projection of the SAME roots snapshot the cards render. */
  function renderPendingStrip(): void {
    const snapshot = ctx.lastOverviewSnapshot();
    const projected = snapshot === undefined
      ? { rows: [], overflow: false }
      : projectPendingStrip(snapshot, ctx.session.currentChatId, ctx.session.currentChildId);
    const rows = [...projected.rows, ...projectOtherPending(ctx.otherProjects?.() ?? [])];
    pendingRequests.render(
      rows,
      projected.overflow || rows.length > 2,
      // The display state is the only consent flag.
      // No strip row while the connection is not live; it is
      // recomputed here again once the base installs.
      ctx.connectionState() === "authorized" && ctx.connectionIsLive() && ctx.session.selection.kind === "present"
        && shell.regions.chat.dataset.display !== "consent",
    );
  }

  function firstFocusableIn(container: ParentNode): HTMLElement | undefined {
    return focusableIn(container)[0];
  }

  /** Exactly one focus move after a confirmed presentation — the
   * revealed card's first control, else the composer, else New conversation. */
  function focusAfterRootReveal(): void {
    const slot = shell.regions.chatMount.querySelector<HTMLElement>("[data-role='interaction-slot']");
    const target = (slot === null ? undefined : firstFocusableIn(slot))
      ?? shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']")
      ?? document.getElementById("new-conversation");
    target?.focus();
  }

  function renderSearch(): void {
    if (!searchOpen) return;
    if (searchQuery.trim() === "") {
      const hadResultFocus = searchResultButtons().some(button => button === document.activeElement);
      shell.regions.searchResults.replaceChildren();
      shell.regions.searchResults.hidden = true;
      shell.regions.searchStatus.textContent = "";
      delete shell.regions.running.dataset.searching;
      searchFocusKey = undefined;
      if (hadResultFocus) shell.regions.searchInput.focus();
      return;
    }
    shell.regions.running.dataset.searching = "true";
    const cards = ctx.lastOverviewSnapshot()?.cards ?? [];
    // The open project's results come first.
    const results = [
      ...searchOverview(cards, searchQuery).map(hit => ({
        key: searchKey(hit.card.chatId, hit.kind === "child" ? hit.row.childId : undefined),
        build: (focus: boolean) => buildSearchHit(hit, focus),
      })),
      ...searchOtherProjects(ctx.otherProjects?.() ?? [], searchQuery).map(hit => ({
        key: searchKey(hit.card.chatId, hit.child?.childId, hit.group.projectId),
        build: (focus: boolean) => buildOtherHit(hit, focus),
      })),
    ];
    const previousFocus = searchFocusKey;
    const focusWasInResults = previousFocus !== undefined
      && searchResultButtons().some(button => button === document.activeElement);
    const kept = previousFocus === undefined ? -1 : results.findIndex(hit => hit.key === previousFocus);
    const focusKey = results.length === 0 ? undefined : results[kept === -1 ? 0 : kept]!.key;
    if (focusWasInResults && kept === -1) {
      // A background snapshot removed the focused result: keep the query, put
      // focus back on the field and tell the truth.
      shell.regions.searchInput.focus();
      shell.regions.searchStatus.textContent = "That conversation is no longer open.";
    } else {
      // One total — child hits are counted with root hits.
      shell.regions.searchStatus.textContent = results.length === 0 ? "" : matchSummary(results.length);
    }
    if (results.length === 0) {
      const block = document.createElement("div");
      block.className = "search-empty";
      const heading = document.createElement("p");
      heading.textContent = `No conversations match "${searchQuery.trim()}".`;
      const body = document.createElement("p");
      body.textContent = "Search matches conversation titles, agent names, directory labels and subagent titles.";
      block.append(heading, body);
      shell.regions.searchResults.replaceChildren(block);
    } else {
      shell.regions.searchResults.replaceChildren(...results.map(hit => hit.build(hit.key === focusKey)));
      // The rows are new; the focus goes on in the one that had it.
      if (focusWasInResults && kept !== -1) searchResultButtons()[kept]?.focus();
    }
    shell.regions.searchResults.hidden = false;
    searchFocusKey = focusKey;
  }

  function openSearch(): void {
    if (searchOpen) return;
    searchOpen = true;
    ctx.escapeStack.open("search");
    searchQuery = "";
    searchFocusKey = undefined;
    shell.regions.searchInput.value = "";
    shell.regions.searchRow.hidden = false;
    shell.regions.searchResults.hidden = true;
    shell.regions.searchResults.replaceChildren();
    shell.regions.searchStatus.textContent = "";
    shell.regions.runningSearch.setAttribute("aria-expanded", "true");
    shell.regions.searchInput.focus();
  }

  function closeSearch(restoreFocus = true): void {
    if (!searchOpen) return;
    const hadQuery = searchQuery.trim() !== "";
    searchOpen = false;
    ctx.escapeStack.close("search");
    searchQuery = "";
    searchFocusKey = undefined;
    shell.regions.searchInput.value = "";
    shell.regions.searchRow.hidden = true;
    shell.regions.searchResults.hidden = true;
    shell.regions.searchResults.replaceChildren();
    delete shell.regions.running.dataset.searching;
    shell.regions.runningSearch.setAttribute("aria-expanded", "false");
    shell.regions.searchStatus.textContent = hadQuery ? "Search cleared." : "";
    if (restoreFocus) shell.regions.runningSearch.focus();
  }

  function mount(): void {
    shell.regions.runningSearch.addEventListener("click", () => {
      if (searchOpen) closeSearch(true);
      else openSearch();
    });
    shell.regions.searchClose.addEventListener("click", () => closeSearch(true));
    shell.regions.searchInput.addEventListener("input", () => {
      const previous = searchQuery;
      searchQuery = shell.regions.searchInput.value;
      renderSearch();
      if (previous.trim() !== "" && searchQuery.trim() === "") {
        shell.regions.searchStatus.textContent = "Search cleared.";
      }
    });
    shell.regions.searchInput.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      focusSearchResult(0);
    });
    shell.regions.searchResults.addEventListener("keydown", event => {
      const buttons = searchResultButtons();
      if (buttons.length === 0) return;
      const current = buttons.findIndex(button => button === document.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusSearchResult((current + 1 + buttons.length) % buttons.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusSearchResult((current - 1 + buttons.length) % buttons.length);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusSearchResult(0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusSearchResult(buttons.length - 1);
      }
    });
  }

  return {
    mount,
    open: openSearch,
    close: closeSearch,
    renderResults: renderSearch,
    renderPendingStrip,
    openPendingRequest,
    focusAfterRootReveal,
  };
}
