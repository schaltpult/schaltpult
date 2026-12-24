// A place in the terminal transcript stays on the same text when the mark of
// unseen text appears above its row, or goes.

import assert from "node:assert/strict";
import { createTranscript } from "../src/client/transcript.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { createTheme } from "../src/tui/theme.js";
import { TranscriptView } from "../src/tui/views/transcriptView.js";

const WIDTH = 60;

function view(): { rows: TranscriptView; draw(): string[] } {
  const transcript = createTranscript();
  const items = ["one", "two"].map(name => ({
    id: name, type: "user", text: Array.from({ length: 20 }, (_, line) => `${name} ${line}`).join("\n"),
  })) as unknown as TimelineItem[];
  transcript.replace({ items });
  const rows = new TranscriptView(transcript, { theme: createTheme({}), mode: () => "show", copy: () => {} });
  return { rows, draw: () => [...rows.render(WIDTH)] };
}

describe("terminal client: a place in the transcript", () => {
  for (const [name, before, after] of [
    ["goes", "two", undefined], ["appears", undefined, "two"], ["moves", "two", "one"], ["stays", "two", "two"],
  ] as const) {
    it(`stays on the same text when the unseen mark ${name}`, () => {
      const { rows, draw } = view();
      rows.setUnread(before);
      const old = draw();
      const line = old.findIndex(text => text.includes("two 7"));
      const place = rows.anchorAt(line)!;
      rows.setUnread(after);
      assert.ok(draw()[rows.lineOf(place)!]!.includes("two 7"));
    });
  }

  it("stays in the row when the place was the mark itself", () => {
    const { rows, draw } = view();
    rows.setUnread("two");
    const line = draw().findIndex(text => text.includes("New since you left"));
    const place = rows.anchorAt(line)!;
    assert.equal(rows.lineOf(place), line);
    rows.setUnread(undefined);
    const top = draw().findIndex(text => text.includes("one 19")) + 1;
    assert.equal(rows.lineOf(place), top);
  });
});
