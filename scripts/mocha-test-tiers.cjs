'use strict';
// Mocha root hook: run only tests whose manifest bucket is selected.
// Loaded by config/.mocharc.tiers.cjs (which also limits the spec to files
// holding a selected key); the full test:unit:all run does not use it.
const { repoRoot, toSourceFile, loadManifest, selectedBuckets } = require('./lib/mochaPaths.cjs');

const manifest = loadManifest(repoRoot()).tests;
const BUCKETS = new Set(selectedBuckets());

function bucketOf(test) {
  const file = toSourceFile(test.file || '');
  const title = test.titlePath().filter(Boolean).join(' > ');
  return manifest[file]?.[title];
}

function walk(suite, visit) {
  for (const test of suite.tests) visit(test);
  for (const child of suite.suites) walk(child, visit);
}

exports.mochaHooks = {
  beforeAll() {
    const root = this.test.parent;
    walk(root, (test) => {
      const bucket = bucketOf(test);
      if (bucket !== undefined && BUCKETS.has(bucket)) return;
      if (bucket === undefined) {
        process.stderr.write('[test-tiers] unclassified test treated as E: ' + (test.file || '?') + ' | ' + test.titlePath().join(' > ') + '\n');
      }
      test.pending = true;
    });
  },
};
