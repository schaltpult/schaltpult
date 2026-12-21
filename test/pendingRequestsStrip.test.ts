// 48-11 (TAB-02, UI-SPEC §7.1/§7.5): the shell-built pending-request strip and
// its patch-in-place controller, proven through the shared fake DOM. Rows are
// keyed by chatId, re-rendered in card order, focused-removal-aware and never
// write anything but the one stale status sentence.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { PendingStripRow } from "../src/agentOverview/pendingStrip.js";
import {
  createPendingRequestsStrip,
  PENDING_STALE_COPY,
  type PendingRequestsStrip,
} from "../src/webapp/pendingRequestsStrip.js";
import { Element, loadWebviewModule, minimalContext, textOf, type Element as FakeElement } from "./support/fakeDom.js";

const row = (chatId: string, extra: Partial<PendingStripRow> = {}): PendingStripRow => ({
  chatId,
  title: `Conversation ${chatId}`,
  agentDisplayName: "demo-agent",
  kind: "permission",
  requestCount: 1,
  summary: "Permission request",
  ...extra,
});

type Harness = {
  region: FakeElement;
  list: FakeElement;
  overflow: FakeElement;
  status: FakeElement;
  fallback: FakeElement;
  strip: PendingRequestsStrip;
  opened: string[];
  documentBackup: unknown;
};

function harness(): Harness {
  const env = minimalContext();
  const doc = env.context.document as { createElement(tag: string): FakeElement };
  const region = doc.createElement("section");
  const list = doc.createElement("ul");
  const overflow = doc.createElement("p");
  const status = doc.createElement("p");
  const fallback = doc.createElement("button");
  fallback.id = "new-conversation";
  region.append(list, overflow);
  env.root.append(region, status, fallback);

  const holder = globalThis as { document?: unknown };
  const documentBackup = holder.document;
  holder.document = env.context.document;

  const opened: string[] = [];
  const strip = createPendingRequestsStrip({
    region: region as unknown as HTMLElement,
    list: list as unknown as HTMLElement,
    overflow: overflow as unknown as HTMLElement,
    status: status as unknown as HTMLElement,
    onOpen: (chatId) => opened.push(chatId),
    focusFallback: () => fallback as unknown as HTMLElement,
  });
  return { region, list, overflow, status, fallback, strip, opened, documentBackup };
}

function withHarness(run: (h: Harness) => void): void {
  const h = harness();
  try {
    run(h);
  } finally {
    h.strip.dispose();
    (globalThis as { document?: unknown }).document = h.documentBackup;
  }
}

const rows = (h: Harness): FakeElement[] => h.list.children;
const active = (): FakeElement | null =>
  ((globalThis as { document?: { activeElement?: FakeElement | null } }).document?.activeElement) ?? null;

describe("pending-request strip controller (48-11)", () => {
  it("renders one row per input row with inert title, agent · summary and an Open button", () => withHarness((h) => {
    h.strip.render([row("a", { title: "Plan review", agentDisplayName: "Smoke Agent" })], false, true);

    assert.equal(h.region.hidden, false);
    assert.equal(h.region.dataset.count, "1");
    assert.equal(h.region.dataset.overflow, "false");
    assert.equal(h.overflow.hidden, true);
    assert.equal(rows(h).length, 1);

    const item = rows(h)[0]!;
    assert.equal(item.tag, "li");
    assert.equal(item.className, "pending-request-row");
    assert.equal(item.dataset.chatId, "a");
    assert.equal(item.dataset.requestKind, "permission");
    assert.equal(item.dataset.requestCount, "1");

    const title = item.querySelector(".pending-request-title")!;
    assert.equal(title.textContent, "Plan review");
    assert.equal(title.title, "Plan review");
    const meta = item.querySelector(".pending-request-meta")!;
    assert.equal(textOf(meta), "Smoke Agent · Permission request");
    assert.equal(meta.title, "Smoke Agent · Permission request");

    const open = item.querySelector(".pending-request-open")!;
    assert.equal(open.tag, "button");
    assert.equal((open as unknown as { type?: string }).type, "button");
    assert.equal(open.textContent, "Open");
    assert.equal(open.dataset.chatId, "a");
    assert.equal(open.getAttribute("aria-label"), "Open Plan review, Smoke Agent");

    open.click();
    assert.deepEqual(h.opened, ["a"]);
  }));

  it("reports overflow beyond two rows and collapses to hidden with no rows", () => withHarness((h) => {
    h.strip.render([row("a"), row("b"), row("c")], true, true);
    assert.equal(rows(h).length, 3);
    assert.equal(h.region.dataset.count, "3");
    assert.equal(h.region.dataset.overflow, "true");
    assert.equal(h.overflow.hidden, false);

    h.strip.render([], false, true);
    assert.equal(h.region.hidden, true);
    assert.equal(h.region.dataset.count, "0");
    assert.equal(h.region.dataset.overflow, "false");
    assert.equal(h.overflow.hidden, true);
    assert.equal(rows(h).length, 0, "zero rows means no copy and no reserved space");
  }));

  it("hides the strip while the contract forbids it even when rows exist", () => withHarness((h) => {
    h.strip.render([row("a")], false, false);
    assert.equal(h.region.hidden, true, "consent / unauthorized / unbound project");
    assert.equal(h.region.dataset.count, "1");
  }));

  it("patches a changed row in place and keeps card order", () => withHarness((h) => {
    h.strip.render([row("a"), row("b")], false, true);
    const first = rows(h)[0]!;
    const firstOpen = first.querySelector(".pending-request-open")!;

    h.strip.render([row("b"), row("a", { kind: "mixed", requestCount: 2, summary: "2 requests" })], false, true);

    assert.equal(rows(h).length, 2);
    assert.equal(rows(h)[1], first, "the same row node is moved, never replaced");
    assert.equal(rows(h)[1]!.querySelector(".pending-request-open"), firstOpen);
    assert.equal(first.dataset.requestKind, "mixed");
    assert.equal(first.dataset.requestCount, "2");
    assert.equal(textOf(first.querySelector(".pending-request-meta")!), "demo-agent · 2 requests");
    assert.equal(rows(h)[0]!.dataset.chatId, "b");
  }));

  it("moves focus to the next, then the previous Open when the focused row is removed", () => withHarness((h) => {
    h.strip.render([row("a"), row("b"), row("c")], true, true);
    const [a, b, c] = rows(h).map((item) => item.querySelector(".pending-request-open")!);

    b!.focus();
    h.strip.render([row("a"), row("c")], false, true);
    assert.equal(active(), c, "next surviving row");
    assert.equal(h.status.textContent, "", "a removal is never announced");

    c!.focus();
    h.strip.render([row("a")], false, true);
    assert.equal(active(), a, "previous surviving row when there is no next");

    a!.focus();
    h.strip.render([], false, true);
    assert.equal(active()!.id, "new-conversation", "the caller's fallback when the list empties");
    assert.equal(h.status.textContent, "");
  }));

  it("writes the stale sentence to the status line only", () => withHarness((h) => {
    h.strip.render([row("a")], false, true);
    h.strip.staleOpen();
    assert.equal(h.status.textContent, PENDING_STALE_COPY);
    assert.equal(PENDING_STALE_COPY, "That conversation is no longer open.");
    assert.equal(rows(h).length, 1, "a stale click removes nothing");
    assert.equal(h.region.hidden, false);
    h.strip.render([row("a")], false, true);
    assert.equal(h.status.textContent, PENDING_STALE_COPY, "snapshots never rewrite the announcement");
  }));

  it("renders host-supplied titles as text, never markup", () => withHarness((h) => {
    h.strip.render([row("a", { title: "<b>not markup</b>" })], false, true);
    const title = rows(h)[0]!.querySelector(".pending-request-title")!;
    assert.equal(title.textContent, "<b>not markup</b>");
    assert.equal(title.children.length, 0);
    assert.equal(rows(h)[0]!.querySelector(".pending-request-open")!.getAttribute("aria-label"), "Open <b>not markup</b>, demo-agent");
  }));
});

type ShellLike = {
  regions: {
    chatBody: FakeElement;
    pendingRequests: FakeElement;
    pendingRequestList: FakeElement;
    pendingRequestsOverflow: FakeElement;
    pendingRequestsStatus: FakeElement;
    chatMount: FakeElement;
  };
  dispose(): void;
};

function shell(): { root: FakeElement; shell: ShellLike } {
  const ctx = minimalContext();
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: FakeElement; on: Record<string, never> }): ShellLike;
  };
  return { root: ctx.root, shell: createShell({ root: ctx.root, on: {} }) };
}

describe("pending-request strip shell DOM (48-11)", () => {
  it("builds the labelled strip and its one status line as the second chat-body child", () => {
    const { root, shell: controller } = shell();
    try {
      const region = controller.regions.pendingRequests;
      assert.equal(region.id, "pending-requests");
      assert.equal(region.getAttribute("aria-labelledby"), "pending-requests-heading");
      assert.equal(region.hidden, true, "built hidden until a snapshot says otherwise");
      assert.equal(region.dataset.count, "0");

      const heading = root.find((node) => node.id === "pending-requests-heading")!;
      assert.equal(heading.tag, "h3");
      assert.equal(heading.textContent, "Pending requests");

      const list = controller.regions.pendingRequestList;
      assert.equal(list.id, "pending-request-list");
      assert.equal(list.tag, "ul");
      assert.equal(list.getAttribute("role"), "list");

      const overflow = controller.regions.pendingRequestsOverflow;
      assert.equal(overflow.id, "pending-requests-overflow");
      assert.equal(overflow.hidden, true);
      assert.equal(overflow.className, "sr-only");
      assert.equal(overflow.textContent, "More requests are listed below. Scroll the request list.");

      const status = controller.regions.pendingRequestsStatus;
      assert.equal(status.id, "pending-requests-status");
      assert.equal(status.className, "sr-only");
      assert.equal(status.getAttribute("role"), "status");
      assert.equal(status.getAttribute("aria-live"), "polite");

      assert.deepEqual(
        controller.regions.chatBody.children.map((child) => child.id || child.dataset.role || child.tag),
        // 49-14 (UI-SPEC §6.2): the delivery notice follows the strip's status
        // and precedes the stop surfaces the composition root inserts.
        // 49-15: the rejected slot and the resumed-ended sentence follow; the
        // composition root moves the latter after its own stop-ended surface.
        [
          "pending-requests", "pending-requests-status",
          "delivery-notice", "rejected-work", "resume-ended",
          // 51-07 (UI-SPEC §7.1): the shared failed-work section and its status
          // line are the last surfaces before the chat mount.
          "failed-work", "failed-work-status",
          "chat-mount", "chat-empty", "launcher",
          // The username/password form's region sits beside the other
          // chat-body surfaces; it is hidden until the shell shows it.
          "login",
        ],
      );
    } finally {
      controller.dispose();
    }
  });
});
