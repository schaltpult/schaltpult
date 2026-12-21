// Working-directory resolution. VS Code's own primitives
// only — no custom picker UI. Injected `ui` shim keeps this host-free/testable.

export type UriLike = { fsPath: string };
export type WorkspaceFolderLike = { uri: UriLike };

/** The two VS Code window primitives the path policy allows. */
export type WorkingDirUi = {
  showWorkspaceFolderPick(): Promise<WorkspaceFolderLike | undefined>;
  showOpenDialog(options: {
    canSelectFolders: boolean;
    canSelectFiles: boolean;
    canSelectMany: boolean;
  }): Promise<UriLike[] | undefined>;
};

export type WorkingDirInput = {
  /** Highest precedence: an explicitly chosen directory. */
  explicit?: string;
  /** `schaltpult.defaultWorkingDirectory` setting value. */
  config?: { defaultWorkingDirectory?: string };
  /** `workspace.workspaceFolders` (undefined when no workspace is open). */
  workspaceFolders?: readonly WorkspaceFolderLike[] | undefined;
};

export type WorkingDirResult = { dir: string } | { aborted: true };

/**
 * Precedence: explicit dir → non-empty `schaltpult.defaultWorkingDirectory` →
 * sole workspace folder → multi-root picker → native open dialog.
 * The user cancelling any dialog/picker aborts chat creation: `{ aborted: true }`.
 * A picked directory may lie outside (or symlink outside) the workspace — it is
 * used as the fixed absolute chat cwd as given (path policy lives elsewhere).
 */
export async function resolveWorkingDir(input: WorkingDirInput, ui: WorkingDirUi): Promise<WorkingDirResult> {
  if (input.explicit !== undefined && input.explicit.length > 0) {
    return { dir: input.explicit };
  }

  const configured = input.config?.defaultWorkingDirectory;
  if (typeof configured === "string" && configured.length > 0) {
    return { dir: configured };
  }

  const folders = input.workspaceFolders ?? [];
  if (folders.length === 1) {
    return { dir: folders[0].uri.fsPath };
  }

  if (folders.length > 1) {
    const picked = await ui.showWorkspaceFolderPick();
    return picked ? { dir: picked.uri.fsPath } : { aborted: true };
  }

  const chosen = await ui.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
  });
  const first = chosen?.[0];
  return first ? { dir: first.fsPath } : { aborted: true };
}
