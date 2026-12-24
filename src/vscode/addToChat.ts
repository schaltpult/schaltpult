// "Add to chat" of the editor, the explorer and the problems of a file: a
// reference goes into the message box of the open chat, below what is there.

import * as vscode from "vscode";
import { linesOf, pathForAgent } from "./editorPlaces.js";
import { filePart, problemPart, selectionPart, type Problem } from "../presentation/messageParts.js";

export const ADD_SELECTION_COMMAND = "schaltpult.addSelectionToChat";
export const ADD_FILES_COMMAND = "schaltpult.addFilesToChat";
export const ADD_PROBLEMS_COMMAND = "schaltpult.addProblemsToChat";

export type AddToChatDeps = {
  /** The directory of the open chat, which the agent reads paths from; undefined without a chat. */
  directory(): string | undefined;
  /** Put the text into the message box and show the chat, or tell why not. */
  add(part: string): void;
  /** There is no chat to add to. */
  noChat(): void;
};

const SEVERITY = ["error", "warning", "information", "hint"] as const;

function problemOf(diagnostic: vscode.Diagnostic): Problem {
  return {
    severity: SEVERITY[diagnostic.severity] ?? "error",
    message: diagnostic.message,
    ...(diagnostic.source === undefined ? {} : { source: diagnostic.source }),
    lines: linesOf(diagnostic.range),
  };
}

/** What the explorer passes: the row under the pointer, and all selected rows. */
function chosenUris(row: unknown, rows: unknown): vscode.Uri[] {
  const isFile = (value: unknown): value is vscode.Uri =>
    typeof value === "object" && value !== null && (value as { scheme?: unknown }).scheme === "file" && typeof (value as { fsPath?: unknown }).fsPath === "string";
  const all = Array.isArray(rows) ? rows.filter(isFile) : [];
  return all.length > 0 ? all : isFile(row) ? [row] : [];
}

export function createAddToChat(deps: AddToChatDeps) {
  function withDirectory(run: (directory: string) => string | undefined): void {
    const directory = deps.directory();
    if (directory === undefined) return deps.noChat();
    const part = run(directory);
    if (part !== undefined) deps.add(part);
  }
  return {
    selection(): void {
      const editor = vscode.window.activeTextEditor;
      if (editor === undefined) return;
      withDirectory(directory => {
        const { document, selection } = editor;
        // An unsaved document has a name only, and the agent cannot read it.
        const name = document.uri.scheme === "file" ? pathForAgent(directory, document.uri.fsPath) : document.uri.path;
        if (selection.isEmpty) return document.uri.scheme === "file" ? filePart([name]) : undefined;
        return selectionPart(name, linesOf(selection), document.getText(selection), document.languageId);
      });
    },
    files(row: unknown, rows: unknown): void {
      const uris = chosenUris(row, rows);
      const files = uris.length > 0 ? uris : chosenUris(vscode.window.activeTextEditor?.document.uri, undefined);
      if (files.length > 0) withDirectory(directory => filePart(files.map(uri => pathForAgent(directory, uri.fsPath))));
    },
    problems(uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]): void {
      withDirectory(directory => problemPart(pathForAgent(directory, uri.fsPath), diagnostics.map(problemOf)));
    },
  };
}

/** Offers "Add to Schaltpult chat" where the editor shows a problem. */
export function createProblemActions(): vscode.CodeActionProvider {
  return {
    provideCodeActions(document, _range, context) {
      if (context.diagnostics.length === 0) return [];
      const title = "Add to Schaltpult chat";
      const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
      action.command = { title, command: ADD_PROBLEMS_COMMAND, arguments: [document.uri, context.diagnostics] };
      return [action];
    },
  };
}
