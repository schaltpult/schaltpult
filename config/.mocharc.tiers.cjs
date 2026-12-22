'use strict';
// Tier-filtered mocha config: .mocharc.tiers.json plus a spec list that holds
// only the files with a test in a selected bucket (ACP_TEST_BUCKETS, default P).
// A file the manifest does not know is always loaded, so a new unclassified
// file still runs and scripts/mocha-test-tiers.cjs reports it.
// Loading only these files is what makes a small bucket fast: every loaded
// file costs its import and its suite-level before()/after() hooks even when
// all of its tests are marked pending.
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const base = JSON.parse(readFileSync(path.join(__dirname, '.mocharc.tiers.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(
  process.env.ACP_TEST_MANIFEST || path.join(ROOT, 'test', 'test-tiers.json'), 'utf8')).tests;
const buckets = new Set(String(process.env.ACP_TEST_BUCKETS || 'P').split(',').map((s) => s.trim()).filter(Boolean));

// Same set as base.spec ("dist-test/**/*.test.js") minus base.ignore ("dist-test/test/soak/**").
const all = readdirSync(path.join(ROOT, 'dist-test'), { recursive: true })
  .map((f) => 'dist-test/' + String(f).split(path.sep).join('/'))
  .filter((f) => f.endsWith('.test.js') && !f.startsWith('dist-test/test/soak/'))
  .sort();
const spec = all.filter((file) => {
  const source = file.replace(/^dist-test\//, '').replace(/\.js$/, '.ts');
  const tests = manifest[source];
  return tests === undefined || Object.values(tests).some((bucket) => buckets.has(bucket));
});

module.exports = { ...base, spec };
