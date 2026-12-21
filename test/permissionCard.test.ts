// 05-03 Task 1: the timeline permission card (PERM-01) — renderer-level tests
// against the compiled webview bundle via the shared fakeDom harness. Card
// state is a pure function of the pushed {t:"interactions"} object.

import assert from "node:assert";
import { renderer, textOf, type Element } from "./support/fakeDom.js";

type Option = { optionId: string; name: string; kind: string };
type PendingCard = {
  kind: "permission";
  interactionId: string;
  title: string;
  toolKind: string;
  rawInput: string;
  locations: { path: string; line?: number }[];
  options: Option[];
};
type SettledCard = {
  interactionId: string;
  title: string;
  toolKind?: string;
  rawInput?: string;
  locations?: { path: string; line?: number }[];
  options: Option[];
  chosenOptionId: string;
  autoPicked: boolean;
  autoApprovalSource?: "setting-global" | "setting-project" | "chat";
  outcome?: "answered" | "cancelled";
};

function pushInteractions(
  r: ReturnType<typeof renderer>,
  cards: { interactions?: PendingCard[]; settled?: SettledCard[]; autoApprove?: boolean },
): void {
  r.receive({ t: "interactions", chatId: "c", interactions: cards.interactions ?? [], settled: cards.settled ?? [], autoApprove: cards.autoApprove ?? false });
}

function permissionCardEl(root: Element): Element | undefined {
  return root.find((el) => el.dataset.role === "permission-cards");
}

function settledCardsEl(root: Element): Element | undefined {
  return root.find((el) => el.dataset.role === "timeline")?.find((el) => el.dataset.interactionId === "interaction-1");
}

const OPTS: Option[] = [
  { optionId: "deny", name: "Reject", kind: "reject_once" },
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
];

const CARD: PendingCard = {
  kind: "permission",
  interactionId: "interaction-1",
  title: "Run tool",
  toolKind: "execute",
  rawInput: '{"command":"rm -rf /tmp/x"}',
  locations: [{ path: "/ws/src/a.ts", line: 12 }, { path: "/ws/README.md" }],
  options: OPTS,
};

describe("permission card", () => {
  it("renders heading, tool title/kind, locations, and one verbatim button per option in agent order", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    const container = permissionCardEl(r.root);
    assert.ok(container, "card container exists");
    // 06.1 step 3: PENDING cards live in \[data-role='bottom'\]'s interactions area (D-12).
    assert.equal(container!.parent!.dataset.role, "interaction-slot");
    assert.equal(container!.parent!.parent!.dataset.role, "bottom");
    assert.equal(textOf(container).includes("Agent needs permission"), true, "heading");
    assert.equal(textOf(container).includes("Run tool"), true, "tool title");
    assert.equal(textOf(container).includes("execute"), true, "tool kind label");
    // locations: basename[:line]
    assert.equal(textOf(container).includes("Open file — a.ts:12"), true, "location with line");
    assert.equal(textOf(container).includes("Open file — README.md"), true, "location without line");
    const buttons = container.querySelectorAll(".opt");
    assert.deepEqual(
      buttons.map((b) => b.textContent),
      ["Reject", "Allow once", "Always allow"],
      "verbatim option names in agent array order",
    );
  });

  it("renders rawInput markup as text, capped at 240 chars with the details marker", () => {
    const r = renderer();
    pushInteractions(r, {
      interactions: [{ ...CARD, rawInput: '<img src=x onerror="alert(1)"><script>bad()</script>' }],
    });
    const container = permissionCardEl(r.root)!;
    const raw = container.querySelector(".raw")!;
    assert.equal(raw.textContent, '<img src=x onerror="alert(1)"><script>bad()</script>', "markup is inert text");
    assert.equal(container.querySelectorAll("img").length, 0, "no elements created from rawInput");
    assert.equal(raw.innerHTML, "", "rawInput never flows through innerHTML");

    const long = "x".repeat(300);
    pushInteractions(r, { interactions: [{ ...CARD, rawInput: long }] });
    const capped = permissionCardEl(r.root)!.querySelector(".raw")!;
    assert.equal(capped.textContent, `${"x".repeat(240)}… (Details for full input)`, "240-char cap + marker");
  });

  it("styles options by ACP kind: one primary allow_once, secondary allow_always/unknown, danger reject", () => {
    const r = renderer();
    const options = [
      { optionId: "once", name: "Allow once", kind: "allow_once" },
      { optionId: "always", name: "Always allow", kind: "allow_always" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ];
    pushInteractions(r, { interactions: [{ ...CARD, options }] });
    const buttons = permissionCardEl(r.root)!.querySelectorAll(".opt");
    assert.deepEqual(buttons.map((b) => b.className), ["opt opt-allow", "opt opt-secondary", "opt opt-reject"]);
    assert.equal(buttons.filter((b) => b.className.includes("opt-allow")).length, 1, "exactly one primary button");

    const dup = renderer();
    pushInteractions(dup, { interactions: [{ ...CARD, options: [
      { optionId: "a1", name: "Allow", kind: "allow_once" },
      { optionId: "a2", name: "Also allow", kind: "allow_once" },
      { optionId: "x", name: "Maybe", kind: "future_kind" },
      { optionId: "r", name: "Never", kind: "reject_always" },
    ] }] });
    assert.deepEqual(
      permissionCardEl(dup.root)!.querySelectorAll(".opt").map((b) => b.className),
      ["opt opt-allow", "opt opt-secondary", "opt opt-secondary", "opt opt-reject"],
      "only the first allow_once is primary; unknown kinds stay secondary",
    );
  });

  it("renders the auto-approve toggle below the buttons with the longer label", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    const card = permissionCardEl(r.root)!.querySelector(".permission-card")!;
    const opts = card.querySelector(".opts")!;
    const label = card.querySelector(".auto-approve")!;
    assert.ok(label, "the checkbox label exists");
    assert.equal(textOf(label), "Auto-approve further requests in this chat");
    assert.ok(card.children.indexOf(opts) < card.children.indexOf(label), "the toggle sits below the option buttons");
  });

  it("click posts chat/permission-answer exactly once and disables every option button", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    const buttons = permissionCardEl(r.root)!.querySelectorAll(".opt");
    buttons[1]!.click();
    const answers = r.sent.filter((m) => m.command === "chat/permission-answer");
    assert.equal(answers.length, 1, "one intent");
    assert.deepEqual(
      { chatId: answers[0]!.chatId, interactionId: answers[0]!.interactionId, optionId: answers[0]!.optionId },
      { chatId: "c", interactionId: "interaction-1", optionId: "allow" },
    );
    assert.ok(buttons.every((b) => b.disabled), "all buttons disabled on first click");
    buttons[0]!.click(); // double-click before settle
    assert.equal(r.sent.filter((m) => m.command === "chat/permission-answer").length, 1, "exactly-once");
  });

  it("host push of the settled state freezes the card with an Answered footer (stateless re-render)", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    pushInteractions(r, {
      settled: [{ interactionId: "interaction-1", title: "Run tool", options: OPTS, chosenOptionId: "allow", autoPicked: false, outcome: "answered" }],
    });
    const container = settledCardsEl(r.root)!;
    assert.ok(r.root.find((el) => el.dataset.role === "timeline")!.contains(container), "settled audit cards stay in [data-role='timeline'] (A1)");
    const buttons = container.querySelectorAll(".opt");
    assert.equal(buttons.length, 3, "audit card keeps all options visible");
    assert.ok(buttons.every((b) => b.disabled), "siblings disabled");
    assert.equal(buttons[1]!.getAttribute("aria-label"), "Allow once — chosen", "chosen marker in aria-label");
    assert.ok(textOf(container).includes("Answered"), "frozen footer");
    // survives a fresh push of the same host state unchanged
    pushInteractions(r, {
      settled: [{ interactionId: "interaction-1", title: "Run tool", options: OPTS, chosenOptionId: "allow", autoPicked: false, outcome: "answered" }],
    });
    assert.ok(textOf(settledCardsEl(r.root)!).includes("Answered"), "frozen state survives re-render");
  });

  it("auto-approved cards arrive pre-frozen: chosen option marked, siblings disabled, badge (D-07)", () => {
    const r = renderer();
    pushInteractions(r, {
      settled: [{ interactionId: "interaction-1", title: "Run tool", options: OPTS, chosenOptionId: "allow", autoPicked: true, outcome: "answered" }],
    });
    const container = settledCardsEl(r.root)!;
    assert.ok(textOf(container).includes("Auto-approved"), "badge text");
    assert.equal(container.querySelector(".badge-auto")?.textContent, "Auto-approved");
    assert.ok(textOf(container).includes("Answered — auto-approved"), "footer distinguishes auto");
    const buttons = container.querySelectorAll(".opt");
    assert.ok(buttons.every((b) => b.disabled));
    assert.equal(buttons[1]!.getAttribute("aria-label"), "Allow once — chosen");
  });

  it("settled cards name the projected auto-approval source and never guess (36-03, UXR-02b)", () => {
    const sourceCard = (over: Partial<SettledCard>): SettledCard => ({
      interactionId: "interaction-1",
      title: "Run tool",
      options: OPTS,
      chosenOptionId: "allow",
      autoPicked: true,
      outcome: "answered",
      ...over,
    });

    const settingRun = renderer();
    pushInteractions(settingRun, { settled: [sourceCard({ autoApprovalSource: "setting-global" })] });
    const settingContainer = settledCardsEl(settingRun.root)!;
    assert.equal(
      settingContainer.querySelector(".auto-approval-source")?.textContent,
      "Auto-approval enabled by Settings (global)",
    );
    assert.equal(textOf(settingContainer).includes("Auto-approved"), true, "badge copy unchanged");
    assert.equal(textOf(settingContainer).includes("Answered — auto-approved"), true, "footer copy unchanged");

    const chatRun = renderer();
    pushInteractions(chatRun, { settled: [sourceCard({ autoApprovalSource: "chat" })] });
    assert.equal(
      settledCardsEl(chatRun.root)!.querySelector(".auto-approval-source")?.textContent,
      "Auto-approval enabled for this conversation",
    );

    const projectRun = renderer();
    pushInteractions(projectRun, { settled: [sourceCard({ autoApprovalSource: "setting-project" })] });
    assert.equal(
      settledCardsEl(projectRun.root)!.querySelector(".auto-approval-source")?.textContent,
      "Auto-approval enabled by Settings (this project)",
    );

    // Unknown/legacy source values render no provenance line (PAR-047 fallback).
    const unknownRun = renderer();
    pushInteractions(unknownRun, { settled: [sourceCard({ autoApprovalSource: "setting" as never })] });
    assert.equal(settledCardsEl(unknownRun.root)!.querySelector(".auto-approval-source"), undefined);

    // Absence: no projected source, or a cancelled card, renders no node at all.
    const absentRun = renderer();
    pushInteractions(absentRun, { settled: [sourceCard({})] });
    assert.equal(settledCardsEl(absentRun.root)!.querySelector(".auto-approval-source"), undefined);
    const cancelledRun = renderer();
    pushInteractions(cancelledRun, {
      settled: [sourceCard({ autoPicked: false, outcome: "cancelled", chosenOptionId: "", autoApprovalSource: "setting-global" })],
    });
    assert.equal(settledCardsEl(cancelledRun.root)!.querySelector(".auto-approval-source"), undefined, "cancelled never claims provenance");

    // 36-WR-01: a source without the auto-pick is an explicit user answer —
    // it must never be labelled as an automatic approval.
    const projectedRun = renderer();
    pushInteractions(projectedRun, { settled: [sourceCard({ autoPicked: false, autoApprovalSource: "chat" })] });
    assert.equal(
      settledCardsEl(projectedRun.root)!.querySelector(".auto-approval-source"),
      undefined,
      "no provenance claim without the auto-pick",
    );
  });

  it("the card-adjacent auto-approve checkbox posts the toggle and reflects the next host push (D-06)", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    const box = permissionCardEl(r.root)!.querySelector('input[type="checkbox"]')!;
    assert.equal(box.checked, false, "initial from host state");
    box.checked = true; // test fakes the user gesture's DOM effect
    box.dispatch("change");
    const toggles = r.sent.filter((m) => m.command === "chat/auto-approve-toggle");
    assert.deepEqual(toggles, [{ command: "chat/auto-approve-toggle", chatId: "c", enabled: true }]);
    pushInteractions(r, { interactions: [CARD], autoApprove: true });
    assert.equal(permissionCardEl(r.root)!.querySelector('input[type="checkbox"]')!.checked, true, "host state wins on push");
  });

  it("a dismissed/cancelled request freezes with a Cancelled line", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    pushInteractions(r, {
      settled: [{ interactionId: "interaction-1", title: "Run tool", options: OPTS, chosenOptionId: "", autoPicked: false, outcome: "cancelled" }],
    });
    const container = settledCardsEl(r.root)!;
    assert.ok(textOf(container).includes("Cancelled"), "cancelled footer");
    assert.ok(container.querySelectorAll(".opt").every((b) => b.disabled), "buttons disabled");
  });

  it("edge: empty options array renders a 'no options provided' label with no answer buttons", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [{ ...CARD, options: [] }] });
    const container = permissionCardEl(r.root)!;
    assert.ok(textOf(container).includes("no options provided"), "empty-options label");
    assert.equal(container.querySelectorAll(".opt").length, 0);
  });

  it("location buttons post tool/open-location with the location index, never a webview path", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    const locs = permissionCardEl(r.root)!.querySelectorAll(".loc");
    assert.equal(locs.length, 2);
    locs[0]!.click();
    const sent = r.sent.filter((m) => m.command === "tool/open-location");
    assert.deepEqual(sent, [{ command: "tool/open-location", chatId: "c", interactionId: "interaction-1", index: 0 }]);
  });

  it("ignores interactions pushes for a different chat", () => {
    const r = renderer();
    r.receive({ t: "interactions", chatId: "other", interactions: [CARD], settled: [] });
    assert.equal(permissionCardEl(r.root), undefined, "no card for a foreign chat");
  });

  it("open-location failure keyed by interactionId renders an inline notice on the card (CR-01)", () => {
    const r = renderer();
    pushInteractions(r, { interactions: [CARD] });
    const card = permissionCardEl(r.root)!.querySelectorAll(".permission-card").find(
      (el) => el.dataset.interactionId === "interaction-1",
    )!;
    assert.equal(card.querySelectorAll(".open-failure").length, 0, "no notice without a push");
    r.receive({
      t: "open-location-result", chatId: "c", interactionId: "interaction-1", locationIndex: 0,
      path: "/ws/src/a.ts", ok: false, reason: "cannot open",
    });
    const lines = card.querySelectorAll(".open-failure");
    assert.equal(lines.length, 1, "exactly one inline failure line on the card");
    assert.equal(lines[0]!.getAttribute("aria-live"), "polite");
    assert.equal(lines[0]!.textContent, "Couldn't open /ws/src/a.ts: cannot open");
    // Foreign card / foreign chat never render.
    r.receive({
      t: "open-location-result", chatId: "c", interactionId: "other-interaction", locationIndex: 0,
      path: "/x", ok: false, reason: "no",
    });
    r.receive({
      t: "open-location-result", chatId: "other", interactionId: "interaction-1", locationIndex: 0,
      path: "/x", ok: false, reason: "no",
    });
    assert.equal(card.querySelectorAll(".open-failure").length, 1, "scoped to the matching card and chat");
    // ok: true clears the notice.
    r.receive({
      t: "open-location-result", chatId: "c", interactionId: "interaction-1", locationIndex: 0,
      path: "/ws/src/a.ts", ok: true,
    });
    assert.equal(card.querySelectorAll(".open-failure").length, 0, "cleared after a successful retry");
  });
});
