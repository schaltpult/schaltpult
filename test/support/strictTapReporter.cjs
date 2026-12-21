// 21-01: minimal STRICT-TAP mocha reporter for the TDD RED-evidence gate —
// mocha's built-in "tap" reporter emits non-TAP diagnostic text that the
// gsd red-evidence classifier rejects. Emits only version, plan and assert
// lines (test names verbatim); no diagnostics are invented or dropped.

"use strict";

class StrictTapReporter {
  constructor(runner) {
    this.lines = [];
    this.index = 0;
    runner.on("pass", (test) => this.record(test, true));
    runner.on("fail", (test) => this.record(test, false));
    runner.on("end", () => {
      process.stdout.write(`TAP version 13\n1..${this.index}\n`);
      for (const line of this.lines) process.stdout.write(line);
    });
  }

  record(test, ok) {
    this.index += 1;
    const name = (test.fullTitle ? test.fullTitle() : String(test.title)).replace(/#/g, "");
    this.lines.push(`${ok ? "ok" : "not ok"} ${this.index} ${name}\n`);
  }
}

module.exports = StrictTapReporter;
