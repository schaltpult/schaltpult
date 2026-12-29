// 51-06 Task 3 (UI-SPEC §11): reconnect and the inert gating.

import assert from "node:assert/strict";
import { textOf } from "./support/fakeDom.js";
import { disposeChatMounts } from "./support/chatMountHarness.js";
import {
  frames, inputOf, ITEM_A, ITEM_B, ITEM_C, liveOf, mountChat, pushQueue, rowRemove, rowsOf, stripOf, type,
} from "./support/composerPendingFixture.js";

afterEach(disposeChatMounts);

describe("51-06 reconnect reconciliation (QUEUE-04)", () => {
  it("a not-live connection leaves the queue visible and inert", () => {
    const mounted = mountChat({ sharedQueue: true, connection: "reconnecting" });
    pushQueue(mounted, [ITEM_A, ITEM_B], { lastDelta: "enqueued", live: true });
    const rows = rowsOf(mounted.root);
    assert.equal(rows.length, 2, "the installed rows stay visible");
    const remove = rowRemove(rows[0]!);
    assert.equal(remove.getAttribute("aria-disabled"), "true");
    const show = rows[0]!.find((el) => el.classList.contains("queue-show"))!;
    assert.equal(show.getAttribute("aria-disabled"), "true", "host-fetch disclosure is inert offline");
    show.click();
    assert.equal(stripOf(mounted.root).children.some((el) => el.classList.contains("queue-full-text")), false,
      "offline row never expands");
    assert.equal(stripOf(mounted.root).dataset.expanded, undefined);
    assert.equal(frames(mounted, "chat/queue-show").length, 0, "offline disclosure emits nothing");
    remove.click();
    const clear = stripOf(mounted.root).find((el) => el.classList.contains("queue-clear"))!;
    assert.equal(clear.getAttribute("aria-disabled"), "true");
    assert.ok(textOf(stripOf(mounted.root)).includes("Clear all"), "the label stays readable");
    clear.click();
    assert.equal(frames(mounted, "chat/queue-remove").length, 0, "an inert remove emits nothing");
    assert.equal(frames(mounted, "chat/queue-clear").length, 0, "an inert clear emits nothing");
    assert.equal(rowsOf(mounted.root).length, 2, "nothing was removed locally");
  });

  it("a snapshot rehydrates silently and never clears a typed draft", () => {
    const mounted = mountChat({ sharedQueue: true });
    const live = liveOf(mounted.root);
    pushQueue(mounted, [ITEM_A], { lastDelta: "enqueued", live: true });
    const announced = live.textContent;
    const input = inputOf(mounted.root);
    type(input, "typed while away");
    pushQueue(mounted, [ITEM_A, ITEM_B, ITEM_C]);
    assert.equal(live.textContent, announced, "a snapshot install announces nothing");
    assert.equal(rowsOf(mounted.root).length, 3, "the rows equal the snapshot");
    assert.equal(input.value, "typed while away", "the newer draft survives the install");
  });

});
