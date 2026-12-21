// Renderer signals the VSIX host consumes in-process: the schaltpult.popupOpen and
// overview local-UI context keys and the host-mirrored composer height. The
// browser shell consumes each one locally (browser storage for the last);
// forwarding them would only draw the server's "unsupported command" refusal.
// The host-persisted display modes (`ui/display-mode`) are intercepted earlier,
// by the command bridge's own branch, because the shell also pushes the new
// defaults back to the mount.

const SHELL_LOCAL_COMMANDS: ReadonlySet<string> = new Set([
  "chat/popup-state",
  "chat/open-inactivity-settings",
  "overview/local-ui",
  "ui/composer-height",
  // The browser resolves a stored tool/card location from the page's own
  // records and opens the Files panel; the VS Code host keeps native opens.
  "tool/open-location",
]);

/** The browser shell consumes the command itself; never forward it to the server. */
export function isShellLocalCommand(command: unknown): boolean {
  return typeof command === "string" && SHELL_LOCAL_COMMANDS.has(command);
}
