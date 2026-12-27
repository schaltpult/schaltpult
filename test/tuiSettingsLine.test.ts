// The session options line under the message box: values, names and overflow.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { createTheme } from "../src/tui/theme.js";
import { SettingsLine, type Setting } from "../src/tui/views/settingsLine.js";

describe("terminal settings line", () => {
  const setting = (id: string, name: string, value: string, changing = false): Setting => ({ id, name, value, changing });
  const click = (line: SettingsLine, x: number): void => {
    line.handleMouse({ x, y: 0, type: "click", button: "left", width: 80, height: 1 } as TuiMouseEvent);
  };
  const columnOf = (text: string, part: string): number => visibleWidth(text.slice(0, text.indexOf(part)));
  const setup = (settings: readonly Setting[]) => {
    const opened: string[] = [];
    const all: number[] = [];
    const line = new SettingsLine(createTheme({}), () => settings, id => opened.push(id), () => all.push(1));
    return { line, opened, all };
  };

  it("shows every setting with its name and opens the clicked one", () => {
    const { line, opened, all } = setup([setting("mode", "Mode", "Agent"), setting("model", "Model", "Sonnet", true)]);
    const text = stripVTControlCharacters(line.render(80)[0]!);
    assert.equal(text, "Mode: Agent ▴   Model: Sonnet ▴");
    click(line, text.indexOf("Agent"));
    click(line, text.indexOf("Sonnet"));
    assert.deepEqual(opened, ["mode", "model"]);
    assert.deepEqual(all, []);
  });

  it("drops the names when they do not fit, keeping every setting", () => {
    const { line, opened, all } = setup([setting("mode", "Mode", "Agent"), setting("model", "Model", "Sonnet")]);
    const rendered = line.render(24)[0]!;
    const text = stripVTControlCharacters(rendered);
    assert.equal(text, "Agent ▴   Sonnet ▴");
    assert.ok(visibleWidth(rendered) <= 24);
    click(line, text.indexOf("Sonnet"));
    assert.deepEqual(opened, ["model"]);
    assert.deepEqual(all, []);
  });

  it("replaces what does not fit with one clickable count of the rest", () => {
    const settings = [
      setting("mode", "Mode", "Agent"),
      setting("model", "Model", "Sonnet"),
      setting("thought", "Thought", "High"),
      setting("other", "Other", "X"),
    ];
    const { line, opened, all } = setup(settings);
    const rendered = line.render(20)[0]!;
    const text = stripVTControlCharacters(rendered);
    assert.equal(text, "Agent ▴   +3 more ▴");
    assert.ok(visibleWidth(rendered) <= 20);
    click(line, text.indexOf("Agent"));
    assert.deepEqual(opened, ["mode"]);
    assert.deepEqual(all, []);
    click(line, text.indexOf("+3 more"));
    assert.deepEqual(opened, ["mode"]);
    assert.deepEqual(all, [1]);
  });

  it("counts wide characters when it decides what fits", () => {
    const settings = [setting("a", "A", "模型一"), setting("b", "B", "模型二"), setting("c", "C", "模型三")];
    const { line, all } = setup(settings);
    const rendered = line.render(20)[0]!;
    const text = stripVTControlCharacters(rendered);
    assert.equal(text, "模型一 ▴   +2 more ▴");
    assert.equal(visibleWidth(rendered), 20);
    click(line, columnOf(text, "+2 more"));
    assert.deepEqual(all, [1]);
  });

  it("truncates with an ellipsis when even the count does not fit", () => {
    const { line } = setup([setting("mode", "Mode", "Agent"), setting("model", "Model", "Sonnet")]);
    const rendered = line.render(5)[0]!;
    assert.equal(stripVTControlCharacters(rendered), "Ag...");
    assert.equal(visibleWidth(rendered), 5);
  });

  it("draws nothing without settings", () => {
    const { line, opened, all } = setup([]);
    assert.deepEqual(line.render(80), []);
    click(line, 0);
    assert.deepEqual(opened, []);
    assert.deepEqual(all, []);
  });
});
