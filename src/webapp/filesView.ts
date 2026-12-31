// The inert Files tree and viewer. Build once, patch
// in place like the pending-request strip. Every host string — names, paths,
// refusal bodies — is inserted with textContent/createTextNode only; the module
// carries no markup sink, no embedded document and no link attributes.

import { COMMAND_COPY, SHARED_TERMS } from "../presentation/commandCopy.js";
import { FILES_DEFAULT_WIDTH, FILES_HINT_VERSION, type FilesEntryView, type FilesRefusal } from "../files/contract.js";
import { KIND_LETTER, kindLabel } from "../presentation/uncommittedChanges.js";
import type { GitChange, GitChangeKind } from "../wire/gitView.js";
import { refusalCopy } from "../files/refusalCopy.js";
import type { FilesRefusalCopy } from "../files/refusalCopy.js";
import type { HostMessage } from "../wire/protocol.js";
import { icon } from "../webview/icons.js";
import { emptyState } from "./emptyState.js";
import { basename } from "../util/format.js";
import {
  clampFilesWidth, clampTreeHeight, decodeTreeHeight, readFilesHint, writeFilesHint,
  FILES_TREE_HEIGHT_KEY, FILES_TREE_MIN, isProjectRelativePath, lineSlice, sortEntries,
  stepTreeHeight, toggleExpanded, treeHeightMax, visibleEntries, type FilesHint,
} from "./filesState.js";
import { safeGet, safeSet } from "./safeStorage.js";
import { bindSplitter, type SplitterBinding } from "./splitterBinding.js";

export type FilesFrame = Extract<HostMessage, { t: "files/listing" | "files/content" | "files/refused" | "files/open" }>;

export type FilesViewHandlers = {
  onList(path: string): void;
  onRead(path: string, line?: number): void;
  onToggleHidden(showHidden: boolean): void;
  onToggleWrap(wrap: boolean): void;
  onRefresh(): void;
  onClose(): void;
  onOpenProjects?(): void;
};

type FilesHintStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

type FilesViewOptions = {
  root: HTMLElement;
  on: FilesViewHandlers;
  projectId?: string | null;
  /** 53 gap 3: the project path shown in the header; defaults to the id. */
  projectLabel?: string | null;
  storage?: FilesHintStorage | null;
  viewportWidth?: number;
  railWidth?: number;
};

export type FilesView = {
  update(frame: FilesFrame): void;
  setOpen(open: boolean): void;
  /** Bind the view to the tab's current project; resets old navigation. */
  setProject(projectId: string | null, projectLabel?: string | null): void;
  /** Exactly one root list and (when a file is open) one read. */
  refresh(): void;
  /** The clamped width preference the tab hint restored. */
  width(): number;
  dispose(): void;
  focus(): void;
  /** Clamp and remember a new width preference (the separator gesture). */
  setWidth(pref: number, viewportWidth: number, railWidth: number, persistNow?: boolean): number;
  /** Open a project-relative file at an optional line (expands ancestors,
   * requests listings and the read, scrolls the line into view). */
  openFile(path: string, line?: number): void;
  /** What differs from the last commit; a file that is gone marks its folders alone. */
  setGitChanges(changes: readonly GitChange[]): void;
  /** Files changed by the shown conversation (project-relative paths). */
  setChangedFiles(paths: readonly string[]): void;
  /** Drop in-flight listing requests whose answers died with the socket. */
  connectionLost(): void;
  /** Retry the listings that were in flight when the connection dropped. */
  connectionRestored(): void;
};

type ContentState =
  | { kind: "none" }
  | { kind: "loading"; path: string }
  | { kind: "content"; path: string; text: string; line: number | null }
  | { kind: "refused"; copy: FilesRefusalCopy; path: string | null; outcome: FilesRefusal };

type RowView = { path: string; element: HTMLElement; level: number; kind: "dir" | "file" };

/** The per-project navigation state reset together on a project switch. */
type FilesNavigation = {
  listings: Map<string, FilesEntryView[]>;
  loading: Set<string>;
  /** Listings whose request died with the connection; retried on reconnect. */
  awaitingReconnect: Set<string>;
  expanded: Set<string>;
  openPath: string | null;
  selectedPath: string | null;
  contentState: ContentState;
  /** The last file path requested; a late answer for any other path is stale. */
  requestedPath: string | null;
  requestedLine: number | null;
  focusPath: string | null;
  visibleRows: RowView[];
  /** Refusals are keyed by directory path so one vanished nested folder keeps
   * its row and the still-valid root rows; "" is the root. */
  treeRefusals: Map<string, FilesRefusal>;
  /** Expansion seeded by the tab hint (never by a gesture); a refused restore
   * drops it again while a user's expansion survives. */
  restoredExpansion: Set<string>;
};

function initialNavigation(): FilesNavigation {
  return {
    listings: new Map(),
    loading: new Set(),
    awaitingReconnect: new Set(),
    expanded: new Set(),
    openPath: null,
    selectedPath: null,
    contentState: { kind: "none" },
    requestedPath: null,
    requestedLine: null,
    focusPath: null,
    visibleRows: [],
    treeRefusals: new Map(),
    restoredExpansion: new Set(),
  };
}

/** Outcomes that are real refusals and keep the error heading tone; every
 * other Files state is neutral (proposal S1). */
const REFUSAL_OUTCOMES: ReadonlySet<string> = new Set([
  "missing", "unreadable", "not-a-file", "not-a-directory", "binary",
  "unsupported-encoding", "too-large", "too-many-lines", "outside-project", "unavailable",
]);

function ancestorsOf(path: string): string[] {
  const parts = path.split("/");
  const out: string[] = [];
  for (let index = 1; index < parts.length; index++) out.push(parts.slice(0, index).join("/"));
  return out;
}

export function createFilesView(options: FilesViewOptions): FilesView {
  const root = options.root;
  // The shell and every webapp controller build nodes from the ambient document.
  const doc = document;
  const handlers = options.on;
  const storage: FilesHintStorage | null = options.storage === undefined
    ? ((globalThis as { sessionStorage?: FilesHintStorage }).sessionStorage ?? null)
    : options.storage;
  let projectId = options.projectId === undefined ? null : options.projectId;
  let projectLabel = options.projectLabel === undefined ? null : options.projectLabel;

  const make = (tag: string, id?: string, className?: string): HTMLElement => {
    const node = doc.createElement(tag);
    if (id !== undefined) node.id = id;
    if (className !== undefined) node.className = className;
    return node;
  };

  // §6.1 — ids are stable; the region owns every node below it.
  const head = make("div", "files-head", "region-head");
  const heading = make("h2", "files-heading");
  heading.textContent = COMMAND_COPY["panel.files"].label;
  const rootLabel = make("span", "files-root-label");
  rootLabel.dataset.role = "files-root";
  rootLabel.classList.add("files-root-chip");
  const controls = make("div", "files-controls");
  const hiddenToggle = make("button", "files-hidden-toggle");
  hiddenToggle.setAttribute("type", "button");
  hiddenToggle.className = "acp-icon-btn";
  hiddenToggle.setAttribute("aria-label", COMMAND_COPY["files.showHidden"].label);
  hiddenToggle.title = COMMAND_COPY["files.showHidden"].label;
  hiddenToggle.setAttribute("aria-pressed", "false");
  hiddenToggle.append(icon("eye", 16));
  const wrapToggle = make("button", "files-wrap-toggle");
  wrapToggle.setAttribute("type", "button");
  wrapToggle.className = "acp-icon-btn";
  wrapToggle.setAttribute("aria-label", COMMAND_COPY["files.wrapLines"].label);
  wrapToggle.title = COMMAND_COPY["files.wrapLines"].label;
  wrapToggle.setAttribute("aria-pressed", "false");
  wrapToggle.append(icon("wrap-text", 16));
  const refresh = make("button", "files-refresh");
  refresh.setAttribute("type", "button");
  refresh.className = "acp-icon-btn";
  refresh.setAttribute("aria-label", COMMAND_COPY["files.refresh"].label);
  refresh.title = COMMAND_COPY["files.refresh"].label;
  refresh.append(icon("refresh-cw", 16));
  const close = make("button", "files-close");
  close.setAttribute("type", "button");
  close.className = "acp-icon-btn";
  close.setAttribute("aria-label", COMMAND_COPY["files.close"].label);
  close.title = COMMAND_COPY["files.close"].label;
  close.append(icon("x", 16));
  controls.append(hiddenToggle, refresh, close);
  head.append(heading, rootLabel, controls);

  const treePane = make("div", "files-tree-pane");
  const tree = make("ul", "files-tree");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", COMMAND_COPY["panel.files"].aria);
  tree.setAttribute("aria-multiselectable", "false");
  const treeState = make("div", "files-tree-state");
  treeState.dataset.role = "files-tree-state";
  treeState.hidden = true;
  treePane.append(tree, treeState);

  const treeSplit = make("div", "files-tree-split");
  treeSplit.setAttribute("role", "separator");
  treeSplit.setAttribute("aria-orientation", "horizontal");
  treeSplit.setAttribute("aria-label", "Resize file tree");
  treeSplit.setAttribute("aria-valuemin", String(FILES_TREE_MIN));
  treeSplit.tabIndex = 0;

  const contentPane = make("div", "files-content-pane");
  contentPane.dataset.role = "files-content-pane";
  const contentHead = make("div", "files-content-head");
  const contentPath = make("span", "files-content-path");
  contentPath.dataset.role = "files-meta";
  const contentLine = make("span", "files-content-line");
  contentLine.dataset.role = "files-meta";
  const contentActions = make("div", undefined, "files-content-actions");
  contentActions.append(wrapToggle);
  contentHead.append(contentPath, contentLine, contentActions);
  const contentScroll = make("div", "files-content-scroll");
  contentScroll.dataset.wrap = "false";
  const content = make("div", "files-content");
  content.dataset.role = "files-content";
  content.dataset.outcome = "none";
  content.setAttribute("role", "region");
  content.setAttribute("aria-label", "File content");
  content.tabIndex = 0;
  contentScroll.append(content);
  contentPane.append(contentHead, contentScroll);

  const announcer = make("p", "files-announcer");
  announcer.setAttribute("role", "status");
  announcer.setAttribute("aria-live", "polite");
  announcer.setAttribute("aria-atomic", "true");
  announcer.className = "sr-only";

  root.append(head, treePane, treeSplit, contentPane, announcer);
  root.hidden = true;

  let showHidden = false;
  let wrap = false;
  let nav = initialNavigation();
  // The hint's scroll offsets are applied once, after the first real
  // listing/content render (never on the loading placeholder).
  let pendingTreeScroll: number | null = null;
  let pendingContentScroll: { top: number; left: number } | null = null;
  let opened = false;
  let disposed = false;
  let filesWidth = FILES_DEFAULT_WIDTH;
  let treeBinding: SplitterBinding | undefined;
  let changedFiles: ReadonlySet<string> = new Set();
  let changedDirs: ReadonlySet<string> = new Set();
  let gitFiles: ReadonlyMap<string, GitChangeKind> = new Map();
  let gitDirs: ReadonlySet<string> = new Set();
  let treeHeightPref = decodeTreeHeight(safeGet(storage, FILES_TREE_HEIGHT_KEY));

  function applyRootLabel(): void {
    const label = projectLabel ?? projectId;
    rootLabel.textContent = label ?? SHARED_TERMS.emptyStates.filesNoProject;
    rootLabel.title = label ?? "";
  }
  applyRootLabel();

  function announce(text: string): void {
    announcer.textContent = text;
  }

  function scrollHintValue(live: number, pending: number | null): number {
    const current = Math.max(0, live || 0);
    return current === 0 && pending !== null ? Math.max(0, pending) : current;
  }

  function persist(): void {
    // The view owns no hint until a project is bound; the constructor
    // must never write a default hint over the tab's real one.
    if (storage === null || disposed || projectId === null) return;
    const hint: FilesHint = {
      v: FILES_HINT_VERSION,
      projectId,
      selectedPath: nav.selectedPath,
      expandedDirs: [...nav.expanded],
      wrap,
      hidden: showHidden,
      scroll: {
        // A restored offset still waiting for its first render wins over the
        // empty DOM that would otherwise overwrite it with zero.
        treeTop: scrollHintValue(tree.scrollTop, pendingTreeScroll),
        contentTop: scrollHintValue(contentScroll.scrollTop, pendingContentScroll?.top ?? null),
        contentLeft: scrollHintValue(contentScroll.scrollLeft, pendingContentScroll?.left ?? null),
      },
      filesWidth,
    };
    try {
      writeFilesHint(storage, hint);
    } catch {
      // storage is a hint only
    }
  }

  function persistTreeHeight(): void {
    if (storage === null || disposed) return;
    safeSet(storage, FILES_TREE_HEIGHT_KEY, String(Math.round(treeHeightPref)));
  }

  function regionHeight(): number {
    const measured = root.clientHeight;
    return typeof measured === "number" && measured > 0 ? measured : 600;
  }

  function applyTreeHeight(): void {
    const height = clampTreeHeight(treeHeightPref, regionHeight());
    treePane.style.height = `${Math.round(height)}px`;
    treeBinding?.sync();
  }

  function renderContentPath(path: string): void {
    contentPath.replaceChildren();
    contentPath.title = path;
    if (path === "") return;
    const segments = path.split("/");
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]!;
      if (index > 0) {
        const separator = make("span", undefined, "files-crumb-sep");
        separator.textContent = "/";
        contentPath.append(separator);
      }
      const isFile = index === segments.length - 1;
      const part = make("span", undefined, isFile ? "files-crumb-file" : "files-crumb-dir");
      part.textContent = segment;
      contentPath.append(part);
    }
  }

  function requestList(path: string): void {
    if (nav.loading.has(path)) return;
    nav.loading.add(path);
    handlers.onList(path);
  }

  function requestRead(path: string, line?: number): void {
    nav.requestedPath = path;
    nav.requestedLine = line === undefined ? null : line;
    handlers.onRead(path, line);
  }

  /** The line the current request asks for — preserved across a same-file refresh. */
  function lineToKeep(path: string): number | undefined {
    if (nav.requestedPath === path) return nav.requestedLine ?? undefined;
    if (nav.contentState.kind === "content" && nav.contentState.path === path) return nav.contentState.line ?? undefined;
    return undefined;
  }

  function showState(target: HTMLElement, outcome: string, copy: FilesRefusalCopy): void {
    target.dataset.outcome = outcome;
    target.replaceChildren();
    const card = make("div", undefined, "files-state");
    card.dataset.tone = REFUSAL_OUTCOMES.has(outcome) ? "error" : "neutral";
    if (copy.heading !== undefined) {
      const title = make("h3", undefined, "files-state-heading");
      title.textContent = copy.heading;
      card.append(title);
    }
    const body = make("p", undefined, "files-state-body");
    body.textContent = copy.body;
    card.append(body);
    if (copy.action !== undefined) {
      const button = make("button", undefined, "files-state-action");
      button.setAttribute("type", "button");
      if (copy.action === "refresh") {
        button.textContent = COMMAND_COPY["files.refresh"].label;
        button.addEventListener("click", () => handlers.onRefresh());
      } else if (copy.action === "show-hidden") {
        button.textContent = COMMAND_COPY["files.showHidden"].label;
        button.addEventListener("click", () => setHidden(true));
      } else {
        button.textContent = COMMAND_COPY["projects.choose"].label;
        button.addEventListener("click", () => handlers.onOpenProjects?.());
      }
      card.append(button);
    }
    target.append(card);
  }

  /** The neutral empty surface shares the stage-6 primitive; refusals keep the
   * compact Files state with its error tone. */
  function showEmptyState(target: HTMLElement, outcome: string, options: Parameters<typeof emptyState>[0]): void {
    target.dataset.outcome = outcome;
    target.replaceChildren();
    const card = emptyState(options);
    card.classList.add("files-state");
    card.dataset.tone = "neutral";
    target.append(card);
  }

  function isSelectable(entry: FilesEntryView): boolean {
    return !(entry.symlink && entry.linkTarget === "outside");
  }

  function pathOf(parent: string, name: string): string {
    return parent === "" ? name : `${parent}/${name}`;
  }

  function buildRow(entry: FilesEntryView, parent: string, level: number, out: RowView[]): HTMLElement {
    const path = pathOf(parent, entry.name);
    const row = make("li");
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(level));
    row.dataset.kind = entry.kind;
    row.dataset.path = path;
    const isExpanded = entry.kind === "dir" && nav.expanded.has(path);
    if (entry.kind === "dir") row.setAttribute("aria-expanded", isExpanded ? "true" : "false");
    if (path === nav.selectedPath) row.setAttribute("aria-selected", "true");
    const chevron = make("span", undefined, "files-row-chevron");
    chevron.setAttribute("aria-hidden", "true");
    if (entry.kind === "dir") chevron.append(icon(isExpanded ? "chevron-down" : "chevron-right", 12));
    row.append(chevron);
    const rowIcon = make("span", undefined, "files-row-icon");
    rowIcon.setAttribute("aria-hidden", "true");
    rowIcon.append(icon(entry.kind === "dir" ? (isExpanded ? "folder-open" : "folder") : "file", 14));
    row.append(rowIcon);
    if (entry.symlink) {
      row.dataset.link = "true";
      row.title = "Symbolic link";
      const glyph = make("span", undefined, "files-row-glyph");
      glyph.textContent = "↗";
      glyph.setAttribute("aria-hidden", "true");
      row.append(glyph);
    }
    const name = make("span", undefined, "files-row-name");
    name.textContent = entry.name;
    name.title = path;
    row.append(name);
    const label = [entry.name, entry.kind === "dir" ? "folder" : "file"];
    if (entry.symlink) label.push("symbolic link");
    if (entry.kind === "dir") label.push(isExpanded ? "expanded" : "collapsed");
    const inChat = entry.kind === "file" && changedFiles.has(path);
    const gitKind = entry.kind === "file" ? gitFiles.get(path) : undefined;
    if (inChat || gitKind !== undefined) {
      const badge = make("span", undefined, "files-row-badge");
      badge.textContent = gitKind === undefined ? "M" : KIND_LETTER[gitKind];
      const facts = [...(inChat ? ["Changed in this chat"] : []), ...(gitKind === undefined ? [] : [`Not committed: ${kindLabel(gitKind).toLowerCase()}`])];
      badge.title = facts.join("\n");
      row.append(badge);
      label.push(...facts.map(fact => fact.toLowerCase()));
    }
    if (entry.kind === "dir" && (changedDirs.has(path) || gitDirs.has(path))) {
      const dot = make("span", undefined, "files-row-dot");
      dot.title = "Contains changed files";
      dot.setAttribute("aria-hidden", "true");
      row.append(dot);
      label.push("contains changed files");
    }
    if (path === nav.selectedPath) label.push("selected");
    row.setAttribute("aria-label", label.join(", "));

    const selectable = isSelectable(entry);
    if (entry.symlink && entry.linkTarget === "outside") {
      row.dataset.outcome = "unsafe-link";
      row.setAttribute("aria-disabled", "true");
      const warning = make("span", undefined, "files-row-warning");
      warning.textContent = "Unsafe link";
      row.append(warning);
    }
    row.setAttribute("tabindex", "-1");
    // Rows nest inside their parent's <li>, so an unstopped click/key bubbles
    // through every ancestor row's listeners and would toggle the whole branch.
    row.addEventListener("click", (event: MouseEvent) => {
      event.stopPropagation();
      if (selectable) activate(entry, path);
    });
    row.addEventListener("keydown", (event: KeyboardEvent) => onRowKey(event, entry, path));
    out.push({ path, element: row, level, kind: entry.kind });

    if (entry.kind === "dir" && isExpanded) {
      const group = make("ul");
      group.setAttribute("role", "group");
      const children = nav.listings.get(path);
      if (children === undefined) {
        const note = make("li", undefined, "files-tree-note");
        const refusal = nav.treeRefusals.get(path);
        if (refusal === undefined) {
          note.textContent = "Loading folder…";
        } else {
          // The failing row carries the state; it is never removed.
          const copy = refusalCopy(refusal, "list", path);
          note.dataset.outcome = refusal;
          note.textContent = copy.heading === undefined ? copy.body : `${copy.heading}. ${copy.body}`;
        }
        group.append(note);
      } else {
        for (const child of visibleEntries(sortEntries(children), showHidden)) {
          group.append(buildRow(child, path, level + 1, out));
        }
      }
      row.append(group);
    }
    return row;
  }

  function renderTree(): void {
    // Rebuilding the list detaches the focused row; remember whether
    // the tree owned focus so the same row can be restored afterwards.
    const hadFocus = doc.activeElement !== null && tree.contains(doc.activeElement);
    const focusBefore = nav.focusPath;
    nav.visibleRows = [];
    tree.replaceChildren();
    if (projectId === null) {
      treeState.hidden = false;
      showState(treeState, "no-project", {
        heading: SHARED_TERMS.emptyStates.noProjectSelected,
        body: SHARED_TERMS.emptyStates.filesChooseProjectBody,
        action: "projects",
      });
      return;
    }
    const entries = nav.listings.get("");
    const rootRefusal = nav.treeRefusals.get("");
    if (rootRefusal !== undefined) {
      treeState.hidden = false;
      showState(treeState, rootRefusal, refusalCopy(rootRefusal, "list", undefined));
      return;
    }
    if (entries === undefined) {
      treeState.hidden = false;
      showState(treeState, "loading", { body: "Loading folder…" });
      return;
    }
    const visible = visibleEntries(sortEntries(entries), showHidden);
    if (visible.length === 0) {
      treeState.hidden = false;
      showState(treeState, entries.length === 0 ? "empty" : "no-visible",
        entries.length === 0
          ? { heading: SHARED_TERMS.emptyStates.emptyFolder, body: SHARED_TERMS.emptyStates.emptyFolderBody, action: "refresh" }
          : { heading: SHARED_TERMS.emptyStates.noVisibleEntries, body: SHARED_TERMS.emptyStates.noVisibleEntriesBody, action: "show-hidden" });
      return;
    }
    treeState.hidden = true;
    for (const entry of visible) tree.append(buildRow(entry, "", 1, nav.visibleRows));

    if (focusBefore !== null && nav.visibleRows.some((row) => row.path === focusBefore)) nav.focusPath = focusBefore;
    else if (nav.selectedPath !== null && nav.visibleRows.some((row) => row.path === nav.selectedPath)) nav.focusPath = nav.selectedPath;
    else nav.focusPath = nav.visibleRows[0]?.path ?? null;
    applyRovingTabindex();
    if (hadFocus && nav.focusPath !== null) focusRow(nav.focusPath);
    if (pendingTreeScroll !== null) {
      tree.scrollTop = pendingTreeScroll;
      pendingTreeScroll = null;
    }
  }

  function applyRovingTabindex(): void {
    for (const row of nav.visibleRows) row.element.setAttribute("tabindex", row.path === nav.focusPath ? "0" : "-1");
  }

  function rowView(path: string): RowView | undefined {
    return nav.visibleRows.find((row) => row.path === path);
  }

  function focusRow(path: string): void {
    const view = rowView(path);
    if (view === undefined) return;
    nav.focusPath = path;
    applyRovingTabindex();
    view.element.focus();
  }

  function moveFocus(delta: number): void {
    const index = nav.visibleRows.findIndex((row) => row.path === nav.focusPath);
    const next = nav.visibleRows[Math.min(Math.max(0, index + delta), nav.visibleRows.length - 1)];
    if (next !== undefined) focusRow(next.path);
  }

  function expandDir(path: string): void {
    const wasExpanded = nav.expanded.has(path);
    nav.expanded = new Set(toggleExpanded([...nav.expanded], path));
    nav.restoredExpansion.delete(path);
    if (!nav.expanded.has(path)) return;
    if (!wasExpanded && !nav.listings.has(path)) requestList(path);
    renderTree();
    persist();
  }

  function collapseDir(path: string): void {
    if (!nav.expanded.has(path)) return;
    nav.expanded = new Set(toggleExpanded([...nav.expanded], path));
    nav.restoredExpansion.delete(path);
    renderTree();
    persist();
  }

  function activate(entry: FilesEntryView, path: string): void {
    if (entry.kind === "dir") {
      if (nav.expanded.has(path)) collapseDir(path);
      else expandDir(path);
      return;
    }
    selectFile(path);
  }

  function selectFile(path: string, line?: number): void {
    const current = nav.contentState.kind === "content" && nav.contentState.path === path && line === undefined;
    nav.selectedPath = path;
    nav.openPath = path;
    nav.requestedLine = line === undefined ? null : line;
    if (!current || line !== undefined) {
      nav.contentState = { kind: "loading", path };
      requestRead(path, line);
    } else if (nav.contentState.kind === "content" && nav.contentState.line !== null) {
      nav.contentState = { ...nav.contentState, line: null };
    }
    renderTree();
    renderContent();
    persist();
  }

  /** A location open (local or host frame): expand ancestors, request the
   * listings and the read, show the region and scroll the line into view. */
  function openPath(path: string, line?: number): void {
    if (!isProjectRelativePath(path)) return;
    for (const dir of ancestorsOf(path)) {
      nav.expanded.add(dir);
      if (!nav.listings.has(dir)) requestList(dir);
    }
    if (!nav.listings.has("") && !nav.loading.has("")) requestList("");
    nav.selectedPath = path;
    nav.openPath = path;
    nav.requestedLine = line === undefined ? null : line;
    nav.contentState = { kind: "loading", path };
    requestRead(path, line);
    setOpen(true);
    renderTree();
    renderContent();
    persist();
  }

  function onRowKey(event: KeyboardEvent, entry: FilesEntryView, path: string): void {
    const key = event.key;
    switch (key) {
      case "ArrowDown": moveFocus(1); break;
      case "ArrowUp": moveFocus(-1); break;
      case "Home": if (nav.visibleRows[0] !== undefined) focusRow(nav.visibleRows[0].path); break;
      case "End": if (nav.visibleRows.length > 0) focusRow(nav.visibleRows[nav.visibleRows.length - 1]!.path); break;
      case "ArrowRight": {
        if (entry.kind !== "dir") return;
        if (!nav.expanded.has(path)) expandDir(path);
        else {
          const child = nav.visibleRows.find((row) => row.level === rowView(path)!.level + 1 && row.path.startsWith(`${path}/`));
          if (child !== undefined) focusRow(child.path);
        }
        break;
      }
      case "ArrowLeft": {
        if (entry.kind === "dir" && nav.expanded.has(path)) collapseDir(path);
        else {
          const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;
          if (parent !== null && rowView(parent) !== undefined) focusRow(parent);
        }
        break;
      }
      case "Enter":
        activate(entry, path);
        break;
      case " ":
        if (entry.kind === "dir") activate(entry, path);
        else {
          nav.selectedPath = path;
          renderTree();
          persist();
        }
        break;
      default:
        return; // includes Escape: this region owns no Escape entry
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** `reread`: the same place of the same file again, so the reader stays where they are. */
  function renderContent(reread = false): void {
    if (projectId === null) {
      renderContentPath("");
      contentLine.textContent = "";
      showState(content, "no-project", {
        heading: SHARED_TERMS.emptyStates.noProjectSelected,
        body: SHARED_TERMS.emptyStates.filesChooseProjectBody,
        action: "projects",
      });
      return;
    }
    const state = nav.contentState;
    switch (state.kind) {
      case "none":
        renderContentPath("");
        contentLine.textContent = "";
        showEmptyState(content, "none", {
          icon: "file",
          title: SHARED_TERMS.emptyStates.noFileOpen,
          body: SHARED_TERMS.emptyStates.noFileOpenBody,
        });
        return;
      case "loading":
        renderContentPath(state.path);
        contentLine.textContent = "";
        showState(content, "loading", { body: `Loading ${basename(state.path)}…` });
        return;
      case "refused":
        renderContentPath(state.path !== null && isProjectRelativePath(state.path) ? state.path : "");
        contentLine.textContent = "";
        showState(content, state.outcome, state.copy);
        return;
      case "content":
        renderContentPath(state.path);
        content.dataset.outcome = "ok";
        content.replaceChildren();
        renderBody(state, reread);
        return;
    }
  }

  function renderBody(state: Extract<ContentState, { kind: "content" }>, reread: boolean): void {
    const slice = state.line === null
      ? { before: state.text, mark: null, after: "", lineCount: state.text.split("\n").length }
      : lineSlice(state.text, state.line);
    const gutter = make("div", undefined, "files-gutter");
    gutter.dataset.role = "files-gutter";
    gutter.setAttribute("aria-hidden", "true");
    gutter.style.userSelect = "none";
    gutter.textContent = Array.from({ length: slice.lineCount }, (_, index) => String(index + 1)).join("\n");
    const body = make("div", undefined, "files-body");
    body.dataset.role = "files-body";
    let mark: HTMLElement | null = null;
    if (slice.mark === null) {
      body.textContent = state.text;
      contentLine.textContent = "";
    } else {
      if (slice.before !== "") body.append(doc.createTextNode(slice.before));
      mark = make("span", undefined, "files-line");
      mark.dataset.requested = "true";
      mark.textContent = slice.mark;
      body.append(mark);
      if (slice.after !== "") body.append(doc.createTextNode(slice.after));
      contentLine.textContent = `Line ${state.line}`;
    }
    content.append(gutter, body);
    // 53 gap 2: the marker must be attached before the scroll; a detached
    // marker performs no scroll in a real browser.
    if (mark !== null && !reread) mark.scrollIntoView({ block: "center" });
    if (slice.mark === null && pendingContentScroll !== null) {
      contentScroll.scrollTop = pendingContentScroll.top;
      contentScroll.scrollLeft = pendingContentScroll.left;
    }
    pendingContentScroll = null;
  }

  function applyToggleUi(): void {
    hiddenToggle.setAttribute("aria-pressed", showHidden ? "true" : "false");
    wrapToggle.setAttribute("aria-pressed", wrap ? "true" : "false");
    contentScroll.dataset.wrap = wrap ? "true" : "false";
  }

  function setHidden(next: boolean): void {
    if (showHidden === next) return;
    showHidden = next;
    applyToggleUi();
    renderTree();
    announce(showHidden ? "Hidden files shown." : "Hidden files hidden.");
    handlers.onToggleHidden(showHidden);
    persist();
  }

  hiddenToggle.addEventListener("click", () => setHidden(!showHidden));
  wrapToggle.addEventListener("click", () => {
    wrap = !wrap;
    applyToggleUi();
    announce(wrap ? "Long lines wrap." : "Long lines scroll horizontally.");
    handlers.onToggleWrap(wrap);
    persist();
  });
  refresh.addEventListener("click", () => handlers.onRefresh());
  close.addEventListener("click", () => {
    handlers.onClose();
    persist();
  });
  contentScroll.addEventListener("scrollend", () => persist());
  tree.addEventListener("scrollend", () => persist());

  // Tree/preview horizontal splitter: arrows resize, reset keys restore the
  // default, dragging tracks the pointer; the height is a tab-local hint.
  treeBinding = bindSplitter({
    separator: treeSplit,
    axis: "y",
    dragSign: 1,
    keys: ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "],
    min: FILES_TREE_MIN,
    stopPropagation: true,
    get: () => clampTreeHeight(treeHeightPref, regionHeight()),
    max: () => treeHeightMax(regionHeight()),
    step: (current, key, shift) => stepTreeHeight(current, key, shift, regionHeight()),
    clamp: value => clampTreeHeight(value, regionHeight()),
    set: value => {
      treeHeightPref = clampTreeHeight(value, regionHeight());
      applyTreeHeight();
    },
    persist: persistTreeHeight,
  });
  const onViewportResize = (): void => {
    if (!root.hidden) applyTreeHeight();
  };
  try {
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", onViewportResize);
    }
  } catch {
    /* no viewport in this environment */
  }

  function update(frame: FilesFrame): void {
    if (disposed) return;
    switch (frame.t) {
      case "files/listing": {
        nav.loading.delete(frame.path);
        nav.listings.set(frame.path, frame.entries);
        nav.treeRefusals.delete(frame.path);
        renderTree();
        return;
      }
      case "files/content": {
        nav.loading.delete(frame.path);
        if (nav.requestedPath !== null && frame.path !== nav.requestedPath) return;
        nav.openPath = frame.path;
        nav.selectedPath = frame.path;
        const line = nav.requestedLine;
        const shown = nav.contentState;
        const reread = line !== null && shown.kind === "content" && shown.path === frame.path && shown.line === line;
        nav.contentState = { kind: "content", path: frame.path, text: frame.text, line };
        renderTree();
        renderContent(reread);
        if (line !== null && !reread) {
          const slice = lineSlice(frame.text, line);
          announce(slice.mark === null
            ? `Opened ${basename(frame.path)}. The stored line is past the end of the file.`
            : `Opened ${basename(frame.path)} at line ${line}.`);
        }
        persist();
        return;
      }
      case "files/refused": {
        nav.loading.delete(frame.path ?? "");
        if (frame.request === "read" && frame.path !== undefined
          && nav.requestedPath !== null && frame.path !== nav.requestedPath) return;
        const copy = refusalCopy(frame.reason, frame.request, frame.path);
        if (frame.request === "list") {
          const path = frame.path ?? "";
          nav.listings.delete(path);
          nav.treeRefusals.set(path, frame.reason);
          // A seeded restore that now refuses is rewritten out of the
          // hint; a directory the user expanded keeps its row.
          if (nav.restoredExpansion.delete(path)) {
            nav.expanded.delete(path);
            persist();
          }
          renderTree();
        } else {
          nav.contentState = { kind: "refused", copy, path: frame.path ?? null, outcome: frame.reason };
          // A host-side stored-location refusal carries no path, so
          // the previous selection must clear or the tree keeps claiming it.
          if (frame.path === undefined || frame.path === nav.selectedPath || frame.path === nav.openPath) {
            nav.selectedPath = null;
            nav.openPath = null;
            nav.requestedLine = null;
            persist();
            renderTree();
          }
          renderContent();
        }
        announce(copy.body);
        return;
      }
      case "files/open": {
        openPath(frame.path, frame.line);
        return;
      }
    }
  }

  function setOpen(next: boolean): void {
    opened = next;
    root.hidden = !next;
    if (next) applyTreeHeight();
    // Opening never issues its own request — the composition root
    // calls refresh() (one list per open folder, one read) right after.
    if (!next) persist();
  }

  // ---- restore: toggles before first paint, paths as requests only ----
  function resetNavigation(): void {
    nav = initialNavigation();
  }

  function applyHint(hint: FilesHint): void {
    wrap = hint.wrap;
    showHidden = hint.hidden;
    nav.expanded = new Set(hint.expandedDirs);
    nav.restoredExpansion = new Set(hint.expandedDirs);
    // Seed the selection while closed; the first open re-reads it.
    nav.selectedPath = hint.selectedPath;
    tree.scrollTop = 0;
    contentScroll.scrollTop = 0;
    contentScroll.scrollLeft = 0;
    pendingTreeScroll = hint.scroll.treeTop;
    pendingContentScroll = { top: hint.scroll.contentTop, left: hint.scroll.contentLeft };
    filesWidth = clampFilesWidth(hint.filesWidth, options.viewportWidth ?? 1440, options.railWidth ?? 300);
    applyToggleUi();
  }

  function requestRestored(hint: FilesHint): void {
    if (projectId === null) return;
    requestList("");
    for (const dir of hint.expandedDirs) {
      if (!nav.listings.has(dir)) requestList(dir);
    }
    if (hint.selectedPath !== null) {
      for (const dir of ancestorsOf(hint.selectedPath)) {
        nav.expanded.add(dir);
        nav.restoredExpansion.add(dir);
        if (!nav.listings.has(dir)) requestList(dir);
      }
      nav.selectedPath = hint.selectedPath;
      requestRead(hint.selectedPath);
    }
  }

  const initialHint = readFilesHint(storage, projectId);
  applyHint(initialHint);
  applyTreeHeight();
  renderTree();
  renderContent();
  requestRestored(initialHint);

  return {
    update,
    setOpen,
    setProject(next: string | null, nextLabel?: string | null): void {
      projectLabel = nextLabel === undefined ? null : nextLabel;
      applyRootLabel();
      if (next === projectId) return;
      projectId = next;
      // A switch discards the old project's navigation and starts from the new
      // project's own hint (a foreign projectId decodes to defaults).
      const hint = readFilesHint(storage, projectId);
      resetNavigation();
      changedFiles = new Set();
      changedDirs = new Set();
      gitFiles = new Map();
      gitDirs = new Set();
      applyHint(hint);
      renderTree();
      renderContent();
      if (opened) requestRestored(hint);
      persist();
    },
    refresh(): void {
      if (projectId === null) return;
      // Refreshes invalidate every cached child listing and re-list
      // each open folder (root plus expanded dirs and the open file's parent).
      nav.listings = new Map();
      nav.treeRefusals = new Map();
      nav.loading = new Set();
      nav.awaitingReconnect = new Set();
      const readTarget = nav.openPath ?? nav.selectedPath;
      const readLine = readTarget === null ? undefined : lineToKeep(readTarget);
      const targets = new Set<string>([""]);
      for (const dir of nav.expanded) targets.add(dir);
      if (readTarget !== null) {
        const container = readTarget.includes("/") ? readTarget.slice(0, readTarget.lastIndexOf("/")) : "";
        if (container !== "") targets.add(container);
      }
      for (const target of targets) requestList(target);
      if (readTarget !== null) requestRead(readTarget, readLine);
    },
    width(): number {
      return filesWidth;
    },
    dispose(): void {
      disposed = true;
      try {
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("resize", onViewportResize);
        }
      } catch {
        /* no viewport in this environment */
      }
      nav.listings = new Map();
      nav.loading = new Set();
      nav.awaitingReconnect = new Set();
      nav.expanded = new Set();
      nav.visibleRows = [];
      root.replaceChildren();
      root.hidden = true;
      announcer.textContent = "";
    },
    focus(): void {
      const target = rowView(nav.openPath ?? nav.selectedPath ?? "") ?? nav.visibleRows[0];
      if (target !== undefined) focusRow(target.path);
      else refresh.focus();
    },
    setWidth(pref: number, viewportWidth: number, railWidth: number, persistNow = true): number {
      filesWidth = clampFilesWidth(pref, viewportWidth, railWidth);
      if (persistNow) persist();
      return filesWidth;
    },
    openFile(path: string, line?: number): void {
      if (disposed) return;
      openPath(path, line);
    },
    setGitChanges(changes: readonly GitChange[]): void {
      if (disposed) return;
      const next = new Map(changes.filter(change => isProjectRelativePath(change.path)).map(change => [change.path, change.kind]));
      if (next.size === gitFiles.size && [...next].every(([path, kind]) => gitFiles.get(path) === kind)) return;
      gitFiles = next;
      gitDirs = new Set([...next.keys()].flatMap(ancestorsOf));
      renderTree();
    },
    setChangedFiles(paths: readonly string[]): void {
      if (disposed) return;
      const nextFiles = new Set<string>();
      const nextDirs = new Set<string>();
      for (const path of paths) {
        if (!isProjectRelativePath(path)) continue;
        nextFiles.add(path);
        for (const dir of ancestorsOf(path)) nextDirs.add(dir);
      }
      if (nextFiles.size === changedFiles.size && nextDirs.size === changedDirs.size
        && [...nextFiles].every((path) => changedFiles.has(path))
        && [...nextDirs].every((dir) => changedDirs.has(dir))) return;
      changedFiles = nextFiles;
      changedDirs = nextDirs;
      renderTree();
    },
    connectionLost(): void {
      for (const path of nav.loading) nav.awaitingReconnect.add(path);
      nav.loading = new Set();
    },
    connectionRestored(): void {
      const retry = [...nav.awaitingReconnect, ...nav.loading];
      nav.awaitingReconnect = new Set();
      nav.loading = new Set();
      for (const path of retry) {
        if (nav.listings.has(path) || nav.treeRefusals.has(path)) continue;
        if (path !== "" && !nav.expanded.has(path)) continue;
        requestList(path);
      }
      // A file still loading was asked for before or during the outage: its
      // request, or the answer, is gone.
      if (nav.contentState.kind === "loading" && nav.contentState.path === nav.requestedPath) {
        requestRead(nav.contentState.path, nav.requestedLine ?? undefined);
      }
    },
  };
}

