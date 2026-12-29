// Shared mount + frame builders for the Files view suites: one place knows the
// FilesViewHandlers shape, the default mount options and the ambient document.
import {
  createFilesView,
  type FilesFrame,
  type FilesView,
  type FilesViewHandlers,
} from "../../src/webapp/filesView.js";
import { installDocument, minimalContext, type Element as FakeElement } from "./fakeDom.js";

export type MemoryWebStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** The backing map, for tests that inspect stored keys directly. */
  readonly values: Map<string, string>;
};

/** In-memory Web Storage backed by `initial` (a Map the caller may keep). */
export function memoryWebStorage(initial: Map<string, string> = new Map()): MemoryWebStorage {
  return {
    values: initial,
    getItem: (key) => initial.get(key) ?? null,
    setItem: (key, value) => { initial.set(key, value); },
  };
}

const documentRestores: Array<() => void> = [];

/** Undoes every document installed by `mountFilesView` (suite `afterEach`). */
export function restoreFilesDocuments(): void {
  for (const restore of documentRestores.reverse()) restore();
  documentRestores.length = 0;
}

export type FilesViewCalls = {
  lists: string[];
  reads: Array<[string, number | undefined]>;
  hidden: boolean[];
  wrap: boolean[];
  refresh: number;
  close: number;
  projects: number;
};

export type FilesViewHarness = {
  ctx: ReturnType<typeof minimalContext>;
  doc: ReturnType<typeof minimalContext>["document"];
  root: FakeElement;
  view: FilesView;
  storage: Map<string, string>;
  calls: FilesViewCalls;
};

export type MountFilesViewOptions = {
  projectId?: string | null;
  storage?: Map<string, string>;
  viewportWidth?: number;
  railWidth?: number;
};

/** Mount the Files view on a fake-DOM section, with a fresh ambient document. */
export function mountFilesView(options: MountFilesViewOptions = {}): FilesViewHarness {
  const ctx = minimalContext();
  const doc = ctx.document;
  documentRestores.push(installDocument(doc));
  const root = doc.createElement("section");
  ctx.root.append(root);
  const calls: FilesViewCalls = { lists: [], reads: [], hidden: [], wrap: [], refresh: 0, close: 0, projects: 0 };
  const storage = options.storage ?? new Map<string, string>();
  const store = memoryWebStorage(storage);
  const handlers: FilesViewHandlers = {
    onList: (path) => calls.lists.push(path),
    onRead: (path, line) => calls.reads.push([path, line]),
    onToggleHidden: (showHidden) => calls.hidden.push(showHidden),
    onToggleWrap: (wrap) => calls.wrap.push(wrap),
    onRefresh: () => { calls.refresh += 1; },
    onClose: () => { calls.close += 1; },
    onOpenProjects: () => { calls.projects += 1; },
  };
  const view = createFilesView({
    root: root as unknown as HTMLElement,
    on: handlers,
    projectId: options.projectId === undefined ? "project-1" : options.projectId,
    storage: store,
    viewportWidth: options.viewportWidth ?? 1440,
    railWidth: options.railWidth ?? 300,
  });
  return { ctx, doc, root, view, storage, calls };
}

export const byId = (root: FakeElement, id: string): FakeElement | undefined =>
  root.find((node) => node.id === id);

export const rowsOf = (root: FakeElement): FakeElement[] =>
  (byId(root, "files-tree")?.querySelectorAll('[role="treeitem"]') ?? []);

export const rowNamed = (root: FakeElement, name: string): FakeElement | undefined =>
  rowsOf(root).find((row) => row.querySelector(".files-row-name")?.textContent === name);

export const rowAt = (root: FakeElement, path: string): FakeElement | undefined =>
  rowsOf(root).find((row) => row.dataset.path === path);

export type FilesListingEntry = {
  name: string;
  kind: "dir" | "file";
  symlink?: boolean;
  linkTarget?: "inside" | "outside" | "missing";
};

export function filesListing(entries: FilesListingEntry[], path = "", projectId = "project-1"): FilesFrame {
  return {
    t: "files/listing",
    projectId,
    path,
    entries: entries.map((entry) => ({ symlink: false, ...entry })),
  };
}

/** A file-content frame; `path` defaults to `a.txt`. */
export function filesContent(text: string, path = "a.txt", projectId = "project-1"): FilesFrame {
  return { t: "files/content", projectId, path, text, lineCount: text.split("\n").length };
}
