'use strict';
// Soak suite: serial, long timeout, same process guard as the unit runs.
const base = require('./mochaBase.cjs');

module.exports = {
  spec: ['dist-test/test/soak/**/*.soak.test.js'],
  timeout: 300000,
  require: base.require,
};
