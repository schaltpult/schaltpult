# Removed tests

Files here were removed from the active suite. The directory mirrors `test/` without the `test/` prefix.
Restore by moving a file back to `test/<path>` (relative imports in the file assume the original location).
Run `node scripts/test-tiers.mjs manifest` after moving files in or out.
