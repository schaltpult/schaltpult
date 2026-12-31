// pi-tui's Editor has no public cursor setter; place the cursor in it after
// programmatic text changes.

import type { Editor } from "@earendil-works/pi-tui";

type EditorCursorState = { readonly lines: string[]; cursorLine: number; cursorCol: number };

/** Put the editor's cursor at `offset` in its stored text. */
export function placeEditorCursor(editor: Editor, offset: number): void {
  const state = (editor as unknown as { state: EditorCursorState }).state;
  const stored = state.lines.join("\n");
  const at = Math.max(0, Math.min(offset, stored.length));
  const before = stored.slice(0, at);
  const newline = before.lastIndexOf("\n");
  const line = before.split("\n").length - 1;
  const col = at - (newline + 1);
  state.cursorLine = Math.min(line, state.lines.length - 1);
  state.cursorCol = Math.min(col, state.lines[state.cursorLine]?.length ?? 0);
}
