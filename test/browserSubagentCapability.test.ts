// 56-15 (SUB-01, T-56-43): the browser's capability claim is two
// additive members (subagents, session cursors) on top of the delivered elicitation modes, and the native
// VSIX default is untouched. Pure: no server, no child process.
import assert from "node:assert/strict";
import { browserClientProfile } from "../src/server/standalonePorts.js";

const DISABLED = { form: false, url: false } as const;
const ENABLED = { form: true, url: true } as const;

describe("browser subagent capability (56-15, T-56-43)", () => {
  it("advertises subagents together with both delivered elicitation modes", () => {
    assert.deepEqual(browserClientProfile("9.9.9").clientCapabilities, {
      elicitation: { form: {}, url: {} },
      plan: {}, session: { compaction: {}, cursors: {}, configOptions: { boolean: {} }, notices: {} },
      subagents: {},
    });
  });

  it("advertises subagents alone when no elicitation mode is delivered", () => {
    assert.deepEqual(browserClientProfile("9.9.9", DISABLED).clientCapabilities, {
      plan: {}, session: { compaction: {}, cursors: {}, configOptions: { boolean: {} }, notices: {} },
      subagents: {},
    });
  });

  it("keeps every partial elicitation configuration and the clientInfo unchanged", () => {
    assert.deepEqual(
      browserClientProfile("9.9.9", { form: true, url: false }).clientCapabilities,
      { elicitation: { form: {} }, plan: {}, session: { compaction: {}, cursors: {}, configOptions: { boolean: {} }, notices: {} }, subagents: {} },
    );
    assert.deepEqual(
      browserClientProfile("9.9.9", { form: false, url: true }).clientCapabilities,
      { elicitation: { url: {} }, plan: {}, session: { compaction: {}, cursors: {}, configOptions: { boolean: {} }, notices: {} }, subagents: {} },
    );
    assert.deepEqual(browserClientProfile("9.9.9", ENABLED).clientInfo, {
      name: "schaltpult-standalone-webapp",
      version: "9.9.9",
    });
  });
});
