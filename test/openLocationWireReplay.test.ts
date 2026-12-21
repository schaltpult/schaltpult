import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer";
import type { ToolItem } from "../src/timeline/types";
import { createToolActions, type OpenLocationOutcome } from "../src/host/toolActions";
import { resolveAgentPath } from "../src/util/pathFamily";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


// Verbatim agent->client session/update frame captured from the failing
// chat's ACP traffic view (demo-agent, 2026-10-25). The replay must reach the
// opener with the exact wire path — proving no acpgui layer mangles an
// absolute input.
const WIRE_FRAME_UI_SPEC = JSON.parse(
  '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"demo-agent-1792933284-7ee33faa","update":{"kind":"read","locations":[{"path":"/home/buz/.config/demo-agent/gsd-core/templates/UI-SPEC.md"}],"rawInput":{"filePath":"/home/buz/.config/demo-agent/gsd-core/templates/UI-SPEC.md","limit":4},"sessionUpdate":"tool_call","status":"in_progress","title":"Read /home/buz/.config/demo-agent/gsd-core/templates/UI-SPEC.md","toolCallId":"call_296922911b7149ed87ffd298"}}}',
);
const WIRE_FRAME_DEBUG = JSON.parse(
  '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"demo-agent-1792933284-7ee33faa","update":{"kind":"read","locations":[{"path":"/home/buz/.config/demo-agent/gsd-core/workflows/debug.md"}],"rawInput":{"filePath":"/home/buz/.config/demo-agent/gsd-core/workflows/debug.md","limit":4},"sessionUpdate":"tool_call","status":"in_progress","title":"Read /home/buz/.config/demo-agent/gsd-core/workflows/debug.md","toolCallId":"call_cc8bac92e0494dbfbacaf3ca"}}}',
);
const CHAT_CWD = "/home/buz/code/acpgui";

function harness(overrides?: {
  pathExists?: (p: string) => boolean;
  home?: string;
}) {
  const opened: { path: string; line?: number; reported?: string }[] = [];
  const logged: string[] = [];
  const actions = createToolActions({
    resolvePath: (p, cwd) => resolveAgentPath(p, cwd, overrides?.home),
    pathExists: overrides?.pathExists ?? (() => true),
    openLocation: async (path, line, reported) => {
      opened.push({ path, line, reported });
    },
    log: collectLog((line) => logged.push(line)),
  });
  return { actions, opened, logged };
}

describe("open-location wire replay (open-button-broken-on-remote)", () => {
  it("replays the captured frames end-to-end: stored item → openLocation → opener gets the exact wire path", async () => {
    const reducer = createTimelineReducer("chat");
    for (const frame of [WIRE_FRAME_UI_SPEC, WIRE_FRAME_DEBUG]) {
      reducer.apply(frame.params.update);
    }
    const items = reducer.snapshot();
    const uiSpec = items.find(
      (i): i is ToolItem => i.type === "tool" && i.toolCallId === "call_296922911b7149ed87ffd298",
    );
    const debug = items.find(
      (i): i is ToolItem => i.type === "tool" && i.toolCallId === "call_cc8bac92e0494dbfbacaf3ca",
    );
    assert.ok(uiSpec && debug, "both captured tool calls are stored");
    assert.equal(uiSpec.locations?.[0]?.path, "/home/buz/.config/demo-agent/gsd-core/templates/UI-SPEC.md");
    assert.equal(debug.locations?.[0]?.path, "/home/buz/.config/demo-agent/gsd-core/workflows/debug.md");

    const h = harness();
    const outcomeA: OpenLocationOutcome = await h.actions.openLocation({
      chatId: "chat",
      key: "call_296922911b7149ed87ffd298",
      locationIndex: 0,
      location: uiSpec.locations![0],
      cwd: CHAT_CWD,
    });
    const outcomeB = await h.actions.openLocation({
      chatId: "chat",
      key: "call_cc8bac92e0494dbfbacaf3ca",
      locationIndex: 0,
      location: debug.locations![0],
      cwd: CHAT_CWD,
    });
    assert.equal(outcomeA.status, "opened");
    assert.equal(outcomeB.status, "opened");
    assert.deepEqual(
      h.opened.map((o) => o.path),
      [
        "/home/buz/.config/demo-agent/gsd-core/templates/UI-SPEC.md",
        "/home/buz/.config/demo-agent/gsd-core/workflows/debug.md",
      ],
    );
    assert.deepEqual(
      h.opened.map((o) => o.reported),
      [
        "/home/buz/.config/demo-agent/gsd-core/templates/UI-SPEC.md",
        "/home/buz/.config/demo-agent/gsd-core/workflows/debug.md",
      ],
    );
  });

  it("a nonexistent resolved path fails loudly naming both the agent-reported and the resolved path", async () => {
    const h = harness({ pathExists: () => false });
    const outcome = await h.actions.openLocation({
      chatId: "chat",
      key: "k",
      locationIndex: 0,
      location: { path: "config/demo-agent/gsd-core/templates/UI-SPEC.md" },
      cwd: "/home/buz/code",
    });
    assert.equal(outcome.status, "failed");
    if (outcome.status === "failed") {
      assert.match(outcome.reason, /agent-reported: config\/demo-agent\/gsd-core\/templates\/UI-SPEC\.md/);
      assert.match(outcome.reason, /resolved: \/home\/buz\/code\/config\/demo-agent\/gsd-core\/templates\/UI-SPEC\.md/);
    }
    assert.equal(h.opened.length, 0, "no phantom URI reaches VS Code");
    assert.ok(h.logged.some((l) => l.includes("agent-reported")), "failure is logged");
  });

  it("~ expansion: agent '~/…' paths resolve against home, never a cwd join; without home they fail closed", () => {
    assert.equal(
      resolveAgentPath("~/.config/demo-agent/x.md", CHAT_CWD, "/home/buz"),
      "/home/buz/.config/demo-agent/x.md",
    );
    assert.equal(resolveAgentPath("~", CHAT_CWD, "/home/buz"), "/home/buz");
    assert.equal(resolveAgentPath("~/a/../../b", CHAT_CWD, "/home/buz"), "/home/buz/b");
    assert.equal(resolveAgentPath("~/.config/demo-agent/x.md", CHAT_CWD), undefined);
  });

  it("replay of the failing historical form: a dot-stripped relative agent path is exactly variant B", () => {
    // Confirms the attribution: variant B /home/buz/code/config/… is this join.
    assert.equal(
      resolveAgentPath("config/demo-agent/gsd-core/templates/UI-SPEC.md", "/home/buz/code"),
      "/home/buz/code/config/demo-agent/gsd-core/templates/UI-SPEC.md",
    );
  });
});
