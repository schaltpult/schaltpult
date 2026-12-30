'use strict';
// Shared base mocha settings for config/.mocharc*.cjs.
// spec/ignore are relative to the repository root (where the npm scripts run).
module.exports = {
  spec: ['dist-test/**/*.test.js'],
  ignore: ['dist-test/test/soak/**'],
  timeout: 10000,
  parallel: true,
  jobs: 4,
  require: ['dist-test/test/support/processGuard.js', 'dist-test/test/support/panelHostHooks.js', 'scripts/mocha-runtime-gate.cjs'],
};
