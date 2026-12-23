import assert from "node:assert/strict";
import { renderer, textOf, type Element } from "./support/fakeDom.js";
import { STDERR_CAP } from "../src/webview/timelineRows/stderr.js";

function appendStderr(r: ReturnType<typeof renderer>, text: string): Element {
  r.receive({
    t: "op",
    chatId: "c",
    rev: 2,
    op: { kind: "append", item: { type: "stderr", id: "stderr-1", text } },
  });
  const row = r.rows().find((el) => el.dataset.id === "stderr-1");
  assert.ok(row, "stderr row rendered");
  return row;
}

describe("stderr row truncation", () => {
  it("shows the last 2000 characters and marks that the start is cut", () => {
    const r = renderer();
    const head = "HEAD-" + "h".repeat(100);
    const tail = "t".repeat(STDERR_CAP - 4) + "-END";
    const raw = head + tail;
    assert.ok(raw.length > STDERR_CAP);
    const row = appendStderr(r, raw);
    const text = row.querySelector(".text")!;
    assert.ok(!textOf(row).includes("HEAD-"), `start should be cut: ${text.textContent}`);
    assert.ok(text.textContent?.endsWith(tail), `newest output missing: ${text.textContent}`);
    assert.equal(text.textContent, `…${raw.slice(raw.length - STDERR_CAP)}`, "tail + start marker");
    assert.equal(text.textContent?.length, STDERR_CAP + 1, "marker plus last 2000 characters");
  });

  it("shows short stderr text unchanged without a cut marker", () => {
    const r = renderer();
    const row = appendStderr(r, "short line");
    const text = row.querySelector(".text")!;
    assert.equal(text.textContent, "short line");
  });
});
