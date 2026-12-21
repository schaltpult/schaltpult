// 18-02 Task 1: table tests for the draft wire adapter (PROT-03). Every row
// mirrors an 18-RESEARCH edge: E3 patch granularity, E5 type proof, E6
// absolute paths (childNode-level), E7/E8 state semantics, E12 diagnostics.

import assert from "node:assert/strict";
import {
  adaptSessionMessage,
  adaptSubagentUpdate,
  isAbsoluteDirectory,
  subagentUpdateSchema,
  type DirectoryPatch,
} from "../src/protocol/subagentWire.js";

const TAG = { sessionUpdate: "subagent_update" } as const;

function wire(update: Record<string, unknown>): unknown {
  return { ...TAG, sessionId: "child-1", ...update };
}

describe("subagentWire (18-02, PROT-03)", () => {
  describe("wire faithfulness (WR-03)", () => {
    it("unknown keys on subagent_update survive the parse into raw", () => {
      const parsed: Record<string, unknown> = subagentUpdateSchema.parse(
        wire({ _: { ext: true }, futureField: 7 }),
      );
      assert.deepEqual(parsed._, { ext: true }, "_-reserved extension key must be preserved");
      assert.equal(parsed.futureField, 7, "unrecognized draft keys must be preserved");
    });
  });

  describe("isAbsoluteDirectory (E6)", () => {
    const cases: Array<[string, boolean]> = [
      ["C:\\a", true],
      ["C:/a", true],
      ["/a", true],
      ["\\\\server\\share", true],
      ["a/b", false],
      ["./a", false],
      ["~", false],
      ["", false],
    ];
    for (const [value, expected] of cases) {
      it(`${JSON.stringify(value)} → ${expected}`, () => {
        assert.equal(isAbsoluteDirectory(value), expected);
      });
    }
  });

  describe("directory wire shape (SDK 2.4.0 upstream fields)", () => {
    it("accepts absolute entries incl. UNC", () => {
      const parsed = subagentUpdateSchema.parse(
        wire({ additionalDirectories: ["/a", "C:\\b", "\\\\srv\\share"] }),
      );
      assert.deepEqual(parsed.additionalDirectories, ["/a", "C:\\b", "\\\\srv\\share"]);
    });
    it("passes relative and oversized values through — childNode owns rejection", () => {
      // SDK 2.4.0 ships cwd/additionalDirectories as plain upstream fields;
      // the RFD absolute-path MUST is enforced at the presentation layer
      // (childNode.applyDirectories), not on the wire.
      assert.equal(subagentUpdateSchema.safeParse(wire({ cwd: "rel/dir" })).success, true);
      const parsed = subagentUpdateSchema.parse(wire({ additionalDirectories: ["/a", "b"] }));
      assert.deepEqual(parsed.additionalDirectories, ["/a", "b"]);
    });
  });

  describe("adaptSubagentUpdate patch table (E3/E8)", () => {
    const cases: Array<{ name: string; update: Record<string, unknown>; cwd: DirectoryPatch }> = [
      { name: "cwd omitted → unchanged", update: {}, cwd: { kind: "unchanged" } },
      { name: "cwd null → clear", update: { cwd: null }, cwd: { kind: "clear" } },
      { name: "cwd /x → set", update: { cwd: "/x" }, cwd: { kind: "set", value: "/x" } },
      { name: "cwd C:\\a → set", update: { cwd: "C:\\a" }, cwd: { kind: "set", value: "C:\\a" } },
    ];
    for (const c of cases) {
      it(c.name, () => {
        const ops = adaptSubagentUpdate(subagentUpdateSchema.parse(wire(c.update)));
        assert.deepEqual(ops.dirs.cwd, c.cwd);
        assert.equal(ops.childSessionId, "child-1");
      });
    }

    it("additionalDirectories: omitted → unchanged, null → clear, [] → set([])", () => {
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({}))).dirs.additionalDirectories, {
        kind: "unchanged",
      });
      assert.deepEqual(
        adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ additionalDirectories: null }))).dirs
          .additionalDirectories,
        { kind: "clear" },
      );
      assert.deepEqual(
        adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ additionalDirectories: [] }))).dirs
          .additionalDirectories,
        { kind: "set", value: [] },
      );
    });

    it("array patches replace, never merge (E3)", () => {
      const first = adaptSubagentUpdate(
        subagentUpdateSchema.parse(wire({ additionalDirectories: ["/a", "/b"] })),
      );
      const second = adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ additionalDirectories: ["/c"] })));
      assert.deepEqual(first.dirs.additionalDirectories, { kind: "set", value: ["/a", "/b"] });
      assert.deepEqual(second.dirs.additionalDirectories, { kind: "set", value: ["/c"] });
    });

    const fieldCases: Array<{ name: string; field: "title" | "description"; update: Record<string, unknown> }> = [
      { name: "title omitted → unchanged", field: "title", update: {} },
      { name: "title null → clear", field: "title", update: { title: null } },
      { name: "title value → set exact", field: "title", update: { title: "Child" } },
      { name: "description omitted → unchanged", field: "description", update: {} },
      { name: "description null → clear", field: "description", update: { description: null } },
      { name: "description value → set exact", field: "description", update: { description: "d" } },
    ];
    for (const c of fieldCases) {
      it(c.name, () => {
        const ops = adaptSubagentUpdate(subagentUpdateSchema.parse(wire(c.update)));
        const expected =
          "title" in c.update || "description" in c.update
            ? c.update[c.field] === null
              ? { kind: "clear" }
              : { kind: "set", value: c.update[c.field] }
            : { kind: "unchanged" };
        assert.deepEqual(ops[c.field], expected);
      });
    }

    it("_meta: omitted → unchanged, null → clear, value → set", () => {
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({})))._meta, { kind: "unchanged" });
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ _meta: null })))._meta, {
        kind: "clear",
      });
      assert.deepEqual(
        adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ _meta: { k: 1 } })))._meta,
        { kind: "set", value: { k: 1 } },
      );
    });

    it("capabilities: null → clear, {} → set", () => {
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({}))).capabilities, {
        kind: "unchanged",
      });
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ capabilities: null }))).capabilities, {
        kind: "clear",
      });
      assert.deepEqual(
        adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ capabilities: {} }))).capabilities,
        { kind: "set", value: {} },
      );
    });

    it("state: null → clear, omitted → unchanged, running → set (E8)", () => {
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({}))).state, { kind: "unchanged" });
      assert.deepEqual(adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ state: null }))).state, {
        kind: "clear",
      });
      const running = adaptSubagentUpdate(subagentUpdateSchema.parse(wire({ state: { state: "running" } }))).state;
      assert.deepEqual(running, { kind: "set", value: { kind: "running" } });
    });

    it("state: unknown discriminator passes through opaquely (E7)", () => {
      const ops = adaptSubagentUpdate(
        subagentUpdateSchema.parse(wire({ state: { state: "spawning", detail: 3 } })),
      ).state;
      assert.deepEqual(ops, {
        kind: "set",
        value: { kind: "unknown-discriminator", tag: "spawning", payload: { detail: 3 } },
      });
    });
  });

  describe("adaptSessionMessage (E3 refs)", () => {
    const message = (extra: Record<string, unknown>) => ({
      sessionUpdate: "session_message" as const,
      messageId: "m-1",
      ...extra,
    });
    it("ref fields: omitted → unchanged, null → clear, value → set", () => {
      const base = adaptSessionMessage(message({}));
      assert.deepEqual(base.senderSessionId, { kind: "unchanged" });
      assert.deepEqual(base.senderMessageId, { kind: "unchanged" });
      const cleared = adaptSessionMessage(message({ senderSessionId: null, recipientMessageId: null }));
      assert.deepEqual(cleared.senderSessionId, { kind: "clear" });
      assert.deepEqual(cleared.recipientMessageId, { kind: "clear" });
      const set = adaptSessionMessage(
        message({ senderSessionId: "s-2", recipientSessionId: "s-3", senderMessageId: "m-0" }),
      );
      assert.deepEqual(set.senderSessionId, { kind: "set", value: "s-2" });
      assert.deepEqual(set.recipientSessionId, { kind: "set", value: "s-3" });
      assert.deepEqual(set.senderMessageId, { kind: "set", value: "m-0" });
    });
    it("content: null → clear, blocks → set exact", () => {
      assert.deepEqual(adaptSessionMessage(message({})).content, { kind: "unchanged" });
      assert.deepEqual(adaptSessionMessage(message({ content: null })).content, { kind: "clear" });
      const blocks = [{ type: "text", text: "hi" }];
      assert.deepEqual(adaptSessionMessage(message({ content: blocks })).content, {
        kind: "set",
        value: blocks,
      });
    });
  });

  describe("type proof (E5)", () => {
    it("a raw wire value is not assignable to the patch-ops union", () => {
      const wireValue: string | null | undefined = "/a";
      // @ts-expect-error E5: string | null | undefined must not be assignable to DirectoryPatch
      const ops: DirectoryPatch = wireValue;
      // Runtime is uncoerced JS (the guarantee is the compile-time rejection
      // above); the value survives as the raw string, not a fabricated op.
      assert.equal(ops, "/a");
    });
  });

  describe("parse results (E12/A6)", () => {
    it("a rejected payload reports issue paths and never the raw value", () => {
      const secret = "rel/secret-path";
      const result = subagentUpdateSchema.safeParse(wire({ cwd: { leak: secret } }));
      assert.equal(result.success, false);
      if (result.success) return;
      assert.deepEqual(result.error.issues.map((issue) => issue.path), [["cwd"]]);
      const text = JSON.stringify(result.error.issues);
      assert.ok(!text.includes(secret), "the rejected path value must never appear in the parse error");
    });

    it("valid payloads parse and invalid payloads are rejected", () => {
      const valid = subagentUpdateSchema.safeParse(wire({}));
      assert.equal(valid.success, true);
      if (valid.success) {
        assert.deepEqual(adaptSubagentUpdate(valid.data).dirs.cwd, { kind: "unchanged" });
      }
      assert.equal(subagentUpdateSchema.safeParse(wire({ cwd: 5 })).success, false);
    });
  });
});
