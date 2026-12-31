'use strict';
// The unit tests of what runs on Bun: the standalone server, the terminal
// client, the client core and the process and transport code below them. The VS
// Code extension and the web views never run on Bun; the Node runs cover them.
const base = require('./mochaBase.cjs');

const NAMES = [
  'server*', 'tui*', 'client*', 'ws*',
  'authController', 'authFile', 'authFlow.e2e', 'gitView', 'httpProbe', 'passwordLogin',
  'localServer', 'restartWrapper', 'runtimeLabel', 'stateDirLock',
  'echoAgent', 'launchStartId', 'pids', 'process*', 'spawn*', 'stderrLifecycle',
];

module.exports = { ...base, spec: NAMES.map((name) => `dist-test/test/${name}.test.js`) };
