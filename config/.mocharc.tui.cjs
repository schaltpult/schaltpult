'use strict';
// Terminal client tests only: serial, same timeout and process guard as the unit runs.
const base = require('./mochaBase.cjs');

module.exports = {
  spec: ['dist-test/test/tui*.test.js'],
  timeout: base.timeout,
  require: base.require,
};
