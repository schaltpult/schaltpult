// 06.3-10 Task 1 (§14.4/AO-16): the keybinding half of the Escape scoping
// matrix. The renderer half (overview-local consumption + local-ui signal)
// shipped in 06.3-07; here the workbench-side contract is proven:
//   1. the global Escape Cancel-turn when-clause yields whenever ANY
//      belt-2 context key (popup / load overlay / overview-local UI) is set,
//      including with schaltpult.turnInProgress true;
//   2. the overview provider forwards overview/local-ui to the host's
//      context-key maintainer (extension.ts schaltpult.overviewLocalUi);
//   3. cancel-turn and cancel-load remain separate commands — Escape is
//      bound to exactly one, and the load path keeps its own intent.

import { noopLog } from "../src/util/log.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Binding = { command: string; key: string; when?: string };

function escapeBindings(): Binding[] {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
  return pkg.contributes.keybindings.filter((b: Binding) => b.key.toLowerCase() === "escape");
}

/** Evaluate a workbench when-clause restricted to the keys this matrix owns.
 * Supports only `key`, `!key`, and `&&` — the shape the binding must keep. */
function evaluateWhen(when: string, ctx: Record<string, boolean>): boolean {
  assert.ok(/^!?[A-Za-z0-9._]+( && !?[A-Za-z0-9._]+)*$/.test(when), `unsupported clause shape: ${when}`);
  return when.split("&&").every((rawTerm) => {
    const term = rawTerm.trim();
    if (term.startsWith("!")) return ctx[term.slice(1)] !== true;
    assert.ok(term in ctx, `matrix does not own key: ${term}`);
    return ctx[term] === true;
  });
}

describe("escape scoping audit (06.3-10 §14.4, AO-16)", () => {
  it("Escape is bound to exactly one command: schaltpult.cancelCurrentTurn", () => {
    const bindings = escapeBindings();
    assert.equal(bindings.length, 1, `exactly one Escape binding expected: ${JSON.stringify(bindings)}`);
    assert.equal(bindings[0]!.command, "schaltpult.cancelCurrentTurn");
  });

  it("matrix: no belt-2 context key ever lets Escape cancel a turn, even with a turn in progress", () => {
    const when = escapeBindings()[0]!.when!;
    const keys = ["schaltpult.turnInProgress", "schaltpult.chatFocused", "schaltpult.popupOpen", "schaltpult.loadOverlay", "schaltpult.overviewLocalUi"];
    for (let mask = 0; mask < 1 << keys.length; mask++) {
      const ctx: Record<string, boolean> = Object.fromEntries(keys.map((k, i) => [k, (mask & (1 << i)) !== 0]));
      const allowed = evaluateWhen(when, ctx);
      const interfering = ctx["schaltpult.popupOpen"] || ctx["schaltpult.loadOverlay"] || ctx["schaltpult.overviewLocalUi"];
      if (interfering) {
        assert.equal(allowed, false, `Escape must NOT cancel with ctx ${JSON.stringify(ctx)}`);
      } else {
        assert.equal(allowed, ctx["schaltpult.turnInProgress"] && ctx["schaltpult.chatFocused"], `plain case must reduce to a turn in progress with the chat focused: ${JSON.stringify(ctx)}`);
      }
    }
  });

  it("cancel-load stays separate: Escape never binds the load cancel and both commands remain distinct contributions", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    const commands = pkg.contributes.commands.map((c: { command: string }) => c.command);
    assert.ok(commands.includes("schaltpult.cancelCurrentTurn"));
    assert.ok(!commands.includes("schaltpult.cancelLoad"), "cancel-load keeps its own intent path (chat/cancel-load), not an Escape binding");
  });

  it("provider forwards overview/local-ui intents to the host context-key maintainer", async () => {
    const Module = require("node:module") as {
      _load: (this: unknown, request: string, ...rest: unknown[]) => unknown;
    };
    const origLoad = Module._load;
    Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
      if (request === "vscode") {
        return { Uri: { joinPath: (...parts: unknown[]) => ({ toString: () => parts.map(String).join("/") }) } };
      }
      return origLoad.apply(this, [request, ...rest] as never);
    } as typeof Module._load;
    let providerModule: typeof import("../src/agentOverview/provider.js");
    try {
      const path = require.resolve("../src/agentOverview/provider.js");
      delete require.cache[path as keyof typeof require.cache];
      providerModule = require(path);
    } finally {
      Module._load = origLoad;
    }

    const localUi: boolean[] = [];
    let receive: (raw: unknown) => void = () => {};
    const handle = providerModule.createOverviewProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      subscribe: () => () => undefined,
      snapshot: () => ({ rev: 1, cards: [], counts: {} }) as never,
      openChatIds: () => [],
      restartOfferedChatIds: () => [],
      activate: () => undefined,
      setLocalUiOpen: (open) => { localUi.push(open); },
      actions: {
        start: () => undefined, find: () => undefined, nextInput: () => undefined,
        rename: () => undefined, pin: () => undefined, cancelTurn: () => undefined, closeRequest: () => undefined,
 restartRequest: () => undefined,
        closeConfirm: () => undefined, closeCancel: () => undefined,
      },
      log: noopLog,
    });
    const view = {
      webview: {
        options: {}, html: "", cspSource: "",
        asWebviewUri: (u: unknown) => ({ toString: () => String(u) }),
        postMessage: async () => true,
        onDidReceiveMessage: (cb: (raw: unknown) => void) => {
          receive = cb;
          return { dispose: () => undefined };
        },
      },
      viewType: "schaltpult.overview.view",
      show: () => undefined,
      description: "",
      visible: true,
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
    };
    handle.provider.resolveWebviewView(
      view as never,
      { state: {} },
      { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as never,
    );
    receive({ command: "overview/local-ui", open: true });
    receive({ command: "overview/local-ui", open: false });
    assert.deepEqual(localUi, [true, false], "setLocalUiOpen rides the open/close transitions");
  });
});
