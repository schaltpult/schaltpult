'use strict';
// Shared mocha path helpers: the repository root (ACP_TIERS_ROOT aware), the
// manifest location, selected buckets and the dist-test -> source mapping.
const path = require('node:path');

const MANIFEST_FILE = 'test/test-tiers.json';

// ACP_TIERS_ROOT lets a caller point the tier tooling at another checkout.
function repoRoot(env = process.env) {
  return env.ACP_TIERS_ROOT ? path.resolve(env.ACP_TIERS_ROOT) : path.resolve(__dirname, '..', '..');
}

function manifestPath(root, env = process.env) {
  return env.ACP_TEST_MANIFEST || path.join(root, MANIFEST_FILE);
}

function selectedBuckets(env = process.env) {
  return String(env.ACP_TEST_BUCKETS || 'P')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// Map a compiled path (absolute or relative, posix or native) back to its
// source path, always as a root-relative posix path.
function toSourceFile(file) {
  const s = String(file).split(path.sep).join('/');
  const marker = '/dist-test/';
  const i = s.lastIndexOf(marker);
  if (i !== -1) return s.slice(i + marker.length).replace(/\.js$/, '.ts');
  if (s.startsWith('dist-test/')) return s.slice('dist-test/'.length).replace(/\.js$/, '.ts');
  return s;
}

function loadManifest(root, env = process.env) {
  return JSON.parse(require('node:fs').readFileSync(manifestPath(root, env), 'utf8'));
}

module.exports = { MANIFEST_FILE, repoRoot, manifestPath, selectedBuckets, toSourceFile, loadManifest };
