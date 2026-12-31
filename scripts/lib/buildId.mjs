// Names one state of the sources, so that a client and a server can tell whether
// they come from the same build. Unchanged sources give the same id again.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Everything a bundle is made of: the sources and the locked dependencies. */
export function sourceBuildId(root) {
  const files = readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .sort();
  const hash = createHash("sha256");
  for (const file of [join(root, "package.json"), join(root, "package-lock.json"), ...files]) {
    const bytes = readFileSync(file);
    hash.update(`${file.slice(root.length).replaceAll("\\", "/")}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest("hex").slice(0, 16);
}
