// Terminal client completion rules.
import assert from "node:assert/strict";
import { createCompletion } from "../src/tui/completion.js";

describe("terminal client: completion", () => {
  it("completion lists only directories that a listing has shown", async () => {
    const asked: string[] = [];
    const files: Record<string, { name: string; path: string; kind: "dir" | "file"; symlink: boolean }[]> = {
      "": [{ name: "src", path: "src", kind: "dir", symlink: false }], src: [{ name: "tui", path: "src/tui", kind: "dir", symlink: false }], "src/tui": [{ name: "app.ts", path: "src/tui/app.ts", kind: "file", symlink: false }],
    };
    const completion = createCompletion({ commands: () => [], listFiles: async directory => { asked.push(directory); return files[directory] ?? []; } });
    const complete = (text: string) => completion.getSuggestions([text], 0, text.length, { signal: new AbortController().signal });
    assert.equal(await complete("add @types/node"), null);
    assert.deepEqual(asked, [""]);
    assert.equal((await complete("read @src/tui/ap"))?.items.length, 1);
    assert.deepEqual(asked, ["", "src", "src/tui"]);
  });

  it("a directory completion keeps the following space and the cursor after the path", async () => {
    const completion = createCompletion({
      commands: () => [],
      listFiles: async () => [{ name: "src", kind: "dir", symlink: false }],
    });
    const line = "see @sr now";
    const suggestions = await completion.getSuggestions([line], 0, 7, { signal: new AbortController().signal });
    assert.ok(suggestions);
    const applied = completion.applyCompletion([line], 0, 7, suggestions.items[0]!, suggestions.prefix);
    assert.deepEqual(applied, { lines: ["see @src/ now"], cursorLine: 0, cursorCol: 9 });
  });

  it("offers no command or file whose name would act on the terminal", async () => {
    const evil = "plan\x1b]52;c;eA==\x07";
    const completion = createCompletion({
      commands: () => [{ name: evil, description: "" }, { name: "plain", description: "" }],
      listFiles: async () => [{ name: evil, kind: "file", symlink: false }, { name: "plain.txt", kind: "file", symlink: false }],
    });
    const complete = async (text: string) => (await completion.getSuggestions([text], 0, text.length, { signal: new AbortController().signal }))?.items.map(item => item.value);
    assert.deepEqual(await complete("/pl"), ["/plain"]);
    const files = await complete("@pl");
    assert.equal(files?.length, 1);
    assert.match(files![0]!, /plain\.txt/);
  });
});
