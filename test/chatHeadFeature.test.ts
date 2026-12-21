// 8F7 (R-3): the chat-head projection and the transcript-edge fade on the
// shared fake DOM. Behaviour under test: the frame's view/chat filter, the two
// header writes, and the scroll-edge flag with its listener lifetime.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type ChatHead = {
  noteFrame(data: Record<string, unknown>): void;
  syncControls(data: Record<string, unknown>): void;
  bindTranscriptEdge(): void;
};

type Setup = {
  chatHead: ChatHead;
  calls: string[];
  setCurrentChatId(next: string | undefined): void;
  chatMount: Element;
};

function setup(): Setup {
  const env = minimalContext();
  const chatMount = env.mountPoint("chat-mount");
  const calls: string[] = [];
  const session: { currentChatId: string | undefined } = { currentChatId: "c1" };
  const shell = {
    regions: { chatMount },
    setChatAgent: (agent: string | undefined) => calls.push(`agent:${agent ?? ""}`),
    setChatProject: (project: { label: string; directory: string } | undefined) =>
      calls.push(`project:${project === undefined ? "" : `${project.label}@${project.directory}`}`),
    setChatState: (state: string | undefined) => calls.push(`state:${state ?? ""}`),
    setViewControls: (controls: HTMLElement | undefined) => calls.push(`controls:${controls?.className ?? ""}`),
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "chatHeadFeature.js"),
  ) as { createChatHeadFeature(ctx: Record<string, unknown>): ChatHead };
  const chatHead = module.createChatHeadFeature({
    shell,
    session,
  });
  return { chatHead, calls, setCurrentChatId: next => { session.currentChatId = next; }, chatMount };
}

describe("chat head feature (compiled module via shared fakeDom)", () => {
  it("mirrors only the presented root's header and clears on the launcher views", () => {
    const { chatHead, calls } = setup();
    chatHead.noteFrame({ t: "turn", chatId: "c1", stateWord: "Working" });
    assert.deepEqual(calls, ["state:Working"]);

    calls.length = 0;
    chatHead.noteFrame({ t: "turn", chatId: "c2", stateWord: "Working" });
    assert.deepEqual(calls, [], "another root's turn never writes the head");

    calls.length = 0;
    chatHead.noteFrame({ view: "welcome" });
    assert.deepEqual(calls, ["agent:", "project:", "state:"], "welcome clears every head fact");

    calls.length = 0;
    chatHead.noteFrame({ view: "show-chat", chatId: "c1", header: { agent: "Agent", stateWord: "Ready" } });
    assert.deepEqual(calls, ["agent:Agent", "project:", "state:Ready"]);

    calls.length = 0;
    chatHead.noteFrame({
      view: "show-chat", chatId: "c1",
      header: { agent: "Agent", directoryLabel: "alpha", directory: "/tmp/alpha", stateWord: "Ready" },
    });
    assert.deepEqual(calls, ["agent:Agent", "project:alpha@/tmp/alpha", "state:Ready"]);
  });

  it("clears the header on a headerless show-chat and mirrors a child view's header", () => {
    const { chatHead, calls } = setup();
    chatHead.noteFrame({ view: "show-chat", chatId: "c1" });
    assert.deepEqual(calls, ["agent:", "project:", "state:"]);

    calls.length = 0;
    chatHead.noteFrame({ view: "show-child", chatId: "c1", header: { agent: "Agent", stateWord: "Working" } });
    assert.deepEqual(calls, ["agent:Agent", "project:", "state:Working"], "the child view presents the same root header");
  });

  it("sets the transcript-edge flag from the timeline scroll position and rebinds on a new timeline", () => {
    const { chatHead, chatMount } = setup();
    const middle = new Element("div");
    middle.className = "middle";
    const timeline = new Element("div");
    timeline.dataset.role = "timeline";
    middle.append(timeline);
    chatMount.append(middle);

    chatHead.bindTranscriptEdge();
    assert.equal(middle.dataset.scrolled, "false");

    timeline.scrollTop = 24;
    timeline.dispatch("scroll");
    assert.equal(middle.dataset.scrolled, "true");

    timeline.scrollTop = 0;
    timeline.dispatch("scroll");
    assert.equal(middle.dataset.scrolled, "false");

    // A replacement timeline drops the old listener and binds the new node.
    const nextTimeline = new Element("div");
    nextTimeline.dataset.role = "timeline";
    middle.replaceChildren(nextTimeline);
    chatHead.bindTranscriptEdge();
    timeline.scrollTop = 99;
    timeline.dispatch("scroll");
    assert.equal(middle.dataset.scrolled, "false", "the old timeline's listener is gone");
    nextTimeline.scrollTop = 12;
    nextTimeline.dispatch("scroll");
    assert.equal(middle.dataset.scrolled, "true");
  });

  it("clears the edge state when the transcript is gone", () => {
    const { chatHead, chatMount } = setup();
    const middle = new Element("div");
    middle.className = "middle";
    const timeline = new Element("div");
    timeline.dataset.role = "timeline";
    middle.append(timeline);
    chatMount.append(middle);
    chatHead.bindTranscriptEdge();
    timeline.scrollTop = 10;
    timeline.dispatch("scroll");
    assert.equal(middle.dataset.scrolled, "true");

    chatMount.children = [];
    chatHead.bindTranscriptEdge();
    timeline.scrollTop = 0;
    timeline.dispatch("scroll");
    assert.equal(middle.dataset.scrolled, "true", "the detached listener no longer runs");
  });
});
