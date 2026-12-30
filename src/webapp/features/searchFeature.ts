// 8F5: search over the shared roots projection out of main.ts. The moved
// bodies are the pre-split text; only module-scope reads became `ctx.*`. No
// module-scope mutable state. The pending-request strip lives in
// pendingRequestsFeature.ts.

import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import { PRIMARY_STATE_LABELS } from "../../agentOverview/projection.js";
import { backgroundTaskText } from "../../presentation/backgroundText.js";
import { queuedBadgeLabel } from "../../presentation/queueText.js";
import type { ProjectGroup } from "../../agentOverview/projectFeed.js";
import type { OtherTarget } from "../../webview/overviewGroups.js";
import {
  matchSummary,
  searchOtherProjects,
  searchOverview,
  type OtherSearchHit,
  type SearchHit,
} from "../../agentOverview/search.js";
import { PENDING_STALE_COPY } from "../pendingRequestsStrip.js";
import { cardById } from "../../client/overviewLookup.js";
import { rovingGroup, syncRoving } from "../roving.js";
import type {
  ViewPort,
  HostPort,
  ConnectionPort,
} from "../featurePorts.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `closeLauncher` is the launcher feature's close. */
type SearchFeatureCtx = ViewPort & HostPort
  & Pick<ConnectionPort, "lastOverviewSnapshot"> & {
  requestRootActivation(chatId: string): void;
  closeLauncher(restoreFocus: boolean): void;
  /** The chats of the other projects and the way to them. */
  otherProjects?(): readonly ProjectGroup[];
  openOther?(target: OtherTarget): void;
};

type SearchFeature = {
  mount(): void;
  open(): void;
  close(restoreFocus?: boolean): void;
  renderResults(): void;
};

type ResultRow = {
  className: string;
  dataset: Record<string, string>;
  focus: boolean;
  title: string;
  meta: string;
  metaTitle?: string;
  state: string;
  badges: readonly string[];
  onActivate(): void;
};

export function createSearchFeature(ctx: SearchFeatureCtx): SearchFeature {
  const shell = ctx.shell;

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
    syncRoving(buttons, index);
    searchFocusKey = searchKey(target.dataset.chatId ?? "", target.dataset.childId, target.dataset.projectId);
    target.focus();
  }

  function chip(text: string): HTMLElement {
    const badge = document.createElement("span");
    badge.className = "search-result-badge";
    badge.textContent = text;
    return badge;
  }

  /** Both hit types share this result-row structure. */
  function buildResultRow(row: ResultRow): HTMLElement {
    const item = document.createElement("div");
    item.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.type = "button";
    button.className = row.className;
    for (const [name, value] of Object.entries(row.dataset)) button.dataset[name] = value;
    button.tabIndex = row.focus ? 0 : -1;
    const title = document.createElement("span");
    title.className = "search-result-title";
    // Host-projected text only, always through textContent.
    title.textContent = row.title;
    const meta = document.createElement("span");
    meta.className = "search-result-meta";
    meta.textContent = row.meta;
    if (row.metaTitle !== undefined) meta.title = row.metaTitle;
    const state = document.createElement("span");
    state.className = "search-result-state";
    state.textContent = row.state;
    const badges = document.createElement("span");
    badges.className = "search-result-badges";
    for (const text of row.badges) badges.append(chip(text));
    button.append(title, meta, state, badges);
    button.addEventListener("click", row.onActivate);
    item.append(button);
    return item;
  }

  function buildSearchHit(hit: SearchHit, focus: boolean): HTMLElement {
    const { card } = hit;
    const child = hit.kind === "child";
    const badges: string[] = [];
    if (child) {
      if (hit.row.needsInput) badges.push(SHARED_TERMS.needsInput);
      else if (hit.row.unread) badges.push("New activity");
    } else {
      if (card.unread) badges.push("New activity");
      if (card.draft) badges.push("Draft");
      const queuedLabel = queuedBadgeLabel(card.queued ?? 0);
      if (queuedLabel !== undefined) badges.push(queuedLabel);
      if ((card.background ?? 0) > 0) badges.push(backgroundTaskText(card.background ?? 0));
    }
    return buildResultRow({
      className: child ? "search-result search-result-child" : "search-result",
      dataset: {
        chatId: card.chatId,
        kind: hit.kind,
        primary: card.primary,
        ...(child ? { childId: hit.row.childId } : {}),
      },
      focus,
      title: child ? hit.row.title : card.title,
      // A child's secondary line is its host ancestor path; a root keeps
      // the shipped agent · directory line.
      meta: child ? hit.ancestryLabel : `${card.agentDisplayName} · ${card.directoryLabel}`,
      metaTitle: child ? hit.ancestryLabel : card.directoryFull,
      state: child ? "Subagent" : PRIMARY_STATE_LABELS[card.primary],
      badges,
      onActivate: () => activateSearchHit(hit),
    });
  }

  /** A result in another project names it; choosing it switches. */
  function buildOtherHit(hit: OtherSearchHit, focus: boolean): HTMLElement {
    const { card, child, group } = hit;
    return buildResultRow({
      className: `search-result search-result-other${child === undefined ? "" : " search-result-child"}`,
      dataset: {
        projectId: group.projectId,
        chatId: card.chatId,
        primary: card.primary,
        ...(child === undefined ? {} : { childId: child.childId }),
      },
      focus,
      title: child?.title ?? card.title,
      meta: `Project ${group.name} · ${child === undefined ? card.agentDisplayName : card.title}`,
      state: child === undefined ? PRIMARY_STATE_LABELS[card.primary] : "Subagent",
      badges: child?.needsInput === true ? [SHARED_TERMS.needsInput] : [],
      onActivate: () => {
        const now = ctx.otherProjects?.().find(candidate => candidate.projectId === group.projectId)?.cards.find(candidate => candidate.chatId === card.chatId);
        if (now === undefined || (child !== undefined && now.activeChildren?.some(candidate => candidate.childId === child.childId) !== true)) {
          shell.regions.searchStatus.textContent = PENDING_STALE_COPY;
          return;
        }
        ctx.openOther?.({ projectId: group.projectId, chatId: card.chatId, ...(child === undefined ? {} : { childId: child.childId }) });
      },
    });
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
      shell.regions.searchStatus.textContent = PENDING_STALE_COPY;
      return;
    }
    if (hit.kind === "child") {
      const row = (card.children ?? []).find(candidate =>
        candidate.childId === hit.row.childId && candidate.idleGroup === undefined);
      if (row === undefined) {
        shell.regions.searchStatus.textContent = PENDING_STALE_COPY;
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
      shell.regions.searchStatus.textContent = PENDING_STALE_COPY;
    } else {
      // One total — child hits are counted with root hits.
      shell.regions.searchStatus.textContent = results.length === 0 ? "" : matchSummary(results.length);
    }
    if (results.length === 0) {
      const block = document.createElement("div");
      block.className = "search-empty";
      const heading = document.createElement("p");
      heading.textContent = SHARED_TERMS.emptyStates.noChatsMatch({ query: searchQuery.trim() });
      const body = document.createElement("p");
      body.textContent = "Search matches chat titles, agent names, directory labels and subagent titles.";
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
    ctx.escapeStack.open("search", () => closeSearch(true));
    searchQuery = "";
    searchFocusKey = undefined;
    shell.regions.searchInput.value = "";
    shell.regions.searchRow.hidden = false;
    shell.regions.searchResults.hidden = true;
    shell.regions.searchResults.replaceChildren();
    shell.regions.searchStatus.textContent = "";
    shell.regions.runningSearch.setAttribute("aria-expanded", "true");
    shell.setSearchOpen?.(true);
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
    shell.setSearchOpen?.(false);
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
      rovingGroup(event, {
        items: buttons,
        index: buttons.findIndex(button => button === document.activeElement),
        axis: "vertical",
        activate: next => focusSearchResult(next),
      });
    });
  }

  return {
    mount,
    open: openSearch,
    close: closeSearch,
    renderResults: renderSearch,
  };
}
