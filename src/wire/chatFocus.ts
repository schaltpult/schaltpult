// Keyboard focus of the VS Code chat webview. The bootstrap reports it so the host can
// scope the Escape keybinding to the chat, wherever it lives: VS Code has no context key
// that is true only while a webview (sidebar view or editor tab) holds focus. Neutral:
// no DOM, no vscode, no node imports.

export const CHAT_FOCUS_COMMAND = "webview/focus";
