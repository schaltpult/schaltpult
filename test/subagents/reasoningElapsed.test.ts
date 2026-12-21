import assert from "node:assert/strict";
import { join } from "node:path";
import sinon from "sinon";
import { createChildNode } from "../../src/subagents/childNode.js";
import type { TimelineOp } from "../../src/timeline/types.js";
import type { TimelineView, TimelineEnv } from "../../src/webview/timelineView.js";
import { ViewPreferences } from "../../src/webview/viewPreferences.js";
import { ChatVisibility } from "../../src/webview/chatVisibility.js";
import { Element, minimalContext, loadWebviewModule } from "../support/fakeDom.js";
import { noopLog } from "../../src/util/log.js";

const thought = (messageId: string) => ({ sessionUpdate: "agent_thought_chunk", messageId, content: { type: "text", text: "thinking" } });
const boundaries = [
  { name: "answer", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer" } } },
  { name: "tool", update: { sessionUpdate: "tool_call", toolCallId: "t", title: "T", status: "in_progress" } },
  { name: "next reasoning run", update: thought("second") },
  { name: "plan", update: { sessionUpdate: "plan", entries: [] } },
];

describe("child reasoning elapsed clock normal boundaries", () => {
  for (const boundary of boundaries) {
    for (const duration of [0, 999, 1000, 75000]) {
      it(`freezes after ${boundary.name} at ${duration}ms, including later runs and remounts`, () => {
        const clock = sinon.useFakeTimers({ now: 1760000000000, toFake: ["Date", "setInterval", "clearInterval"] });
        const dom = minimalContext();
        const context = { ...dom.context, Date, setInterval, clearInterval };
        const module = loadWebviewModule(context, join(__dirname, "..", "..", "src", "webview", "timelineView.js"));
        const create = module.createTimelineView as (el: HTMLElement, env: TimelineEnv) => TimelineView;
        const el = new Element("div");
        const visibility = new ChatVisibility();
        const key = { chatId: "c", scope: "child" };
        const view = create(el as unknown as HTMLElement, {
          chatId: () => key.chatId, scope: () => key.scope, prefs: new ViewPreferences(), visibility,
          emit: () => {}, onCrashSeen: () => {},
        });
        const ops: { rev: number; op: TimelineOp }[] = [];
        const node = createChildNode({ rootChatId: "c", childId: "child", childSessionId: "s", lifetime: 1,
          ports: { log: noopLog, onOp: (e) => {
            ops.push(structuredClone(e));
            if (e.op.kind === "append") view.append({ ...e.op.item });
            else if (e.op.kind === "patch") view.patch(e.op.id, { ...e.op.patch });
            else view.remove(e.op.id);
          } },
        });
        const label = () => {
          const value = el.find((row) => row.dataset.id === "thought-1")?.querySelector(".thought-elapsed");
          assert.ok(value);
          return value.textContent;
        };
        try {
          node.apply(thought("first"));
          clock.tick(duration);
          node.apply(boundary.update);
          const final = node.snapshot().items.find((item) => item.type === "thought");
          assert.ok(final?.type === "thought");
          assert.equal(final.endedAt, final.createdAt! + duration, "host records actual duration");
          const atBoundary = label();
          clock.tick(10000);
          assert.equal(label(), atBoundary, "finished row must stop ticking without a snapshot");
          const finals = ops.filter((e) => e.op.kind === "patch" && e.op.id === final.id && e.op.patch.type === "thought" && e.op.patch.endedAt === final.endedAt);
          assert.equal(finals.length, 1, "normal boundary delivers finalization to mounted row");
          const frozen = label();
          assert.equal(frozen, `${String(Math.floor(duration / 60000)).padStart(2, "0")}:${String(Math.floor(duration / 1000) % 60).padStart(2, "0")}`);
          clock.tick(10000);
          assert.equal(label(), frozen);
          node.setWorkState({ kind: "idle", stopReason: "end_turn", outcome: "normal" });
          node.apply(thought("later-turn"));
          clock.tick(10000);
          assert.equal(label(), frozen, "subsequent run cannot restart the old clock");
          const running = node.snapshot().items.at(-1)!;
          const runningLabel = el.find((row) => row.dataset.id === running.id)?.querySelector(".thought-elapsed");
          assert.ok(runningLabel);
          assert.equal(runningLabel.textContent, "00:10", "genuinely running reasoning still ticks");
          // Auto-collapse → Collapsed → Show → Hide, then back to Auto-collapse.
          visibility.cycleReasoningMode(key);
          visibility.cycleReasoningMode(key);
          visibility.cycleReasoningMode(key);
          clock.tick(10000);
          visibility.cycleReasoningMode(key);
          assert.equal(label(), frozen, "hide/show retains endedAt");
          view.replaceSnapshot(node.snapshot().items.map((item) => ({ ...item })), {});
          clock.tick(10000);
          assert.equal(label(), frozen, "authoritative snapshot agrees with live rendering");
          for (let i = 1; i < ops.length; i++) assert.ok(ops[i]!.rev > ops[i - 1]!.rev);
        } finally {
          view.dispose();
          const timers = clock.countTimers();
          clock.restore();
          assert.equal(timers, 0, "dispose clears every elapsed interval");
        }
      });
    }
  }
});
