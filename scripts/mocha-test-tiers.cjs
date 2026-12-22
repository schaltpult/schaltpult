'use strict';
// Mocha root hook: run only tests whose manifest bucket is selected.
// Loaded by config/.mocharc.tiers.json (via config/.mocharc.tiers.cjs, which also limits the
// spec to files holding a selected key); the full test:unit:all run does not use it.
const { readFileSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(process.env.ACP_TIERS_ROOT || path.join(__dirname, '..'));
const MANIFEST = process.env.ACP_TEST_MANIFEST || path.join(ROOT, 'test', 'test-tiers.json');
const BUCKETS = new Set(
  String(process.env.ACP_TEST_BUCKETS || 'P')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));

function sourceFile(file) {
  const marker = path.sep + 'dist-test' + path.sep;
  const i = String(file).lastIndexOf(marker);
  if (i === -1) return String(file);
  return String(file).slice(i + marker.length).replace(/\.js$/, '.ts');
}

function bucketOf(test) {
  const file = sourceFile(test.file || '');
  const title = test.titlePath().filter(Boolean).join(' > ');
  return manifest.tests[file]?.[title];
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
