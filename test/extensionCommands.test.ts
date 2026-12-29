// Extension command adapters: debug report, auth terminal/return, attention
// notification and agent-management command handlers.
import assert from "node:assert/strict";
import { activatedHarness } from "./support/extensionHarness.js";

// --- GAP-4: schaltpult.debugAgentsConfig command (03-03-03, AGT-05 / T-3-08) ------------

describe("extension debugAgentsConfig command", () => {
  it("opens a JSON untitled document with the allow-listed report — no filesystem write", async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require("node:fs") as Record<string, unknown> & {
      promises: Record<string, unknown>;
    };
    let fsWrites = 0;
    const counting = () => {
      fsWrites += 1;
      throw new Error("fs write must not happen");
    };
    const touched: [Record<string, unknown>, string, unknown][] = [
      [fs, "writeFileSync", fs.writeFileSync],
      [fs, "writeFile", fs.writeFile],
      [fs.promises, "writeFile", fs.promises.writeFile],
    ];

    let h: ReturnType<typeof activatedHarness>;
    try {
      for (const [obj, key] of touched) obj[key] = counting;
      h = activatedHarness({
        inspection: {
          globalValue: { myagent: { command: "my-agent", args: ["--acp"] } },
        },
      });
      await h.commands.get("schaltpult.debugAgentsConfig")!();
    } finally {
      for (const [obj, key, orig] of touched) obj[key] = orig;
    }

    assert.equal(fsWrites, 0, "no fs write API is touched");
    assert.equal(h.openDocs.length, 1, "exactly one untitled document");
    assert.equal(h.openDocs[0].language, "json");
    const report = JSON.parse(h.openDocs[0].content!);
    assert.deepEqual(
      Object.keys(report).sort(),
      [
        "agentInfo",
        "agents",
        "arch",
        "configLayers",
        "platform",
        "searchPath",
        "workspaceFolders",
      ],
      "top-level keys are exactly the allow-listed set (D-13)",
    );
    assert.ok(
      report.agents.some((a: { name: string }) => a.name === "myagent"),
      "the settings agent is projected into the report",
    );
    assert.equal(h.shownDocs.length, 1, "the opened document is revealed");
    assert.equal(
      (h.shownDocs[0] as { uri: { fsPath: string } }).uri.fsPath,
      "untitled:doc-1",
      "showTextDocument received exactly the document openTextDocument returned",
    );
  });
});

// --- U01/B12: auth terminal reveal adapter and return navigation ----------

describe("extension adapter: auth terminal reveal and return (U01/B12)", () => {
  it("the auth terminal adapter maps the literal launch and reveals the terminal exactly once", () => {
    const h = activatedHarness();
    const adapterFactory = h.extension()?.__authTerminalAdapterForTest as
      | (() => (launch: Record<string, unknown>) => { dispose(): void })
      | undefined;
    assert.ok(adapterFactory, "extension must expose the auth terminal adapter seam");
    const adapter = adapterFactory();
    const terminal = adapter({
      name: "Demo Agent (sign in)",
      cwd: "/ws",
      command: "demo-agent",
      args: ["serve", "--login"],
      env: { ACP_INTERACTIVE_LOGIN: "1" },
    });
    assert.equal(h.createdTerminals.length, 1, "one native terminal created");
    assert.deepEqual(h.createdTerminals[0], {
      name: "Demo Agent (sign in)",
      cwd: "/ws",
      shellPath: "demo-agent",
      shellArgs: ["serve", "--login"],
      env: { ACP_INTERACTIVE_LOGIN: "1" },
    }, "literal argv and env passed through without shell joining");
    assert.deepEqual(h.terminalShows, ["Demo Agent (sign in)"], "hidden-terminal sign-in calls show() (reveal + focus)");
    terminal.dispose();
  });

  it("Return to chat uses the existing schaltpult.openChatPanel reveal command path", async () => {
    const h = activatedHarness();
    const open = h.commands.get("schaltpult.openChatPanel")!;
    assert.ok(open, "existing panel-reveal command registered");
    await open();
    assert.ok(h.executedCommands.includes("schaltpult.chat.view.focus"), "reveal routes through the view focus command");
  });
});

describe("extension attention notification adapter (08-01)", () => {
  it("routes message + spread actions through the public non-modal API and returns its result verbatim", async () => {
    const h = activatedHarness({ infoResult: "Open conversation" });
    const adapter = (h.extension()?.__attentionAdapterForTest as () => unknown)() as
      | ((message: string, actions: readonly string[]) => Promise<string | undefined>)
      | undefined;
    assert.ok(adapter, "activate() wires the public notification adapter");
    const result = await adapter("Conversation 1: 2 requests need your answer", ["Open conversation"]);
    assert.equal(result, "Open conversation", "the chosen item resolves verbatim");
    assert.deepEqual(h.infoItems.at(-1), ["Open conversation"], "actions spread as items, no options object");
    assert.equal(h.infos.at(-1), "Conversation 1: 2 requests need your answer");
    assert.ok(
      !h.infoItems.at(-1)!.some((i) => typeof i === "object" && i !== null && "modal" in i),
      "never modal",
    );
  });

  it("dismissal resolves undefined; API rejections propagate as failures, never as dismissal", async () => {
    const dismissed = activatedHarness({});
    const adapterOk = (dismissed.extension()?.__attentionAdapterForTest as () => unknown)() as (
      message: string,
      actions: readonly string[],
    ) => Promise<string | undefined>;
    assert.equal(await adapterOk("m", ["Open conversation"]), undefined, "native dismissal is undefined");

    const failing = activatedHarness({ infoRejects: true });
    const adapterBad = (failing.extension()?.__attentionAdapterForTest as () => unknown)() as (
      message: string,
      actions: readonly string[],
    ) => Promise<string | undefined>;
    await assert.rejects(() => adapterBad("m", ["Open conversation"]), /notification surface unavailable/);
  });
});

// --- 11-02: agent management command handlers (tree placements, B13 guards) ------

describe("agent management command handlers (11-02)", () => {
  it("schaltpult.editAgent({agentName}) reveals the panel and opens the pre-filled edit form", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent", args: ["--acp"] } } },
    });
    await h.commands.get("schaltpult.editAgent")!({ agentName: "myagent" });
    await h.flush();
    assert.ok(
      h.executedCommands.includes("schaltpult.chat.view.focus"),
      "the panel is revealed first",
    );
    const form = h.lastView("add-form") as { prefill?: { name: string } };
    assert.equal(form?.prefill?.name, "myagent", "reaches panel.editAgent('myagent')");
  });

  it("schaltpult.editAgent: undefined and malformed args are a no-op (B13/T-11-02)", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent" } } },
    });
    for (const input of [undefined, {}, { agentName: 42 }, "myagent", null]) {
      await h.commands.get("schaltpult.editAgent")!(input);
      await h.flush();
    }
    assert.equal(
      h.executedCommands.filter((c) => c === "schaltpult.chat.view.focus").length,
      0,
      "no reveal for any unknown input",
    );
    assert.equal(h.picks.length, 0, "no pick for any unknown input");
    assert.equal(h.lastView("add-form"), undefined, "the edit form never opens");
    assert.deepEqual(h.updates, [], "no settings write");
  });

  it("schaltpult.removeAgent with no arg guides to the row context menu — no picker, no write", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!();
    await h.flush();
    await h.flush();

    assert.equal(h.picks.length, 0, "the palette QuickPick is gone (de-picker)");
    assert.match(h.infos.at(-1) ?? "", /Agents view/, "the guidance message is shown");
    assert.deepEqual(h.updates, [], "no write without an agent row");
  });

  it("schaltpult.removeAgent with a malformed agentName never removes — guidance only", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent" } } },
      warningResult: undefined,
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: 42 });
    await h.flush();
    await h.flush();
    assert.equal(h.picks.length, 0, "malformed arg never reaches a picker or a removal");
    assert.match(h.infos.at(-1) ?? "", /Agents view/);
    assert.deepEqual(h.updates, [], "no write from a dismissed pick");
  });

});
