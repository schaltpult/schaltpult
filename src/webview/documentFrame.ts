// Document frame for the native (non-standalone) webview stylesheets:
// fills the VS Code webview viewport and drops the host's default body gutter,
// so the list (not the document) owns scrolling. Not used by the standalone
// webapp, which composes the scoped RULES.

export const DOCUMENT_FRAME_RESET = `
html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
#app { height: 100%; }
`;
