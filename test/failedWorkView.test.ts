// 51-07 (D-04/D-05, UI-SPEC §7/§8/§12/§13): the shell-owned `Failed to send`
// surface, proven through the shared fake DOM. Rows are chat-owned, patched in
// place by item id, and never leak an action, item or recovery id into the DOM.
// Every string asserted here is the exact UI-SPEC §13 copy, shared with the
// production copy module.

import assert from "node:assert/strict";
import { serializeTree, type Element as FakeElement } from "./support/fakeDom.js";
import {
  failedWorkRow as row,
  withFailedWorkHarness,
  type FailedWorkHarness as Harness,
} from "./support/failedWorkViewHarness.js";
import { BYTES_UNAVAILABLE_SENTENCE } from "../src/webapp/uploadCopy.js";
import {
  CONFLICT_APPEND,
  CONFLICT_BODY,
  CONFLICT_CANCEL,
  CONFLICT_HEADING_DRAFT,
  CONFLICT_REPLACE,
  DETAIL_HIDE,
  DETAIL_SHOW,
  DISCARDED_SENTENCE,
  DISCARD_CANCELLED,
  DISCARD_PROMPT,
  INSERTED_FAILED,
  INSERTED_UNCERTAIN,
  MEANING_FAILED,
  MEANING_UNCERTAIN,
  OUTCOME_FAILED,
  OUTCOME_UNCERTAIN,
  RECOVERED_DRAFT,
  RECOVERY_NOT_CONFIRMED,
  conflictCancelled,
  conflictNames,
  conflictOpened,
  couldntDiscard,
  couldntRecover,
} from "../src/presentation/failedWorkCopy.js";
import { COMMAND_COPY, withEllipsis } from "../src/presentation/commandCopy.js";

const RECOVER_LABEL = COMMAND_COPY["failedWork.recover"].label;
const DISCARD_LABEL = COMMAND_COPY["failedWork.discard"].label;

function withHarness(run: (h: Harness) => void): void {
  withFailedWorkHarness(run, { escape: true });
}

const items = (h: Harness): FakeElement[] => h.list.children;
const active = (): FakeElement | null =>
  ((globalThis as { document?: { activeElement?: FakeElement | null } }).document?.activeElement) ?? null;

describe("failed-work view: one row and the recover cycle (51-07)", () => {
  it("renders one row per host row with its outcome label and first-line preview", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { sequence: 1, text: "line one\nline two" })]);

    assert.equal(h.section.hidden, false);
    assert.equal(h.section.dataset.count, "1");
    assert.equal(items(h).length, 1);

    const item = items(h)[0]!;
    assert.equal(item.tag, "li");
    assert.equal(item.className, "failed-work-row");
    assert.equal(item.dataset.chatId, "c1");
    assert.equal(item.dataset.sequence, "1");
    assert.equal(item.dataset.outcome, "failed");

    const outcome = item.querySelector(".failed-work-outcome")!;
    assert.equal(outcome.textContent, OUTCOME_FAILED);
    assert.equal(outcome.dataset.outcome, "failed");
    assert.equal(item.querySelector(".failed-work-preview")!.textContent, "line one");

    assert.equal(item.querySelector(".failed-work-detail")!.textContent, DETAIL_SHOW);
    const recover = item.querySelector(".failed-work-recover")!;
    assert.equal(recover.textContent, RECOVER_LABEL);
    assert.equal(recover.getAttribute("aria-label"), "Recover failed message");
    const discard = item.querySelector(".failed-work-discard")!;
    assert.equal(discard.textContent, withEllipsis(DISCARD_LABEL));
    assert.equal(discard.getAttribute("aria-label"), "Discard failed message");
  }));

  it("emits one recovery intent, marks the row busy and ignores a second activation", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    const recover = item.querySelector(".failed-work-recover")!;

    recover.click();
    assert.equal(h.recovered.length, 1);
    assert.equal(h.recovered[0]!.chatId, "c1");
    assert.equal(h.recovered[0]!.itemId, "failed-1");
    assert.equal(h.recovered[0]!.recoveryId, "rec-1");
    assert.equal(item.getAttribute("aria-busy"), "true");
    assert.equal(item.getAttribute("aria-disabled"), "true");
    assert.equal(items(h).length, 1, "the row is never removed optimistically");

    recover.click();
    assert.equal(h.recovered.length, 1, "a second activation emits nothing");
  }));

  it("removes the row only on a confirmed outcome and announces the draft sentence", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    items(h)[0]!.querySelector(".failed-work-recover")!.click();

    h.view.applyOutcome({ kind: "recovered", itemId: "failed-1", recoveryId: "rec-1", destination: "draft" });

    assert.equal(items(h).length, 0);
    assert.equal(h.section.hidden, true, "zero rows hide the section");
    assert.equal(h.section.dataset.count, "0");
    assert.equal(h.status.textContent, RECOVERED_DRAFT);
  }));

  it("keeps the item id, the recovery id and every title out of the rendered section", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    items(h)[0]!.querySelector(".failed-work-recover")!.click();

    const tree = serializeTree(h.section);
    assert.equal(tree.includes("failed-1"), false, "the item id never reaches the DOM");
    assert.equal(tree.includes("rec-1"), false, "the recovery id never reaches the DOM");
    assert.equal(tree.includes("title"), false, "no title tooltip carries the full text");
    assert.equal(tree.includes("data-item-id"), false);
    assert.equal(tree.includes("data-action-id"), false);
    assert.equal(tree.includes("data-recovery-id"), false);
  }));

  it("keeps a row while recovery is in flight across a host push with the same rows", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-recover")!.click();
    const recovery = item.querySelector(".failed-work-recover")!;

    h.view.render("c1", [row("failed-1")]);
    assert.equal(items(h)[0], item, "the row is patched in place, never re-created");
    assert.equal(items(h)[0]!.querySelector(".failed-work-recover"), recovery);
    assert.equal(item.getAttribute("aria-busy"), "true");
  }));

  it("ignores a non-live connection: actions are inert and emit nothing", () => withHarness((h) => {
    h.live.value = false;
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    assert.equal(item.querySelector(".failed-work-recover")!.getAttribute("aria-disabled"), "true");
    assert.equal(item.querySelector(".failed-work-discard")!.getAttribute("aria-disabled"), "true");

    item.querySelector(".failed-work-recover")!.click();
    assert.equal(h.recovered.length, 0);
    assert.equal(item.getAttribute("aria-busy"), null);
  }));
});

describe("failed-work view: detail and outcome copy (51-07)", () => {
  it("expands the verbatim text, descriptors, reason and the meaning sentence without a command", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", {
      text: "line one\nline two",
      attachments: [{ id: "a1", name: "a.png", kind: "image", size: 12000 }],
      reason: "agent refused",
    })]);
    const item = items(h)[0]!;
    const detail = item.querySelector(".failed-work-detail")!;
    const body = item.querySelector(".failed-work-detail-body")!;
    assert.equal(item.querySelector(".failed-work-preview")!.textContent, "line one");
    assert.equal(detail.getAttribute("aria-expanded"), "false");
    assert.equal(detail.getAttribute("aria-controls"), body.id);
    assert.equal(body.hidden, true);

    detail.click();

    assert.equal(detail.textContent, DETAIL_HIDE);
    assert.equal(detail.getAttribute("aria-expanded"), "true");
    assert.equal(body.hidden, false);
    assert.equal(body.querySelector(".failed-work-text")!.textContent, "line one\nline two");
    assert.equal(body.querySelector(".failed-work-attachments")!.children[0]!.textContent, "a.png (image, 12 kB)");
    assert.equal(body.querySelector(".failed-work-reason")!.textContent, "Reason: agent refused");
    assert.equal(body.querySelector(".failed-work-meaning")!.textContent, MEANING_FAILED);
    assert.equal(h.recovered.length, 0, "the detail emits no command");

    h.view.render("c1", [row("failed-1", {
      text: "line one\nline two",
      attachments: [{ id: "a1", name: "a.png", kind: "image", size: 12000 }],
      reason: "agent refused",
    })]);
    assert.equal(items(h)[0]!.querySelector(".failed-work-detail-body")!.hidden, false, "expansion survives a host push");
  }));

  it("omits the reason line when the host supplied none", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-detail")!.click();
    const body = item.querySelector(".failed-work-detail-body")!;
    assert.equal(body.querySelector(".failed-work-reason"), undefined);
    assert.equal(body.querySelector(".failed-work-attachments"), undefined);
  }));

  it("labels an uncertain row separately with its own meaning sentence", () => withHarness((h) => {
    h.view.render("c1", [
      row("failed-1"),
      row("failed-2", { sequence: 2, outcome: "uncertain", text: "maybe one" }),
    ]);
    const [first, second] = items(h);
    assert.equal(first!.querySelector(".failed-work-outcome")!.textContent, OUTCOME_FAILED);
    assert.equal(second!.querySelector(".failed-work-outcome")!.textContent, OUTCOME_UNCERTAIN);
    assert.equal(second!.dataset.outcome, "uncertain");

    second!.querySelector(".failed-work-detail")!.click();
    assert.equal(
      second!.querySelector(".failed-work-detail-body")!.querySelector(".failed-work-meaning")!.textContent,
      MEANING_UNCERTAIN,
    );
  }));

  it("announces an inserted row once, and nothing on a plain render", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")], { announceInsertedItemId: "failed-1", insertedOutcome: "failed" });
    assert.equal(h.status.textContent, INSERTED_FAILED);

    h.view.render("c1", [row("failed-1")]);
    assert.equal(h.status.textContent, INSERTED_FAILED, "a snapshot announces nothing");

    h.view.render("c1", [row("failed-1"), row("failed-2", { sequence: 2 })], {
      announceInsertedItemId: "failed-2",
      insertedOutcome: "uncertain",
    });
    assert.equal(h.status.textContent, INSERTED_UNCERTAIN);
  }));

  it("renumbers ordinals and accessible names when a row is removed", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { sequence: 1 }), row("failed-2", { sequence: 2 }), row("failed-3", { sequence: 3 })]);
    const [first, second, third] = items(h);
    assert.equal(first!.querySelector(".failed-work-recover")!.getAttribute("aria-label"), "Recover failed message 1 of 3");
    assert.equal(third!.querySelector(".failed-work-detail")!.getAttribute("aria-label"), "Show full message 3 of 3");

    h.view.render("c1", [row("failed-1", { sequence: 1 }), row("failed-3", { sequence: 3 })]);
    assert.equal(items(h).length, 2);
    assert.equal(second!.isConnected, false);
    assert.equal(third!.querySelector(".failed-work-recover")!.getAttribute("aria-label"), "Recover failed message 2 of 2");
  }));
});

describe("failed-work view: the recovery conflict (51-07)", () => {
  it("opens focused on Replace, announces once, and Append emits the chosen resolution", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-recover")!.click();
    assert.equal(h.recovered.length, 1);
    const recoveryId = h.recovered[0]!.recoveryId;

    h.view.openConflict("failed-1", "draft", 4);

    const conflict = item.querySelector(".failed-work-conflict")!;
    assert.equal(conflict.hidden, false);
    assert.equal(conflict.getAttribute("role"), "group");
    assert.equal(conflict.querySelector(".failed-work-conflict-heading")!.textContent, CONFLICT_HEADING_DRAFT);
    assert.equal(conflict.querySelector(".failed-work-conflict-body")!.textContent, CONFLICT_BODY);
    assert.equal(active(), conflict.querySelector(".failed-work-replace"), "focus moves to the first explicit choice");
    assert.equal(h.status.textContent, conflictOpened("draft"));
    assert.equal(item.querySelector(".failed-work-actions")!.hidden, true);
    assert.equal(item.getAttribute("aria-busy"), null);

    const replace = conflict.querySelector(".failed-work-replace")!;
    const append = conflict.querySelector(".failed-work-append")!;
    const cancel = conflict.querySelector(".failed-work-cancel")!;
    assert.equal(replace.textContent, CONFLICT_REPLACE);
    assert.equal(append.textContent, CONFLICT_APPEND);
    assert.equal(cancel.textContent, CONFLICT_CANCEL);
    assert.equal(replace.getAttribute("aria-label"), conflictNames("draft").replace);
    assert.equal(append.getAttribute("aria-label"), conflictNames("draft").append);
    assert.equal(cancel.getAttribute("aria-label"), conflictNames("draft").cancel);

    append.click();
    assert.equal(h.recovered.length, 2);
    assert.equal(h.recovered[1]!.resolution, "append");
    assert.equal(h.recovered[1]!.expectedRevision, 4);
    assert.equal(h.recovered[1]!.recoveryId, recoveryId, "the retry reuses the minted recovery id");
    assert.equal(item.getAttribute("aria-busy"), "true");
    for (const choice of [replace, append, cancel]) {
      assert.equal(choice.getAttribute("aria-disabled"), "true");
      choice.click();
    }
    assert.equal(h.recovered.length, 2, "all three choices are inert during the in-flight commit");
  }));

  it("cancels locally with Cancel or Escape, never the discard sentence", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    h.view.openConflict("failed-1", "draft", 1);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-cancel")!.click();

    assert.equal(item.querySelector(".failed-work-conflict")!.hidden, true);
    assert.equal(item.querySelector(".failed-work-actions")!.hidden, false);
    assert.equal(active(), item.querySelector(".failed-work-recover"), "focus returns to Recover");
    assert.equal(h.status.textContent, conflictCancelled("draft"));
    assert.equal(h.status.textContent.includes("Discard cancelled"), false);
    assert.equal(h.recovered.length, 0);
    assert.equal(h.escape.open, false, "the Escape entry is released when the conflict closes");

    h.view.openConflict("failed-1", "draft", 1);
    assert.equal(h.escape.open, true);
    assert.equal(h.escape.fire(), true, "Escape is consumed");
    assert.equal(item.querySelector(".failed-work-conflict")!.hidden, true);
    assert.equal(h.status.textContent, conflictCancelled("draft"));
    assert.equal(h.recovered.length, 0);
  }));

  it("closes another row's open conflict without a choice", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1"), row("failed-2", { sequence: 2 })]);
    const [first, second] = items(h);
    h.view.openConflict("failed-1", "draft", 1);
    h.view.openConflict("failed-2", "draft", 1);

    assert.equal(first!.querySelector(".failed-work-conflict")!.hidden, true);
    assert.equal(first!.querySelector(".failed-work-actions")!.hidden, false);
    assert.equal(second!.querySelector(".failed-work-conflict")!.hidden, false);
    assert.equal(h.recovered.length, 0);
  }));

  it("keeps a busy conflict open and busy when another row's conflict opens", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1"), row("failed-2", { sequence: 2 })]);
    const [first, second] = items(h);
    h.view.openConflict("failed-1", "draft", 1);
    first!.querySelector(".failed-work-append")!.click();
    assert.equal(h.recovered.length, 1);
    assert.equal(first!.getAttribute("aria-busy"), "true");

    h.view.openConflict("failed-2", "draft", 1);

    assert.equal(first!.querySelector(".failed-work-conflict")!.hidden, false, "the in-flight commit keeps its conflict");
    assert.equal(first!.querySelector(".failed-work-actions")!.hidden, true, "the busy row shows no actions");
    assert.equal(first!.getAttribute("aria-busy"), "true");
    assert.equal(first!.querySelector(".failed-work-append")!.getAttribute("aria-busy"), "true");
    assert.equal(first!.querySelector(".failed-work-append")!.getAttribute("aria-disabled"), "true");
    assert.equal(second!.querySelector(".failed-work-conflict")!.hidden, false, "the second row shows its conflict");
    first!.querySelector(".failed-work-recover")!.click();
    assert.equal(h.recovered.length, 1, "the busy row cannot emit a second recovery");
  }));

  it("re-renders the choices on a failed resolution and keeps the row", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    h.view.openConflict("failed-1", "draft", 1);
    const conflict = item.querySelector(".failed-work-conflict")!;
    conflict.querySelector(".failed-work-append")!.click();

    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "destination busy" });

    assert.equal(item.querySelector(".failed-work-conflict")!.hidden, false);
    assert.equal(conflict.querySelector(".failed-work-replace")!.getAttribute("aria-disabled"), null);
    assert.equal(active(), conflict.querySelector(".failed-work-replace"));
    assert.equal(item.getAttribute("aria-busy"), null);
    assert.equal(h.status.textContent, couldntRecover("destination busy"));
    assert.equal(items(h).length, 1);
  }));

  it("clears Append busy, leaves the conflict usable and announces a failed append", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    h.view.openConflict("failed-1", "draft", 1);
    const conflict = item.querySelector(".failed-work-conflict")!;
    const append = conflict.querySelector(".failed-work-append")!;
    append.click();
    assert.equal(append.getAttribute("aria-busy"), "true");

    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "destination busy" });

    assert.equal(append.getAttribute("aria-busy"), null, "Append is no longer busy");
    assert.equal(append.getAttribute("aria-disabled"), null, "Append is usable again");
    assert.equal(item.getAttribute("aria-busy"), null);
    assert.equal(h.status.textContent, couldntRecover("destination busy"));
    append.click();
    assert.equal(h.recovered.length, 2);
    assert.equal(h.recovered[1]!.resolution, "append");
  }));

  it("keeps the row on an explicit refusal and leaves the sentence to the caller", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-recover")!.click();
    h.view.applyOutcome({ kind: "refused", itemId: "failed-1", reason: "not-presented" });

    assert.equal(items(h).length, 1);
    assert.equal(item.getAttribute("aria-busy"), null);
    assert.equal(h.status.textContent, "");
  }));
});

describe("failed-work view: discard and confirmation (51-07)", () => {
  it("asks for confirmation, cancels with Keep and restores the actions", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-discard")!.click();

    const confirm = item.querySelector(".failed-work-confirm")!;
    assert.equal(confirm.hidden, false);
    assert.equal(confirm.getAttribute("role"), "group");
    assert.equal(item.querySelector(".failed-work-actions")!.hidden, true);
    assert.equal(confirm.querySelector(".failed-work-confirm-prompt")!.textContent, DISCARD_PROMPT);
    const confirmDiscard = confirm.querySelector(".failed-work-discard")!;
    const keep = confirm.querySelector(".failed-work-keep")!;
    assert.equal(confirmDiscard.textContent, DISCARD_LABEL);
    assert.equal(confirmDiscard.getAttribute("aria-label"), "Confirm discard of failed message 1 of 1");
    assert.equal(keep.textContent, "Keep");
    assert.equal(keep.getAttribute("aria-label"), "Keep failed message 1 of 1");

    keep.click();

    assert.equal(confirm.hidden, true);
    assert.equal(item.querySelector(".failed-work-actions")!.hidden, false);
    assert.equal(active(), item.querySelector(".failed-work-discard"), "focus returns to Discard");
    assert.equal(h.status.textContent, DISCARD_CANCELLED);
    assert.equal(h.discarded.length, 0);
    assert.equal(h.escape.open, false);
  }));

  it("emits one discard intent and announces the confirmed removal", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-discard")!.click();
    const confirm = item.querySelector(".failed-work-confirm")!;
    const confirmDiscard = confirm.querySelector(".failed-work-discard")!;
    confirmDiscard.click();

    assert.equal(h.discarded.length, 1);
    assert.equal(h.discarded[0]!.itemId, "failed-1");
    assert.equal(h.discarded[0]!.recoveryId, "rec-1");
    assert.equal(item.getAttribute("aria-busy"), "true");
    confirmDiscard.click();
    assert.equal(h.discarded.length, 1, "a second confirm emits nothing");

    h.view.applyOutcome({ kind: "discarded", itemId: "failed-1", recoveryId: "rec-1" });
    assert.equal(items(h).length, 0);
    assert.equal(h.section.hidden, true);
    assert.equal(h.status.textContent, DISCARDED_SENTENCE);
  }));

  it("moves focus to the next row's Recover, else the previous, else the fallback", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1"), row("failed-2", { sequence: 2 })]);
    const firstRecover = items(h)[0]!.querySelector(".failed-work-recover")!;
    const nextRecover = items(h)[1]!.querySelector(".failed-work-recover")!;
    firstRecover.focus();
    h.view.applyOutcome({ kind: "discarded", itemId: "failed-1" });
    assert.equal(active(), nextRecover, "the next row's Recover");

    h.view.render("c1", [row("failed-2", { sequence: 2 }), row("failed-3", { sequence: 3 })]);
    const survivor = items(h)[0]!.querySelector(".failed-work-recover")!;
    items(h)[1]!.querySelector(".failed-work-recover")!.focus();
    h.view.applyOutcome({ kind: "discarded", itemId: "failed-3" });
    assert.equal(active(), survivor, "the previous row's Recover");

    h.view.applyOutcome({ kind: "discarded", itemId: "failed-2" });
    assert.equal(active()!.id, "new-conversation", "the caller's fallback when the list empties");
  }));

  it("announces an unconfirmed recovery without removing the row", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-recover")!.click();

    h.view.recoveryNotConfirmed("failed-1");

    assert.equal(items(h).length, 1);
    assert.equal(item.getAttribute("aria-busy"), null);
    assert.equal(h.status.textContent, RECOVERY_NOT_CONFIRMED);
  }));

  it("keeps the detail toggle and Cancel usable while the connection is not live", () => withHarness((h) => {
    h.live.value = false;
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    h.view.openConflict("failed-1", "draft", 1);
    const conflict = item.querySelector(".failed-work-conflict")!;
    const replace = conflict.querySelector(".failed-work-replace")!;
    const append = conflict.querySelector(".failed-work-append")!;
    const cancel = conflict.querySelector(".failed-work-cancel")!;

    assert.equal(replace.getAttribute("aria-disabled"), "true");
    assert.equal(append.getAttribute("aria-disabled"), "true");
    assert.equal(cancel.getAttribute("aria-disabled"), null);
    replace.click();
    append.click();
    assert.equal(h.recovered.length, 0, "Replace and Append call nothing while not live");

    item.querySelector(".failed-work-detail")!.click();
    assert.equal(item.querySelector(".failed-work-detail-body")!.hidden, false);

    cancel.click();
    assert.equal(conflict.hidden, true);
    assert.equal(h.status.textContent, conflictCancelled("draft"));
  }));

  it("exposes one pending recovery per emitted intent", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    assert.deepEqual(h.view.pendingRecoveries(), []);
    items(h)[0]!.querySelector(".failed-work-recover")!.click();
    assert.deepEqual(h.view.pendingRecoveries(), [{ itemId: "failed-1", recoveryId: "rec-1" }]);
  }));

  it("drops a failed, refused or unconfirmed recovery from pendingRecoveries", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1"), row("failed-2", { sequence: 2 }), row("failed-3", { sequence: 3 })]);
    for (const item of items(h)) item.querySelector(".failed-work-recover")!.click();
    assert.equal(h.view.pendingRecoveries().length, 3);
    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "destination busy" });
    h.view.applyOutcome({ kind: "refused", itemId: "failed-2", reason: "not-presented" });
    h.view.recoveryNotConfirmed("failed-3");
    assert.deepEqual(h.view.pendingRecoveries(), []);
  }));

  it("keeps a pending outcome pending and treats a conflict as answered until a resolution is sent", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-recover")!.click();
    h.view.applyOutcome({ kind: "pending", itemId: "failed-1" });
    assert.deepEqual(h.view.pendingRecoveries(), [{ itemId: "failed-1", recoveryId: "rec-1" }], "pending is not an answer");

    h.view.applyOutcome({ kind: "conflict", itemId: "failed-1", destination: "draft", destinationRevision: 1 });
    assert.deepEqual(h.view.pendingRecoveries(), [], "the conflict answers the recovery");
    item.querySelector(".failed-work-append")!.click();
    assert.deepEqual(h.view.pendingRecoveries(), [{ itemId: "failed-1", recoveryId: "rec-1" }], "the sent resolution is pending");

    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "destination busy" });
    assert.deepEqual(h.view.pendingRecoveries(), [], "a failed resolution leaves nothing pending");
    assert.equal(item.querySelector(".failed-work-conflict")!.hidden, false, "the conflict stays open");
    item.querySelector(".failed-work-append")!.click();
    assert.equal(h.recovered.length, 3, "the conflict can be resolved again");
    assert.equal(h.recovered[2]!.resolution, "append");
    assert.equal(h.recovered[2]!.recoveryId, "rec-1", "the retry keeps its recovery id");
  }));

  it("reports no pending recovery for a conflict opened without an emitted resolution", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    h.view.openConflict("failed-1", "draft", 1);
    assert.deepEqual(h.view.pendingRecoveries(), []);
  }));
});

describe("failed-work view: the remaining exact copy (51-07)", () => {

  it("announces a refused discard with its own sentence and keeps the row", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1")]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-discard")!.click();
    item.querySelector(".failed-work-confirm")!.querySelector(".failed-work-discard")!.click();

    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "still owned" });

    assert.equal(items(h).length, 1);
    assert.equal(item.querySelector(".failed-work-confirm")!.hidden, true);
    assert.equal(item.querySelector(".failed-work-actions")!.hidden, false);
    assert.equal(item.getAttribute("aria-busy"), null);
    assert.equal(h.status.textContent, couldntDiscard("still owned"));
  }));
});


describe("failed-work view: bytes unavailable (55-06, UI-SPEC §7.6/§11)", () => {
  it("adds the unavailable sentence to the detail list of a flagged row only", () => withHarness((h) => {
    const attachments = [{ id: "a1", name: "notes.txt", kind: "file", size: 12 }];
    h.view.render("c1", [
      row("failed-1", { attachments, bytesUnavailable: true }),
      row("failed-2", { attachments }),
    ]);

    const flagged = items(h)[0]!;
    flagged.querySelector(".failed-work-detail")!.click();
    const list = flagged.querySelector(".failed-work-detail-body")!.querySelector(".failed-work-attachments")!;
    assert.equal(list.children[0]!.textContent, "notes.txt (file, 12 B)", "the descriptor line stays");
    const line = list.querySelector(".failed-work-bytes-unavailable")!;
    assert.equal(line.className, "failed-work-bytes-unavailable");
    assert.equal(line.textContent, BYTES_UNAVAILABLE_SENTENCE);
    assert.equal(
      BYTES_UNAVAILABLE_SENTENCE,
      "This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.",
      "the locked UI-SPEC §7.6 sentence is verbatim",
    );

    const plain = items(h)[1]!;
    plain.querySelector(".failed-work-detail")!.click();
    const plainBody = plain.querySelector(".failed-work-detail-body")!;
    assert.equal(plainBody.querySelector(".failed-work-attachments")!.children[0]!.textContent, "notes.txt (file, 12 B)");
    assert.equal(plainBody.querySelector(".failed-work-bytes-unavailable"), undefined, "an unflagged row is unchanged");
  }));

  it("announces the unavailable sentence once for that reason and keeps the row", () => withHarness((h) => {
    h.view.render("c1", [row("failed-1", { attachments: [{ id: "a1", name: "notes.txt", kind: "file" }], bytesUnavailable: true })]);
    const item = items(h)[0]!;
    item.querySelector(".failed-work-recover")!.click();
    assert.equal(h.status.textContent, "", "no announcement before the answer");

    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "bytes-unavailable" });
    assert.equal(h.status.textContent, BYTES_UNAVAILABLE_SENTENCE);
    assert.equal(items(h).length, 1, "the row stays in Failed to send");
    assert.equal(item.getAttribute("aria-busy"), null);
    assert.equal(active(), item.querySelector(".failed-work-recover"), "focus returns to the row's Recover");

    h.view.applyOutcome({ kind: "failed", itemId: "failed-1", reason: "destination busy" });
    assert.equal(h.status.textContent, couldntRecover("destination busy"));
  }));
});
