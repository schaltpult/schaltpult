// The shared settings panel section shell: id, aria-labelledby, heading and
// optional key list, with each variant's class names preserved.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Section = { section: Element; heading: Element; list: Element };
type Module = {
  settingsSection(id: string, headingText: string, options?: {
    sectionClass?: string;
    headingClass?: string;
    list?: boolean;
  }): Section;
};

function load(): Module {
  const env = minimalContext();
  return loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "settingsSection.js"),
  ) as Module;
}

describe("settings section helper", () => {
  it("builds the settings key-list section by default", () => {
    const { section, heading, list } = load().settingsSection("settings-permissions", "Permissions");
    assert.equal(section.tag, "section");
    assert.equal(section.id, "settings-permissions");
    assert.equal(section.getAttribute("aria-labelledby"), "settings-permissions-heading");
    assert.equal(section.className, "");
    assert.deepEqual(section.children, [heading, list]);
    assert.equal(heading.tag, "h3");
    assert.equal(heading.id, "settings-permissions-heading");
    assert.equal(heading.className, "settings-section-heading");
    assert.equal(heading.textContent, "Permissions");
    assert.equal(list.tag, "ul");
    assert.equal(list.className, "settings-keys");
  });

  it("keeps the panel variant's own classes and lets the caller order its content", () => {
    const { section, heading, list } = load().settingsSection("appearance-panel", "Appearance", {
      headingClass: "",
      list: false,
    });
    assert.equal(section.className, "");
    assert.deepEqual(section.children, [heading]);
    assert.equal(heading.className, "");
    assert.equal(list.className, "settings-keys");
    assert.equal(list.parent, undefined);
  });

  it("allows an extra section class for the permission-rules section", () => {
    const { section, heading, list } = load().settingsSection("settings-permission-rules", "Always allow", {
      sectionClass: "settings-section",
      list: false,
    });
    assert.equal(section.className, "settings-section");
    assert.equal(heading.className, "settings-section-heading");
    const about = new Element("p");
    section.append(about, list);
    assert.deepEqual(section.children, [heading, about, list]);
  });
});
