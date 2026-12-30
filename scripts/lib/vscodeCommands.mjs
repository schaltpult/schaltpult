// VS Code command titles come from package.json so scripts never keep a second
// copy. `palette` is the text the Command Palette shows.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
const commands = new Map(
  pkg.contributes.commands.map(({ command, title, category }) => [command, { title, category }]),
);

/** Title, category and palette text (`<category>: <title>`) of one command id. */
export function vscodeCommand(commandId) {
  const entry = commands.get(commandId);
  if (entry === undefined) throw new Error(`unknown VS Code command: ${commandId}`);
  const { title, category } = entry;
  return { title, category, palette: category === undefined ? title : `${category}: ${title}` };
}
