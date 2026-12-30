'use strict';
// Bun defines browser worker globals in every process. workerpool (mocha
// --parallel) checks them before checking for a Node process and then treats a
// forked worker as a browser worker that never speaks IPC. Delete them so the
// worker follows the process branch, as it does on Node.
if (process.versions.bun !== undefined) {
  for (const name of ['self', 'postMessage', 'addEventListener', 'removeEventListener', 'close']) {
    delete globalThis[name];
  }
}
