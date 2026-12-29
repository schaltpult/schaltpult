'use strict';
// Tier-filtered mocha config: base settings from config/mochaBase.cjs plus a
// spec list holding only the files with a test in a selected bucket
// (ACP_TEST_BUCKETS, default P). A file the manifest does not know is always
// loaded, so a new unclassified file still runs and scripts/mocha-test-tiers.cjs
// reports it.
// Loading only these files is what makes a small bucket fast: every loaded
// file costs its import and its suite-level before()/after() hooks even when
// all of its tests are marked pending.
const { globSync } = require('node:fs');
const path = require('node:path');
const base = require('./mochaBase.cjs');
const { repoRoot, toSourceFile, loadManifest, selectedBuckets } = require('../scripts/lib/mochaPaths.cjs');

const ROOT = repoRoot();
const manifest = loadManifest(ROOT).tests;
const buckets = new Set(selectedBuckets());

// Same set as base.spec minus base.ignore, as absolute paths so ACP_TIERS_ROOT
// works when mocha runs from another directory.
const all = globSync(base.spec, { cwd: ROOT, exclude: base.ignore })
  .map((file) => path.resolve(ROOT, file))
  .sort();
const spec = all.filter((file) => {
  const tests = manifest[toSourceFile(file)];
  return tests === undefined || Object.values(tests).some((bucket) => buckets.has(bucket));
});

module.exports = {
  ...base,
  spec,
  require: [...base.require.map((mod) => path.resolve(ROOT, mod)), path.join(__dirname, '..', 'scripts', 'mocha-test-tiers.cjs')],
};
