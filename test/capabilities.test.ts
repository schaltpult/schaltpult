// Table-driven §2.4 capability-mapping tests: omitted / null / malformed /
// valid, for both object fields and the strict-boolean loadSession field.

import assert from "node:assert";
import { mapAgentCapabilities } from "../src/connection/connection.js";

type Shape = "omitted" | "null" | "malformed" | "valid";

const objectShapes: Record<Shape, unknown> = {
  omitted: undefined,
  null: null,
  malformed: "not-an-object",
  valid: {},
};

const loadSessionShapes: Record<Shape, unknown> = {
  omitted: undefined,
  null: null,
  malformed: "true",
  valid: true,
};

const objectFields = [
  "promptCapabilities",
  "mcpCapabilities",
  "sessionCapabilities",
  "auth",
  "providers",
  "nes",
] as const;

describe("mapAgentCapabilities (§2.4)", () => {
  for (const field of objectFields) {
    for (const shape of Object.keys(objectShapes) as Shape[]) {
      it(`${field}: ${shape} → ${shape === "valid"}`, () => {
        const rec = mapAgentCapabilities({ [field]: objectShapes[shape] });
        assert.strictEqual(rec[field === "promptCapabilities" ? "prompt" : field === "mcpCapabilities" ? "mcp" : field === "sessionCapabilities" ? "session" : field], shape === "valid");
      });
    }
  }

  for (const shape of Object.keys(loadSessionShapes) as Shape[]) {
    it(`loadSession: ${shape} → ${shape === "valid"}`, () => {
      const rec = mapAgentCapabilities({ loadSession: loadSessionShapes[shape] as never });
      assert.strictEqual(rec.loadSession, shape === "valid");
    });
  }

  it("treats an entirely malformed (non-object) agentCapabilities as nothing advertised", () => {
    const rec = mapAgentCapabilities("garbage");
    assert.ok(Object.values(rec).every((v) => v === false));
  });

  it("loadSession: false is NOT advertised (strict true)", () => {
    assert.strictEqual(mapAgentCapabilities({ loadSession: false }).loadSession, false);
  });

  it("promptCapabilities inner booleans: only strict true advertises (ATT-01)", () => {
    const rec = mapAgentCapabilities({
      promptCapabilities: { image: true, audio: "true", embeddedContext: false },
    });
    assert.strictEqual(rec.prompt, true);
    assert.strictEqual(rec.promptImage, true);
    assert.strictEqual(rec.promptAudio, false, "malformed → not advertised");
    assert.strictEqual(rec.promptEmbeddedContext, false, "false → not advertised");
  });

  it("promptCapabilities missing/null/malformed yields all-false inner view (ATT-01)", () => {
    for (const shape of [undefined, null, "not-an-object", { image: 1 }]) {
      const rec = mapAgentCapabilities({ promptCapabilities: shape });
      assert.strictEqual(rec.promptImage, false);
      assert.strictEqual(rec.promptAudio, false);
      assert.strictEqual(rec.promptEmbeddedContext, false);
    }
  });
});
