// `--add-public-origin` and `--remove-public-origin`: changes the addresses in
// auth.json and keeps the username, the password and everything else.

import { readAuthFile, validatePublicOrigins, writeAuthFile } from "./authFile.js";

export type PublicOriginEdit = {
  readonly path: string;
  readonly add: readonly string[];
  readonly remove: readonly string[];
  readonly output?: NodeJS.WritableStream;
};

export async function editPublicOrigins({ path, add, remove, output = process.stdout }: PublicOriginEdit): Promise<void> {
  const adding = add.length === 0 ? [] : validatePublicOrigins(add, "--add-public-origin");
  const removing = remove.length === 0 ? [] : validatePublicOrigins(remove, "--remove-public-origin");
  const both = adding.find(origin => removing.includes(origin));
  if (both !== undefined) throw new Error(`Add ${both} or remove it, not both.`);
  const { publicOrigins: before = [], ...rest } = await readAuthFile(path);
  const missing = removing.find(origin => !before.includes(origin));
  if (missing !== undefined) throw new Error(`${missing} is not saved in ${path}. Saved: ${before.join(", ") || "none"}.`);
  const after = [...new Set([...before.filter(origin => !removing.includes(origin)), ...adding])];
  await writeAuthFile(path, { ...rest, ...(after.length === 0 ? {} : { publicOrigins: after }) });
  output.write(`Wrote ${path}\n`);
  output.write(after.length === 0 ? "No public address is saved.\n" : `Public addresses:\n${after.map(origin => `  ${origin}\n`).join("")}`);
  output.write("This takes effect on the next server start.\n");
}
