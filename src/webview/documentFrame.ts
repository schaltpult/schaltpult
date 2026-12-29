// Document frame for the native (non-standalone) webview stylesheets:
// fills the VS Code webview viewport and drops the host's default body gutter,
// so the list (not the document) owns scrolling. Not used by the standalone
// webapp, which composes the scoped RULES.

import documentFrame from "./documentFrame.css";

export const DOCUMENT_FRAME_RESET = `
${documentFrame}`;
