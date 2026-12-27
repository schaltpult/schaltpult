// A context compaction in the transcript: one row per id on both protocol
// versions, its summary folded in every client.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import { join } from "node:path";
import { createForkCursors } from "../src/chat/forkCursors.js";
import { createTranscript } from "../src/client/transcript.js";
import { chatMarkdown } from "../src/presentation/chatMarkdown.js";
import { findPattern, rowHolds } from "../src/presentation/findInChat.js";
import { sessionUpdateMirror } from "../src/protocol/sessionUpdateMirror.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import { createPresentationScheduler } from "../src/timeline/presentationScheduler.js";
import type { CompactionItem, TimelineItem } from "../src/timeline/types.js";
import { createTheme } from "../src/tui/theme.js";
import { TranscriptView } from "../src/tui/views/transcriptView.js";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

const text = (value: string) => ({ type: "text", text: value });
const update = (status: string | null | undefined, more: object = {}) =>
  ({ sessionUpdate: "compaction_update", compactionId: "c", ...(status !== undefined ? { status } : {}), ...more });
const chunk = (value: string) => ({ sessionUpdate: "compaction_summary_chunk", compactionId: "c", content: text(value) });
const say = (value: string, messageId?: string) =>
  ({ sessionUpdate: "agent_message_chunk", content: text(value), ...(messageId !== undefined ? { messageId } : {}) });
const rowsOf = (items: readonly TimelineItem[]) => items.filter((item): item is CompactionItem => item.type === "compaction");

for (const version of ["v1", "v2"] as const) {
  describe(`context compaction on ${version}`, () => {
    const make = () => {
      const reducer = createV1TimelineReducer("chat");
      return {
        reducer,
        send: (raw: unknown) => version === "v1"
          ? reducer.apply(sessionUpdateMirror.parse(raw))
          : normalizeV2Update(raw).map(item => reducer.apply(item)).at(-1) ?? null,
        row: () => rowsOf(reducer.snapshot())[0]!,
      };
    };

    it("is one row that keeps its place and gets its summary", () => {
      const { reducer, send, row } = make();
      send(say("before", "a"));
      send(update("in_progress"));
      assert.equal(row().label, "Compacting context…");
      send(say("after", "b"));
      send(chunk("## Kept\n\n"));
      send(chunk("the goal"));
      send(update("completed"));
      assert.deepEqual(reducer.snapshot().map(item => item.type), ["agent", "compaction", "agent"]);
      assert.equal(row().label, "Context compacted");
      assert.equal(row().text, "## Kept\n\nthe goal");
      assert.match(row().html, /<h2/);
      send(update("completed", { summary: [text("all of it")] }));
      assert.equal(row().text, "all of it");
      send(update("completed", { summary: null }));
      assert.deepEqual([row().text, row().html], ["", ""]);
    });

    it("an update for an older row does not split the answer after it", () => {
      const { reducer, send } = make();
      send(update("in_progress"));
      send(say("one ", "m"));
      send(update("completed"));
      send(say("answer", "m"));
      const answers = reducer.snapshot().filter(item => item.type === "agent");
      assert.deepEqual(answers.map(item => item.text), ["one answer"]);
    });

    it("says how it ended, also in a word it does not know", () => {
      const { send, row } = make();
      send(update("failed", { error: "no room" }));
      assert.deepEqual([row().label, row().error], ["Context compaction failed", "no room"]);
      send(update("cancelled", { error: null }));
      assert.deepEqual([row().label, row().error], ["Context compaction cancelled", undefined]);
      send(update("_paused"));
      assert.equal(row().label, "Context compaction: _paused");
    });

    it("a chunk alone creates the row", () => {
      const { send, row } = make();
      send(chunk("early"));
      assert.deepEqual([row().status, row().text], ["in_progress", "early"]);
    });

    it("is over when the replay or the agent ended without saying so", () => {
      const { reducer, send, row } = make();
      send(update("in_progress"));
      assert.equal(reducer.closeOpenRuns().length, 1);
      assert.equal(row().status, "cancelled");
      assert.deepEqual(reducer.cancelCompactions(), []);
    });

    it("is the same row after a restore, and a new one after a rewind", () => {
      const { reducer, send } = make();
      send(update("in_progress"));
      reducer.restore(reducer.snapshot());
      send(update("completed"));
      assert.deepEqual(rowsOf(reducer.snapshot()).map(item => item.status), ["completed"]);
      reducer.rewindTo(0);
      assert.equal(reducer.rowOfEntity("compaction", "c"), undefined);
      send(update("completed"));
      assert.equal(reducer.snapshot().length, 1);
    });
  });
}

describe("context compaction in the shared parts", () => {
  it("v2 keeps an omitted status and resets a null one", () => {
    const reducer = createV1TimelineReducer("chat");
    const status = (raw: unknown) => { reducer.apply(normalizeV2Update(raw)[0]); return rowsOf(reducer.snapshot())[0]!.status; };
    assert.equal(status(update("completed")), "completed");
    assert.equal(status(update(undefined, { summary: [text("x")] })), "completed");
    assert.equal(status(update(null)), "in_progress");
  });

  it("streamed summary parts are drawn once per flush", () => {
    const sent: unknown[] = [];
    const scheduler = createPresentationScheduler({ schedule: () => {}, cancel: () => {} });
    const reducer = createV1TimelineReducer("chat", { scheduler, onPresent: envelope => sent.push(envelope.op) });
    reducer.apply(update("in_progress"));
    for (const part of ["a", "b", "c"]) {
      assert.equal(reducer.apply(chunk(part)), null);
      assert.ok(reducer.lastApplyDeferred());
    }
    assert.equal(reducer.flushPresentation().length, 1);
    assert.equal(sent.length, 1);
    assert.match(rowsOf(reducer.rows())[0]!.html, /abc/);
  });

  it("a cursor after it gives the end of the chat and the next v1 prompt their fork point", () => {
    const reducer = createV1TimelineReducer("chat");
    reducer.apply(update("completed"));
    const cursors = createForkCursors();
    cursors.apply({ cursorId: "k", capabilities: { fork: {} }, anchor: { type: "compaction", compactionId: "c", position: "after" } });
    const timeline = { rows: reducer.rows(), rowOf: reducer.rowOfEntity, lastRowOf: reducer.lastRowOfEntity };
    assert.equal(cursors.endCursor(timeline), "k");
    reducer.echoUser("next");
    assert.deepEqual([...cursors.placements(timeline, { promptAfterNeighbour: true }).values()], [{ cursorId: "k", action: "edit" }]);
  });

  it("is found by its summary and saved as one line", () => {
    const item = { type: "compaction", id: "c", label: "Context compacted", text: "the goal" };
    assert.ok(rowHolds(item, findPattern("the goal")!));
    const saved = chatMarkdown([item], { title: "T", agent: "A" });
    assert.match(saved, /> Context compacted/);
    assert.doesNotMatch(saved, /the goal/);
  });
});

const item = (more: object = {}) => ({
  type: "compaction", id: "row", compactionId: "c", status: "completed", label: "Context compacted", text: "the goal", html: "<p>the goal</p>", ...more,
});

describe("context compaction in the terminal client", () => {
  it("folds the summary whatever the display mode, and F6 opens it", () => {
    const transcript = createTranscript();
    transcript.replace({ items: [item()] as unknown as TimelineItem[] });
    const view = new TranscriptView(transcript, { theme: createTheme({}), mode: () => "auto", copy: () => {} });
    const draw = () => view.render(60).join("\n");
    assert.match(draw(), /\+ Context compacted/);
    assert.doesNotMatch(draw(), /the goal/);
    view.toggleDetails();
    assert.match(draw(), /- Context compacted[\s\S]*the goal/);
    view.toggleDetails();
    assert.doesNotMatch(draw(), /the goal/);
  });
});

describe("context compaction in the web view", () => {
  it("is a plain line first, then a button that opens the summary and stays open", () => {
    const ctx = minimalContext();
    const el = ctx.mountPoint("timeline");
    const load = (name: string) => loadWebviewModule(ctx.context, join(__dirname, `../src/webview/${name}.js`)) as Record<string, any>;
    const view = load("timelineView").createTimelineView(el, {
      chatId: () => "c1", scope: () => "root", prefs: new (load("viewPreferences").ViewPreferences)(),
      emit: () => undefined, onCrashSeen: () => undefined,
    });
    view.append(item({ status: "in_progress", label: "Compacting context…", text: "", html: "" }));
    const row = el.children.find((child: Element) => child.dataset.id === "row")!;
    const [plain, toggle, , body] = row.children as Element[];
    assert.equal(textOf(plain!), "Compacting context…");
    assert.deepEqual([plain!.hidden, toggle!.hidden], [false, true]);

    view.patch("row", item());
    assert.equal(el.children.find((child: Element) => child.dataset.id === "row"), row);
    assert.equal(textOf(toggle!), "Context compacted");
    assert.deepEqual([plain!.hidden, toggle!.hidden, toggle!.getAttribute("aria-expanded")], [true, false, "false"]);
    toggle!.click();
    assert.equal(toggle!.getAttribute("aria-expanded"), "true");
    view.patch("row", item({ html: "<p>more</p>" }));
    assert.equal(toggle!.getAttribute("aria-expanded"), "true");
    assert.equal(body!.innerHTML, "<p>more</p>");
    view.dispose();
  });
});
