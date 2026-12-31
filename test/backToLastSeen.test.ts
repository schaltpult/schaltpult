// The shared "Back to last seen" rule: what the client remembers, when the
// link is offered and where it leads, with geometry supplied by the view.

import assert from "node:assert/strict";
import { COMMAND_COPY } from "../src/presentation/commandCopy.js";
import {
  BACK_TO_LAST_SEEN_LABEL,
  createBackToLastSeen,
  type LastSeenGeometry,
} from "../src/presentation/backToLastSeen.js";

type Place = { top: number; bottom: number; includeMarker?: boolean };

function geometry(place: Place | undefined, more: Partial<LastSeenGeometry> = {}): LastSeenGeometry {
  return {
    viewportHeight: more.viewportHeight ?? 100,
    exists: more.exists ?? (() => true),
    shownFrom: more.shownFrom ?? (id => id),
    place: more.place ?? (() => place === undefined ? undefined : { includeMarker: false, ...place }),
  };
}

const above: Place = { top: -80, bottom: -60 };
const inView: Place = { top: 0, bottom: 20 };

describe("the back-to-last-seen link", () => {
  it("remembers the first unseen row on arrival and leads to it above the view", () => {
    const rule = createBackToLastSeen();
    assert.equal(rule.evaluate("c", geometry(above)), undefined, "nothing remembered before arrival");
    rule.arrive("c");
    rule.firstUnseen("c", "r5", false);
    assert.equal(rule.remembered("c"), "r5");
    const link = rule.evaluate("c", geometry(above));
    assert.equal(link?.label, BACK_TO_LAST_SEEN_LABEL);
    assert.equal(link?.label, COMMAND_COPY["transcript.backToLastSeen"].label);
    assert.equal(link?.targetId, "r5");
    assert.equal(link?.includeMarker, false);
    assert.equal(rule.evaluate("c", geometry({ top: 120, bottom: 140 })), undefined, "below the view offers nothing");
    assert.equal(rule.remembered("c"), "r5", "below the view keeps the place");

    const fresh = createBackToLastSeen();
    fresh.arrive("c");
    fresh.firstUnseen("c", undefined, false);
    fresh.firstUnseen("c", "r9", false);
    assert.equal(fresh.remembered("c"), undefined, "a chat without unseen text on arrival remembers nothing");
  });

  it("keeps the row when the marker is acknowledged and shows the line above it when still there", () => {
    const rule = createBackToLastSeen();
    rule.arrive("c");
    rule.firstUnseen("c", "r5", false);
    rule.firstUnseen("c", undefined, false);
    assert.equal(rule.remembered("c"), "r5", "acknowledging the marker does not forget the row");
    const link = rule.evaluate("c", geometry(
      { top: -70, bottom: -40, includeMarker: true },
      { shownFrom: () => "r8" },
    ));
    assert.equal(link?.targetId, "r8", "a hidden or folded row leads to the nearest shown row");
    assert.equal(link?.includeMarker, true, "the new-text line above it is part of the place");
  });

  it("offers no link while the arrival still shows the place, then forgets it once reached", () => {
    const rule = createBackToLastSeen();
    rule.arrive("c");
    rule.firstUnseen("c", "r5", false);
    assert.equal(rule.evaluate("c", geometry(inView)), undefined, "in view on arrival: no link");
    assert.equal(rule.remembered("c"), "r5", "the arrival scroll does not count as reaching it");
    assert.equal(rule.evaluate("c", geometry(above))?.targetId, "r5");
    assert.equal(rule.evaluate("c", geometry({ top: 10, bottom: 30 })), undefined, "scrolled into view: gone");
    assert.equal(rule.remembered("c"), undefined);
    assert.equal(rule.evaluate("c", geometry(above)), undefined, "and it does not come back above");
  });

  it("goes away when a message is sent, the chat is left or the row is gone", () => {
    const sent = createBackToLastSeen();
    sent.arrive("c");
    sent.firstUnseen("c", "r5", false);
    assert.ok(sent.evaluate("c", geometry(above)));
    sent.sent("c");
    assert.equal(sent.remembered("c"), undefined);
    assert.equal(sent.evaluate("c", geometry(above)), undefined);

    const left = createBackToLastSeen();
    left.arrive("a");
    left.firstUnseen("a", "r1", false);
    left.leave("a");
    left.arrive("b");
    left.firstUnseen("b", "r8", false);
    assert.equal(left.remembered("a"), undefined, "the chat left forgets its place");
    assert.equal(left.evaluate("b", geometry(above))?.targetId, "r8", "the next chat has its own place");

    const removed = createBackToLastSeen();
    removed.arrive("c");
    removed.firstUnseen("c", "r5", false);
    assert.equal(removed.removed("c", "other"), false);
    assert.equal(removed.remembered("c"), "r5");
    assert.equal(removed.removed("c", "r5"), true);
    assert.equal(removed.remembered("c"), undefined);

    const gone = createBackToLastSeen();
    gone.arrive("c");
    gone.firstUnseen("c", "r5", false);
    assert.equal(gone.evaluate("c", geometry(above, { exists: () => false })), undefined);
    assert.equal(gone.remembered("c"), undefined, "a missing row forgets the place");
  });

  it("new output while present does not bring it back; a new first-unseen row after being away does", () => {
    const rule = createBackToLastSeen();
    rule.arrive("c");
    rule.firstUnseen("c", "r2", false);
    assert.ok(rule.evaluate("c", geometry(above)));
    assert.equal(rule.evaluate("c", geometry(inView)), undefined);
    assert.equal(rule.remembered("c"), undefined);

    rule.firstUnseen("c", "r3", false);
    assert.equal(rule.remembered("c"), undefined, "output arriving while the user reads is not remembered");
    assert.equal(rule.evaluate("c", geometry(above)), undefined);

    rule.firstUnseen("c", "r4", true);
    assert.equal(rule.remembered("c"), "r4", "away again remembers the new first-unseen row");
    assert.equal(rule.evaluate("c", geometry(above))?.targetId, "r4");
  });
});
