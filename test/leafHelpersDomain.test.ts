// Shared leaf helpers: catalog lookups, composite keys, stable JSON, truncation,
// settings diagnostics, blockquotes, the idle-group id scheme and viewport rules.
import assert from "node:assert/strict";
import { agentDisplayName, entryFor, type CatalogEntry } from "../src/discovery/catalog.js";
import { chatChildKey } from "../src/util/chatChildKey.js";
import { stableJson } from "../src/util/stableJson.js";
import { truncateWithEllipsis } from "../src/util/truncate.js";
import { invalidSettingDiagnostic } from "../src/domain/settingsDiagnostic.js";
import { quoteBlock, quoted } from "../src/presentation/messageParts.js";
import { idleGroupIdOf, idleGroupIdsOf, idleGroupParentKeyOf } from "../src/agentOverview/childRows.js";
import { childRowOf, type SubagentTreeRow, type SubagentTreeView } from "../src/agentOverview/treeProjection.js";
import { childNodeOf } from "../src/subagents/childNode.js";
import { missingAgentDefinitionReconnectMessage, missingAgentDefinitionReason } from "../src/messages/missingAgentDefinition.js";
import { isNarrow, NARROW_MAX_PX, viewportWidth } from "../src/webapp/viewport.js";

const entry = (name: string, displayName?: string): CatalogEntry => ({
  name,
  agentDefinition: { command: name, ...(displayName === undefined ? {} : { displayName }) },
});

describe("leaf helpers (P02b domain)", () => {
  it("catalog entryFor and agentDisplayName use the setting-key name fallback", () => {
    const catalog = [entry("alpha", "Alpha Agent"), entry("beta")];
    assert.strictEqual(entryFor(catalog, "alpha"), catalog[0]);
    assert.strictEqual(entryFor(catalog, "missing"), undefined);
    assert.equal(agentDisplayName(catalog, "alpha"), "Alpha Agent");
    assert.equal(agentDisplayName(catalog, "beta"), "beta");
    assert.equal(agentDisplayName(catalog, "missing"), "missing");
  });

  it("chatChildKey separates root and child scopes without aliasing", () => {
    assert.equal(chatChildKey("c1"), "c1");
    assert.equal(chatChildKey("c1", "kid"), "c1\u0000kid");
    assert.equal(chatChildKey("c1", ""), "c1\u0000");
    assert.notEqual(chatChildKey("c1"), chatChildKey("c1", "kid"));
    assert.notEqual(chatChildKey("c1", "kid"), chatChildKey("c1", "kid2"));
  });

  it("stableJson sorts object keys, keeps array order and omits undefined members", () => {
    assert.equal(stableJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
    assert.equal(stableJson([2, 1]), "[2,1]");
    assert.equal(stableJson({ a: 1, b: undefined }), '{"a":1}');
  });

  it("truncateWithEllipsis keeps text at the cap and ends longer text with one ellipsis", () => {
    assert.equal(truncateWithEllipsis("abcd", 4), "abcd");
    assert.equal(truncateWithEllipsis("abcde", 4), "abc…");
    assert.equal(truncateWithEllipsis("ab", 1), "…");
  });

  it("invalidSettingDiagnostic shares the settings key, allowed values and raw value shape", () => {
    assert.equal(
      invalidSettingDiagnostic("busySendMode", '"queue" or "sendNow"', "bogus"),
      'settings.busySendMode must be "queue" or "sendNow" — got "bogus"',
    );
    assert.equal(
      invalidSettingDiagnostic("promptHistory", '"save" or "off"', undefined),
      'settings.promptHistory must be "save" or "off" — got undefined',
    );
  });

  it("quoteBlock keeps raw lines while quoted normalizes CRLF and outer spacing", () => {
    assert.equal(quoteBlock("one\r\n\ntwo"), "> one\r\n>\n> two");
    assert.equal(quoteBlock(""), ">");
    assert.equal(quoted("one\r\n\r\n"), "> one\n\n");
    assert.equal(quoted("one\r\n\r\ntwo"), "> one\n>\n> two\n\n");
    assert.equal(quoted("\n  \n"), "");
  });

  it("idle-group ids round-trip the parent key and list live groups in order", () => {
    assert.equal(idleGroupIdOf("root"), "ig:root");
    assert.equal(idleGroupIdOf("c1"), "ig:c1");
    assert.equal(idleGroupParentKeyOf("ig:c1"), "c1");
    assert.equal(idleGroupParentKeyOf("c1"), undefined);
    const childRow = (childId: string, sessionId = `s-${childId}`): SubagentTreeRow => ({
      childId, sessionId, title: childId, errorTag: false, workStateTag: "idle",
      depth: 1, ancestorTitles: [], unread: false, needsInput: false, cancelPermitted: false,
    });
    const view: SubagentTreeView = {
      rootChatId: "root",
      groups: [
        { parentSessionId: "", rows: [childRow("c2", "s-parent")], idleGroup: { childIds: ["c1"], count: 1 }, idleRows: [childRow("c1")] },
        { parentSessionId: "s-parent", rows: [], idleGroup: { childIds: ["c3"], count: 1 }, idleRows: [childRow("c3")] },
      ],
    };
    assert.deepEqual(idleGroupIdsOf(view), ["ig:root", "ig:c2"]);
    assert.equal(childRowOf(view, "c3")?.childId, "c3");
    assert.equal(childRowOf(view, "missing"), undefined);
    assert.equal(childRowOf(undefined, "c3"), undefined);
  });

  it("childNodeOf finds by childId and tolerates an absent owner", () => {
    const node = { childId: "c1", snapshot: () => ({}) };
    const owner = { childNodes: () => [node] };
    assert.strictEqual(childNodeOf(owner, "c1"), node);
    assert.equal(childNodeOf(owner, "c2"), undefined);
    assert.equal(childNodeOf(undefined, "c1"), undefined);
  });

  it("missingAgentDefinitionReconnectMessage keeps the refusal sentence and hint", () => {
    assert.equal(
      missingAgentDefinitionReconnectMessage("demo"),
      `Reconnect refused: ${missingAgentDefinitionReason("demo")}. Add or restore it in the agent management surface, then reconnect.`,
    );
  });

  it("viewport helpers expose the 600px breakpoint and a 1440 fallback without a window", () => {
    assert.equal(NARROW_MAX_PX, 600);
    const original = (globalThis as { window?: unknown }).window;
    try {
      delete (globalThis as { window?: unknown }).window;
      assert.equal(isNarrow(), false);
      assert.equal(viewportWidth(), 1440);
      let query = "";
      (globalThis as { window?: unknown }).window = {
        innerWidth: 700,
        matchMedia: (q: string) => {
          query = q;
          return { matches: q === "(max-width: 600px)", addEventListener: () => undefined };
        },
      };
      assert.equal(isNarrow(), true);
      assert.equal(query, "(max-width: 600px)");
      assert.equal(viewportWidth(), 700);
    } finally {
      if (original === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = original;
    }
  });
});
