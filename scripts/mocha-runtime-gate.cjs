'use strict';
// Static source-analysis suites parse TypeScript through `typescript/sync`,
// which needs Node's pipe handles (`stdout._handle.fd`); Bun does not expose
// them. The Node runs cover those suites, so they stay pending on Bun.
const { toSourceFile } = require('./lib/mochaPaths.cjs');

const NODE_ONLY_FILES = new Set([
  'test/authCard.test.ts',
  'test/browserDependency.test.ts',
  'test/byteOwnership.test.ts',
  'test/commandLiteralCopy.test.ts',
  'test/messageGuards.test.ts',
  'test/resetAllFileList.test.ts',
  'test/standaloneBoundary.test.ts',
  'test/protocolEntrypoints.test.ts',
  'test/supportHelpers.test.ts',
  'test/webview/csp.test.ts',
]);

function walk(suite, visit) {
  for (const test of suite.tests) visit(test);
  for (const child of suite.suites) walk(child, visit);
}

exports.mochaHooks = {
  beforeAll() {
    if (typeof Bun === 'undefined') return;
    walk(this.test.parent, (test) => {
      if (typeof test.file === 'string' && NODE_ONLY_FILES.has(toSourceFile(test.file))) test.pending = true;
    });
  },
};
