// UI refresh stage 7.3: the palette's matcher and ranker. Titles outrank
// secondary text; within a field the score rewards contiguity, word starts and
// an early first match, and the provider order breaks every tie.

import assert from "node:assert/strict";
import { join } from "node:path";
import { fuzzyMatch, rankEntries, type PaletteEntry } from "../src/webapp/commandPalette.js";
import { findAll, loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

const entry = (id: string, title: string, detail?: string, keywords?: string): PaletteEntry => ({
  id,
  kind: "conversation",
  title,
  ...(detail === undefined ? {} : { detail }),
  ...(keywords === undefined ? {} : { keywords }),
});

describe("palette fuzzy matching (UI refresh stage 7)", () => {
  it("matches a case-insensitive subsequence and reports the positions", () => {
    const match = fuzzyMatch("fil", "Files");
    assert.notEqual(match, null);
    assert.deepEqual(match!.positions, [0, 1, 2]);
    assert.notEqual(fuzzyMatch("FILES", "files"), null);
  });

  it("returns null when a query character is absent or out of order", () => {
    assert.equal(fuzzyMatch("z", "Files"), null);
    assert.equal(fuzzyMatch("slif", "files"), null);
  });

  it("treats an empty query as a match with no positions", () => {
    assert.deepEqual(fuzzyMatch("   ", "Files"), { score: 0, positions: [] });
  });

  it("ranks a contiguous word-start match above a scattered one", () => {
    const contiguous = fuzzyMatch("proj", "project")!;
    const scattered = fuzzyMatch("proj", "p r o j")!;
    assert.ok(contiguous.score > scattered.score, `${contiguous.score} > ${scattered.score}`);
    const wordStart = fuzzyMatch("fil", "Files")!;
    const midWord = fuzzyMatch("fil", "Profiles")!;
    assert.ok(wordStart.score > midWord.score, `${wordStart.score} > ${midWord.score}`);
  });

  it("rejects scattered matches whose runs do not start at word boundaries", () => {
    assert.equal(fuzzyMatch("theme", "New conversation with Demo Agent"), null);
    assert.equal(fuzzyMatch("tme", "Theme: Tokyo Night"), null);
  });

  it("accepts acronym-style matches whose runs start at word boundaries", () => {
    const acronym = fuzzyMatch("nc", "New conversation");
    assert.notEqual(acronym, null);
    assert.deepEqual(acronym!.positions, [0, 4]);
    assert.notEqual(fuzzyMatch("tn", "Tokyo Night"), null);
    assert.notEqual(fuzzyMatch("tn", "Train Night"), null);
    assert.notEqual(fuzzyMatch("tokyo", "Theme: Tokyo Night"), null);
  });

  it("covers both halves of a surrogate pair in the reported positions", () => {
    const contiguous = fuzzyMatch("🚀", "🚀 deploy");
    assert.notEqual(contiguous, null);
    assert.deepEqual(contiguous!.positions, [0, 1]);
    const acronym = fuzzyMatch("🚀d", "🚀 deploy");
    assert.notEqual(acronym, null);
    assert.deepEqual(acronym!.positions, [0, 1, 3]);
  });

  it("reports positions in the original string when lower-casing expands characters", () => {
    const match = fuzzyMatch("ist", "İstanbul");
    assert.notEqual(match, null);
    assert.deepEqual(match!.positions, [0, 1, 2]);
    const later = fuzzyMatch("st", "İİstanbul");
    assert.notEqual(later, null);
    assert.deepEqual(later!.positions, [2, 3], "several expanding characters before the match shift it back");
  });
});

describe("palette ranking (UI refresh stage 7)", () => {
  it("keeps the provider order for an empty query", () => {
    const entries = [entry("a", "Files"), entry("b", "Settings"), entry("c", "Diagnostics")];
    assert.deepEqual(rankEntries(entries, "").map(match => match.entry.id), ["a", "b", "c"]);
  });

  it("puts every title match above a secondary-only match", () => {
    const entries = [
      entry("detail", "Open the settings drawer", "files"),
      entry("title", "Files"),
    ];
    const ranked = rankEntries(entries, "files");
    assert.deepEqual(ranked.map(match => match.entry.id), ["title", "detail"]);
    assert.deepEqual(ranked.map(match => match.tier), [0, 1]);
  });

  it("matches the detail and the keywords only within the secondary tier", () => {
    const entries = [entry("keywords", "Settings", undefined, "preferences"), entry("detail", "Theme: Latte", "appearance")];
    const ranked = rankEntries(entries, "appearance");
    assert.deepEqual(ranked.map(match => match.entry.id), ["detail"]);
    assert.equal(ranked[0]!.field, "detail");
    const keyword = rankEntries(entries, "preferences");
    assert.deepEqual(keyword.map(match => match.entry.id), ["keywords"]);
    // A keyword hit is never highlighted: its positions index unshown text.
    assert.equal(keyword[0]!.field, "keywords");
  });

  it("orders by score, then by provider order, and drops non-matches", () => {
    const entries = [
      entry("scattered", "p-r-o-j-e-c-t"),
      entry("first", "Project list"),
      entry("second", "Project files"),
      entry("none", "Settings"),
    ];
    const ranked = rankEntries(entries, "project");
    assert.deepEqual(ranked.map(match => match.entry.id), ["first", "second", "scattered"]);
    assert.equal(ranked.some(match => match.entry.id === "none"), false);
  });

  it("hides the category chip when the title already starts with that category", () => {
    const ctx = minimalContext();
    const module = loadWebviewModule(
      ctx.context,
      join(__dirname, "..", "src", "webapp", "commandPalette.js"),
    ) as {
      createCommandPalette(options: {
        entries: () => readonly PaletteEntry[];
        onActivate: (entry: PaletteEntry) => void;
        onRequestClose: () => void;
      }): { element: Element; open(): void; close(restoreFocus?: boolean): void };
    };
    const entries: PaletteEntry[] = [
      { id: "theme:tokyo-night", kind: "theme", title: "Theme: Tokyo Night" },
      { id: "panel:settings", kind: "panel", title: "Settings" },
    ];
    const palette = module.createCommandPalette({
      entries: () => entries,
      onActivate: () => {},
      onRequestClose: () => {},
    });
    palette.open();
    const options = findAll(palette.element, "palette-option");
    assert.equal(options.length, 2);
    assert.equal(findAll(options[0]!, "palette-kind").length, 0, "Theme: … carries no Theme chip");
    assert.equal(findAll(options[1]!, "palette-kind")[0]?.textContent, "Panel");
    palette.close(false);
  });

  it("highlights a whole astral character in one mark", () => {
    const ctx = minimalContext();
    const module = loadWebviewModule(
      ctx.context,
      join(__dirname, "..", "src", "webapp", "commandPalette.js"),
    ) as {
      createCommandPalette(options: {
        entries: () => readonly PaletteEntry[];
        onActivate: (entry: PaletteEntry) => void;
        onRequestClose: () => void;
      }): { element: Element; open(): void; close(restoreFocus?: boolean): void };
    };
    const palette = module.createCommandPalette({
      entries: () => [{ id: "theme:rocket", kind: "theme", title: "🚀 deploy" }],
      onActivate: () => {},
      onRequestClose: () => {},
    });
    palette.open();
    const input = ctx.document.body.find((el) => el.id === "palette-input")!;
    input.value = "🚀";
    input.dispatch("input");
    const option = findAll(palette.element, "palette-option")[0]!;
    const title = findAll(option, "palette-title")[0]!;
    const marks = title.querySelectorAll("mark");
    assert.equal(marks.length, 1);
    assert.equal(marks[0]!.textContent, "🚀", "both surrogate halves stay inside the mark");
    palette.close(false);
  });

  it("highlights the original characters when lower-casing expands them", () => {
    const ctx = minimalContext();
    const module = loadWebviewModule(
      ctx.context,
      join(__dirname, "..", "src", "webapp", "commandPalette.js"),
    ) as {
      createCommandPalette(options: {
        entries: () => readonly PaletteEntry[];
        onActivate: (entry: PaletteEntry) => void;
        onRequestClose: () => void;
      }): { element: Element; open(): void; close(restoreFocus?: boolean): void };
    };
    const palette = module.createCommandPalette({
      entries: () => [{ id: "conversation:ist", kind: "conversation", title: "İstanbul" }],
      onActivate: () => {},
      onRequestClose: () => {},
    });
    palette.open();
    const input = ctx.document.body.find((el) => el.id === "palette-input")!;
    input.value = "st";
    input.dispatch("input");
    const title = findAll(findAll(palette.element, "palette-option")[0]!, "palette-title")[0]!;
    const marks = title.querySelectorAll("mark");
    assert.equal(marks.length, 1);
    assert.equal(marks[0]!.textContent, "st");
    palette.close(false);
  });
});
