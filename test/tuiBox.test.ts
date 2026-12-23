// The framed overlay draws exactly its width for plain, wide and cut titles.

import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createTheme } from "../src/tui/theme.js";
import { BoxedOverlay } from "../src/tui/views/box.js";
import { TextBlock } from "../src/tui/views/textBlock.js";

const WIDTH = 60;

function lines(title: string): string[] {
  const box = new BoxedOverlay(createTheme({}), title, new TextBlock(() => ["content"]));
  return box.render(WIDTH);
}

for (const [name, title] of [
  ["plain", "Keys"],
  ["wide", "日本語のファイル名"],
  ["cut wide", "日本語のファイル名がとても長いタイトルです日本語のファイル名がとても長いタイトルです"],
  ["cut plain", "A title that is rather long and will certainly be cut by the frame of the box"],
] as const) {
  it(`keeps the frame at exactly the requested width for a ${name} title`, () => {
    const rendered = lines(title);
    for (const line of rendered) {
      assert.equal(visibleWidth(line), WIDTH, JSON.stringify(line));
    }
  });
}
