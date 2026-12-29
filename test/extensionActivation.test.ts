// Extension activation adapters: packaged-version gate, config-change wiring
// and telemetry wiring, driven through the compiled extension.
import assert from "node:assert/strict";
import { activatedHarness, createHarness } from "./support/extensionHarness.js";

describe("activate rejects a bad packaged version (FIX-10)", () => {
  it("a missing version aborts activation loudly before any registration", () => {
    const h = createHarness({ extensionContext: {} });
    assert.throws(() => h.activate(), /extension version|packageJSON\.version/);
    assert.equal(h.commands.size, 0, "no command registered when the version is missing");
  });

  it("a numeric version aborts activation loudly before any registration", () => {
    const h = createHarness({ extensionContext: { packageJSON: { version: 7 } } });
    assert.throws(() => h.activate(), /extension version|packageJSON\.version/);
    assert.equal(h.commands.size, 0, "no command registered when the version is invalid");
  });
});

// --- GAP-2: onDidChangeConfiguration wiring (03-01-03, AGT-06 / D-12) ------------

describe("extension config-change wiring", () => {
  it("a schaltpult.agents change re-tracks a fresh catalog into the welcome view", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent" } } },
    });
    h.fireConfigChange("schaltpult.agents");
    await h.flush();
    const welcome = h.lastView("welcome") as { catalog?: { name: string }[] };
    assert.ok(welcome, "the change re-pushes the welcome view message");
    assert.ok(
      welcome.catalog!.some((e) => e.name === "myagent"),
      "the re-push re-reads the catalog from settings",
    );
  });
});

// --- GAP-5: activate() telemetry wiring (03-04-02, OBS-02) -----------------------

describe("extension telemetry wiring", () => {
  it("activate() logs exactly one activation event and nothing else, via createTelemetryLogger", () => {
    const h = activatedHarness();
    assert.equal(
      h.loggerCalls.length,
      1,
      "exactly one createTelemetryLogger construction",
    );
    const sender = h.loggerCalls[0].sender as Record<string, unknown>;
    assert.equal(typeof sender.sendEventData, "function");
    assert.equal(typeof sender.sendErrorData, "function");
    const options = h.loggerCalls[0].options as {
      additionalCommonProperties?: Record<string, string>;
    };
    assert.deepEqual(
      Object.keys(options.additionalCommonProperties ?? {}).sort(),
      ["appHost", "appName", "uriScheme"],
    );
    assert.deepEqual(
      h.usage,
      [{ name: "activation", data: undefined }],
      "exactly one activation usage event, no payload",
    );
    assert.deepEqual(
      h.logErrors,
      [],
      "zero error events from activation alone",
    );
  });

  it("schaltpult.debugAgentsConfig is silent on telemetry (support artifact, not user activity)", async () => {
    const h = activatedHarness();
    await h.commands.get("schaltpult.debugAgentsConfig")!();
    assert.deepEqual(
      h.usage.map((u) => u.name),
      ["activation"],
    );
  });
});
