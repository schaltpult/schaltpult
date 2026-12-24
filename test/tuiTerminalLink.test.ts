import assert from "node:assert/strict";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { linksInEveryTerminal, terminalLink } from "../src/tui/terminalLink.js";

describe("terminal client links", () => {
  const before = getCapabilities();
  afterEach(() => setCapabilities(before));

  it("links http addresses only, without anything a terminal would act on", () => {
    linksInEveryTerminal({});
    assert.equal(terminalLink("x", "https://a.example/b"), "\x1b]8;;https://a.example/b\x1b\\x\x1b]8;;\x1b\\");
    for (const address of ["javascript:alert(1)", "file:///etc/passwd", "no address"]) assert.equal(terminalLink("x", address), "x");
    const hostile = terminalLink("x", "https://a.example/\x1b\\\x1b]52;c;aGk=\x07\u009b2J#\x07\u202e");
    assert.doesNotMatch(hostile.slice("\x1b]8;;".length, hostile.indexOf("\x1b\\x")), /[\x00-\x1f\x7f-\uffff]/);
  });

  it("sends none when the user turned them off", () => {
    linksInEveryTerminal({ PI_HYPERLINKS: "0" });
    assert.equal(terminalLink("x", "https://a.example/"), "x");
  });
});
