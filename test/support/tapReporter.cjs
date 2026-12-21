const Mocha = require("mocha");

class TapReporter extends Mocha.reporters.Base {
  constructor(runner, options) {
    super(runner, options);
    let count = 0;
    runner.on("pass", test => console.log(`ok ${++count} ${test.fullTitle()}`));
    runner.on("fail", (test, error) => {
      console.log(`not ok ${++count} ${test.fullTitle()}`);
      for (const line of String(error.stack || error).split("\n")) console.log(`# ${line}`);
    });
    runner.once("end", () => console.log(`1..${count}`));
  }
}
module.exports = TapReporter;
