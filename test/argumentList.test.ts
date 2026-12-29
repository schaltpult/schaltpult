// R05 (06.2-19): keyed literal argument editor — exact string-array argv.
// Editor unit tests run against the shared fake DOM; renderer-level tests
// drive the compiled webview bundle (mount/update/read/dispose contract).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { Element, renderer, textOf } from "./support/fakeDom.js";
import { createArgumentListEditor, type ArgumentListEditor } from "../src/webview/argumentList.js";

function fixture(): { editor: ArgumentListEditor; root: Element; doc: { activeElement: Element | null } } {
  const doc = { activeElement: null as Element | null };
  const create = (tag: string) => {
    const el = new Element(tag);
    el.ownerDocument = doc;
    return el;
  };
  const root = create("div");
  const editor = createArgumentListEditor({ createElement: create });
  editor.mount(root);
  return { editor, root, doc };
}

const textareas = (root: Element): Element[] => root.querySelectorAll(".arg-input");

function button(row: Element, action: string): Element | undefined {
  return row.querySelectorAll("button").find((b) => b.dataset.action === action);
}

const rows = (root: Element): Element[] => root.querySelectorAll(".arg-row");
/** Plain-realm copy — the renderer runs in a VM; deepEqual is prototype-sensitive. */
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

describe("argumentList editor (R05 literal argv)", () => {

  it("move buttons disable at the boundaries; labels renumber after reorder and remove", () => {
    const { editor, root } = fixture();
    editor.update(["a", "b", "c"]);
    const rowEls = rows(root);
    const upOf = (r: Element) => button(r, "up")!;
    const downOf = (r: Element) => button(r, "down")!;
    assert.equal(upOf(rowEls[0]).disabled, true, "first row cannot move up");
    assert.equal(downOf(rowEls[0]).disabled, false);
    assert.equal(upOf(rowEls[1]).disabled, false);
    assert.equal(downOf(rowEls[2]).disabled, true, "last row cannot move down");

    downOf(rowEls[0]).click(); // a moves to index 1
    assert.deepEqual(editor.read(), ["b", "a", "c"]);
    const moved = rows(root)[1];
    assert.equal(upOf(moved).disabled, false);
    assert.equal(downOf(moved).disabled, false, "moved row is interior after reorder");
    assert.deepEqual(
      rows(root).map((r) => r.querySelector(".arg-row-label")!.textContent),
      ["Argument 1", "Argument 2", "Argument 3"],
      "ordinals renumber 1..n after reorder",
    );

    button(rows(root)[0], "remove")!.click();
    assert.deepEqual(
      rows(root).map((r) => r.querySelector(".arg-row-label")!.textContent),
      ["Argument 1", "Argument 2"],
      "ordinals renumber after remove",
    );
    assert.equal(upOf(rows(root)[0]).disabled, true);
    assert.equal(downOf(rows(root)[1]).disabled, true);
  });

  it("untouched rows keep the exact original value; edited rows read browser-normalized LF", () => {
    const { editor, root } = fixture();
    editor.update(["keep\r\nme", "lone\rcr", "edit\r\nme"]);
    const tas = textareas(root);
    tas[2].value = "edited\nvalue";
    tas[2].dispatch("input");
    assert.deepEqual(editor.read(), ["keep\r\nme", "lone\rcr", "edited\nvalue"]);
  });

  it("Add appends one empty row and focuses it (no argument-count cap)", () => {
    const { editor, root, doc } = fixture();
    editor.update(["a"]);
    root.querySelectorAll("button").find((b) => b.dataset.action === "add")!.click();
    assert.deepEqual(editor.read(), ["a", ""]);
    assert.equal((doc.activeElement as Element).id, textareas(root)[1].id, "new row's textarea is focused");
    // no cap: 50 rows stay editable
    editor.update(Array.from({ length: 50 }, (_, i) => `arg${i}`));
    assert.equal(textareas(root).length, 50);
    assert.deepEqual(editor.read()[49], "arg49");
  });

  it("Remove focuses the next row, else the previous row, else Add", () => {
    const next = fixture();
    next.editor.update(["a", "b", "c"]);
    button(rows(next.root)[0], "remove")!.click();
    assert.deepEqual(next.editor.read(), ["b", "c"]);
    assert.equal((next.doc.activeElement as Element).id, textareas(next.root)[0].id, "next row focused after removing the first");

    const prev = fixture();
    prev.editor.update(["a", "b"]);
    button(rows(prev.root)[1], "remove")!.click();
    assert.deepEqual(prev.editor.read(), ["a"]);
    assert.equal((prev.doc.activeElement as Element).id, textareas(prev.root)[0].id, "previous row focused after removing the last");

    const only = fixture();
    only.editor.update(["a"]);
    button(rows(only.root)[0], "remove")!.click();
    assert.deepEqual(only.editor.read(), []);
    assert.equal(
      (only.doc.activeElement as Element).id,
      only.root.querySelectorAll("button").find((b) => b.dataset.action === "add")!.id,
      "Add button focused after removing the only row",
    );
  });

  it("Move reorders rows and preserves the initiating row's focus", () => {
    const { editor, root, doc } = fixture();
    editor.update(["a", "b", "c"]);
    const firstRow = rows(root)[0];
    firstRow.querySelector(".arg-input")!.focus();
    button(firstRow, "down")!.click();
    assert.deepEqual(editor.read(), ["b", "a", "c"]);
    assert.equal((doc.activeElement as Element).id, textareas(root)[1].id);
    assert.equal(
      (doc.activeElement as Element).value, "a",
      "focus stays on the moved row's textarea",
    );

    const secondRow = rows(root)[1];
    button(secondRow, "up")!.click();
    assert.deepEqual(editor.read(), ["a", "b", "c"]);
    assert.equal((doc.activeElement as Element).value, "a");
  });

  it("update re-syncs keyed rows; dispose removes the editor from its container", () => {
    const { editor, root } = fixture();
    editor.update(["a", "b"]);
    editor.update(["a", "b", "c"]); // append keeps prior keyed rows
    const tas = textareas(root);
    assert.equal(tas.length, 3);
    assert.equal(tas[0].value, "a");
    assert.deepEqual(editor.read(), ["a", "b", "c"]);
    editor.dispose();
    assert.equal(textareas(root).length, 0, "dispose clears mounted nodes");
  });
});

describe("argumentList renderer integration (add-form view)", () => {
  const ARG_TEXTAREAS = (r: ReturnType<typeof renderer>): Element[] =>
    r.root.querySelectorAll(".arg-input");
  const saveClick = (r: ReturnType<typeof renderer>) =>
    r.root.querySelectorAll("button").find((b) => b.dataset.role === "agent-form-save")!.click();
  const submitted = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "agent-form/submit-argv").map((m) => m.values) as unknown[];

  it("save emits the exact literal vector (quotes/spaces/newlines/backslash/Unicode/percent/dash)", () => {
    const r = renderer();
    const args = ['a "b" c', "sp ace", "l1\nl2", "back\\slash", "ünïcode→", "100%", "--flag"];
    r.receive({
      t: "view", view: "add-form",
      literalValues: { name: "ag", displayName: "A", command: "npx", args },
    });
    assert.equal(ARG_TEXTAREAS(r).length, args.length);
    saveClick(r);
    assert.deepEqual(plain(submitted(r)), [{ name: "ag", displayName: "A", command: "npx", args, protocol: "v1" }]);
  });

  it("a click on the caption reaches no button: the caption is no label", () => {
    const r = renderer();
    r.receive({ t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: [] } });
    const caption = r.root.find((e) => e.textContent === "Arguments")!;
    assert.ok(caption.closest("label") === null);
    assert.equal(caption.parentElement!.getAttribute("aria-labelledby"), caption.id);
  });

  it("zero args and one empty arg submit distinctly", () => {
    const zero = renderer();
    zero.receive({ t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: [] } });
    assert.equal(ARG_TEXTAREAS(zero).length, 0);
    saveClick(zero);
    assert.deepEqual(plain((submitted(zero)[0] as { args: string[] }).args), []);

    const one = renderer();
    one.receive({ t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: [""] } });
    assert.equal(ARG_TEXTAREAS(one).length, 1);
    saveClick(one);
    assert.deepEqual(plain((submitted(one)[0] as { args: string[] }).args), [""]);
  });

  it("edit prefill (scalars + prefillArgs) populates rows without a text args editor", () => {
    const r = renderer();
    r.receive({
      t: "view", view: "add-form",
      prefill: { name: "ag", displayName: "D", command: "npx", argsInput: "ignored legacy text" },
      prefillArgs: ["--acp", 'q "x"'],
    });
    assert.equal(r.root.querySelectorAll("input").length, 3, "only name/displayName/command inputs remain");
    assert.deepEqual(ARG_TEXTAREAS(r).map((t) => t.value), ["--acp", 'q "x"']);
    saveClick(r);
    assert.deepEqual(plain((submitted(r)[0] as { args: string[] }).args), ["--acp", 'q "x"'],
      "legacy argsInput text never reaches the submit");
  });

  it("malformed inbound array rejects — explicit error, empty rows, save still works", () => {
    const r = renderer();
    r.receive({
      t: "view", view: "add-form",
      prefillArgs: ["ok", 42] as unknown as string[],
    });
    assert.equal(ARG_TEXTAREAS(r).length, 0);
    assert.match(textOf(r.root), /cannot be shown/i);
    saveClick(r);
    assert.deepEqual(plain((submitted(r)[0] as { args: string[] }).args), []);
  });

  it("failed-save re-push returns focus to the Save button", () => {
    const r = renderer();
    const view = { t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: [] } };
    const save = () => r.root.querySelectorAll("button").find((b) => b.dataset.role === "agent-form-save")!;
    r.receive(view);
    save().focus();
    r.receive({ ...view, errors: { command: "write failed" } });
    assert.equal(r.document.activeElement, save());
  });

  it("failed-save re-push retains the entered vector and focus", () => {
    const r = renderer();
    r.receive({ t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: ["x", "y"] } });
    ARG_TEXTAREAS(r)[1].focus();
    r.receive({
      t: "view", view: "add-form",
      literalValues: { name: "a", displayName: "", command: "c", args: ["x", "y"] },
      errors: { command: "write failed" },
    });
    assert.deepEqual(ARG_TEXTAREAS(r).map((t) => t.value), ["x", "y"], "values keys retained");
    assert.equal((r.document.activeElement as Element).id, ARG_TEXTAREAS(r)[1].id, "focus retained on the row the user was editing");
    assert.deepEqual(
      r.root.querySelectorAll(".arg-row-label").map((l) => l.textContent),
      ["Argument 1", "Argument 2"],
      "row ordinals survive the failed-save re-push",
    );
  });

  it("failed-save re-push retains focus on each scalar input", () => {
    const view = { t: "view", view: "add-form", literalValues: { name: "a", displayName: "D", command: "c", args: [] } };
    for (const index of [0, 1, 2]) {
      const r = renderer();
      r.receive(view);
      const inputs = () => r.root.querySelectorAll("input");
      inputs()[index]!.focus();
      r.receive({ ...view, errors: { command: "write failed" } });
      assert.ok(r.document.activeElement === inputs()[index], `focus retained on scalar input ${index}`);
    }
  });

  it("failed-save re-push restores focus to the argument row by position, not a stale id", () => {
    const r = renderer();
    const view = { t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: ["a", "b", "c"] } };
    r.receive(view);
    r.root.querySelectorAll(".arg-row")[0]!.querySelectorAll("button")
      .find((b) => b.dataset.action === "remove")!.click();
    assert.equal((r.document.activeElement as Element).value, "b");
    r.receive({
      ...view,
      literalValues: { ...view.literalValues, args: ["b", "c"] },
      errors: { command: "write failed" },
    });
    const textareas = ARG_TEXTAREAS(r);
    assert.deepEqual(textareas.map((t) => t.value), ["b", "c"]);
    assert.ok(r.document.activeElement === textareas[0], "focus follows the row position");
  });

  it("duplicate save is disabled with a Saving status after the first click", () => {
    const r = renderer();
    r.receive({ t: "view", view: "add-form", literalValues: { name: "a", displayName: "", command: "c", args: [] } });
    const save = r.root.querySelectorAll("button").find((b) => b.dataset.role === "agent-form-save")!;
    save.click();
    assert.equal(save.disabled, true, "save disabled while the host owns the in-flight write");
    assert.match(save.textContent ?? "", /saving/i);
    saveClick(r); // second click is a no-op on a disabled control
    assert.equal(submitted(r).length, 1);
  });
});
