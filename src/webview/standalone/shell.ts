// Standalone shell layers: page frame, shell regions and the refreshed chrome.
// Split from standaloneStyles.ts, which composes the sheet.

/** Shell-owned surfaces (outside `.chat-mount`): launcher, diagnostics, and
 * the stopped-work section. Keyboard targets meet the 24px minimum. */
export const STANDALONE_SHELL_STYLES = `
  body { min-height: 100vh; }
  #app { display: flex; flex-direction: column; min-height: 80vh; }
  #project-form { display: flex; flex-wrap: wrap; gap: var(--acp-2); align-items: center; margin: var(--acp-2) 0; }
  #directory { flex: 1 1 320px; }
  /* #select-project / #files-toggle / #projects-toggle / #stop-chat / #new-conversation / #duplicate-tab /
     #attention / #shell-drawer-close: STANDALONE_COMPONENTS. */
  /* 48-19 (UI-SPEC §4/§9.1): the action's one label line never wraps.
     R2-8 (F22): the icon, tooltip and accessible name carry the action; the
     refreshed head adds the visible label where it has room. */
  #duplicate-tab { white-space: nowrap; }
  #duplicate-tab .duplicate-label { display: none; }
  #project-message[data-result="refused"], #stop-ended { color: var(--vscode-inputValidation-errorBorder); }
  #directory:disabled, #select-project:disabled { opacity: .6; cursor: not-allowed; }
  /* 45-09 (G-45-2): the drawer declares its own body tier so host-projected
     copy renders at the UI-SPEC 14px/1.5 instead of the UA 16px/normal. */
  #diagnostics { font-size: var(--vscode-font-size); line-height: 1.5; overflow-y: auto; border-radius: var(--acp-radius-md); background: var(--vscode-editorWidget-background); }
  #diagnostics ul, [data-role="report-body"] ul { margin: var(--acp-1) 0; padding-inline-start: var(--acp-5); }
  #diagnostics li { overflow-wrap: anywhere; }
  /* 45-09 (G-45-2): monospace belongs to wire-shaped line tiers only; every
     other drawer row inherits the body or label tier. */
  [data-role="diagnostic-line"], [data-role="traffic-entry"], [data-role="report-path-entry"], [data-role="report-launch-shape"] { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-ui-font-size2); line-height: 1.5; }
  #diagnostics section { margin-top: var(--acp-4); }
  #diagnostics section > h2 { margin: 0 0 var(--acp-2); font-size: var(--vscode-ui-font-size1); font-weight: 600; line-height: 1.3; }
  /* The attribution is a label tier above its event line, not part of it. */
  [data-role="diagnostic-attribution"] { display: block; font-family: var(--vscode-font-family); font-size: var(--vscode-ui-font-size2); line-height: 1.4; color: var(--vscode-descriptionForeground); margin-bottom: var(--acp-1); }
  [data-role="traffic-warning"] { margin: var(--acp-2) 0; padding: var(--acp-1) var(--acp-2); border-left: 3px solid var(--vscode-list-warningForeground); color: var(--vscode-list-warningForeground); }
  [data-role="traffic-status"] { margin: 0 0 var(--acp-2); }
  [data-role="traffic-status"][data-result="refused"], [data-role="traffic-status"][data-result="unavailable"] { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="traffic-dropped"] { margin: 0 0 var(--acp-2); color: var(--vscode-list-warningForeground); }
  [data-role="traffic-toggle"], [data-role="traffic-clear"] { margin: 0 var(--acp-2) var(--acp-2) 0; }
  [data-role="traffic-toggle"]:disabled, [data-role="report-read"]:disabled { cursor: default; opacity: 0.6; }
  [data-role="traffic-confirm"] { margin: var(--acp-2) 0; padding: var(--acp-2) var(--acp-3); border: 1px solid var(--vscode-inputValidation-warningBorder); border-radius: var(--acp-radius-md); }
  [data-role="traffic-confirm"] button { margin: var(--acp-1) var(--acp-2) 0 0; }
  [data-role="traffic-empty"] p { margin: var(--acp-1) 0; }
  [data-role="traffic-list"] { max-height: 320px; overflow-y: auto; }
  [data-role="report-intro"] { margin: 0 0 var(--acp-2); }
  [data-role="report-controls"] { display: flex; flex-wrap: wrap; gap: var(--acp-2); margin: 0 0 var(--acp-2); }
  [data-role="report-status"] { margin: 0 0 var(--acp-2); }
  [data-role="report-status"][data-result="failed"] { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="report-body"] { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); line-height: 1.5; overflow-wrap: anywhere; }
  [data-role="report-body"] p { margin: var(--acp-1) 0; }
  [data-role="report-body"] li { overflow-wrap: anywhere; }
  [data-role="report-refused"] { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="report-path-list"] { max-height: 200px; overflow-y: auto; }
  #stop-decision button, #stopped-work button { min-height: 28px; margin: var(--acp-1) var(--acp-1) 0 0; }
  #stopped-work textarea { width: 100%; box-sizing: border-box; min-height: 6em; }
  /* Round 3: the drawer itself is the surface; the panel is not a nested card
     and carries no top margin, so the scope switch sits at the top. */
  #settings-panel { padding: var(--acp-3) var(--acp-4) var(--acp-4); margin: 0; border: 0; background: transparent; }
  #settings-panel h2 { margin: 0 0 var(--acp-2); font-size: var(--vscode-ui-font-size1); }
  #settings-panel h3 { margin: 0; }
  .settings-scope-switch { display: inline-flex; align-self: start; gap: 2px; margin: 0 0 var(--acp-3); padding: 2px;
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-md); background: var(--acp-surface-2); }
  .settings-scope-option { min-height: 28px; padding: 0 var(--acp-3); border: 0; border-radius: var(--acp-radius-sm);
    background: transparent; color: var(--acp-text-2); font-family: var(--acp-font-sans); font-size: var(--acp-text-sm);
    font-weight: 500; line-height: var(--acp-leading-tight); cursor: pointer; }
  .settings-scope-option:hover:not(:disabled) { color: var(--acp-text); }
  .settings-scope-option[aria-checked="true"] { background: var(--acp-surface); box-shadow: var(--acp-shadow-1);
    color: var(--acp-text); font-weight: 600; }
  .settings-scope-option:disabled { opacity: .55; cursor: not-allowed; }
  .settings-scope-option:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: 2px; }
  #settings-status { margin: 0 0 var(--acp-2); min-height: 1.2em; }
  #settings-status[data-result="refused"], #settings-status[data-result="stale"] { color: var(--vscode-inputValidation-errorBorder); }
  #settings-status[data-result="saved"], #settings-status[data-result="removed"], #settings-status[data-result="current"] { color: var(--vscode-textLink-foreground); }
  #settings-notice { display: flex; flex-wrap: wrap; gap: var(--acp-2); align-items: center; margin: var(--acp-2) 0; padding: var(--acp-2) var(--acp-3); border-left: 3px solid var(--vscode-inputValidation-warningBorder); background: var(--vscode-editorWidget-background); }
  #settings-list { display: grid; gap: var(--acp-4); margin: 0; }
  .settings-section { display: grid; gap: var(--acp-2); min-width: 0; }
  .settings-section + .settings-section { border-top: 1px solid var(--vscode-panel-border); padding-top: var(--acp-4); }
  .settings-section-heading { margin: 0; color: var(--vscode-descriptionForeground);
    font-size: var(--vscode-ui-font-size2); font-weight: 600; line-height: 1.3; }
  .settings-keys { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--acp-3); }
  .settings-row { display: grid; gap: var(--acp-1); padding: var(--acp-3) 0;
    border-top: 1px solid var(--vscode-panel-border); min-width: 0; }
  .settings-row:first-child { border-top: 0; padding-top: 0; }
  .permission-rule { justify-items: start; }
  .permission-rule-lines { margin: 0; padding-inline-start: var(--acp-4); max-width: 100%; }
  .permission-rule-lines li { white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family); }
  .settings-row-main { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between;
    gap: var(--acp-2) var(--acp-3); min-width: 0; }
  .settings-row-label { display: grid; gap: 2px; flex: 1 1 180px; min-width: 0; }
  .settings-row-title { display: flex; align-items: center; gap: var(--acp-1); min-width: 0; }
  .settings-key { margin: 0; font-size: var(--vscode-ui-font-size1); font-weight: 600; line-height: 1.3; }
  /* The layers info button sits beside the label; its title and the sr-only
     description carry the Default / Global / This project values. */
  .settings-info.acp-icon-btn { width: 20px; min-width: 20px; height: 20px; min-height: 20px;
    border-radius: var(--acp-radius-sm); color: var(--acp-text-3); }
  .settings-info.acp-icon-btn:hover { color: var(--acp-text); }
  .settings-info.acp-icon-btn:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: 2px; }
  .settings-row-side { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end;
    gap: var(--acp-1) var(--acp-2); margin-inline-start: auto; min-width: 0; }
  .settings-row-side select { min-width: 120px; max-width: 100%; }
  .settings-row-side input { width: 96px; max-width: 100%; }
  .settings-effective { margin: 0; color: var(--vscode-descriptionForeground); font-size: var(--vscode-ui-font-size2); }
  .settings-hint { margin: 0; color: var(--vscode-descriptionForeground); font-size: var(--vscode-ui-font-size2); }
  .settings-reset-link, .settings-undo-link { padding: 0 var(--acp-1); min-height: 24px; border: 0; background: transparent;
    color: var(--vscode-textLink-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-ui-font-size2);
    line-height: 1.4; text-decoration: underline; cursor: pointer; }
  .settings-reset-link:hover, .settings-undo-link:hover { color: var(--vscode-foreground); }
  .settings-reset-link:focus-visible, .settings-undo-link:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: 2px; }
  .settings-row-notice { display: inline-flex; align-items: center; gap: var(--acp-1);
    color: var(--vscode-descriptionForeground); font-size: var(--vscode-ui-font-size2); }
  .settings-row-notice[hidden] { display: none; }
  [data-role="settings-invalid"] { margin: 0; color: var(--vscode-inputValidation-errorBorder); font-size: var(--vscode-ui-font-size2); }
  #settings-conflict { border: 1px solid var(--vscode-inputValidation-warningBorder); border-radius: 4px; padding: var(--acp-2) var(--acp-3); margin-top: var(--acp-2); }
  #settings-conflict details { margin: var(--acp-1) 0; }
  #settings-conflict code { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-ui-font-size2); overflow-wrap: anywhere; }
  #settings-empty { color: var(--vscode-descriptionForeground); }
  .settings-reset { margin-top: var(--acp-4); padding-top: var(--acp-3); border-top: 1px solid var(--vscode-panel-border); }
  .settings-reset-button, .reset-confirm { color: var(--vscode-errorForeground); border: 1px solid var(--vscode-inputValidation-errorBorder); background: transparent; border-radius: var(--acp-radius-md); padding: var(--acp-1) var(--acp-3); cursor: pointer; }
  .settings-reset-button:hover, .reset-confirm:hover:not(:disabled) { background: var(--vscode-inputValidation-errorBackground); }
  .reset-confirm:disabled { opacity: 0.5; cursor: not-allowed; }
  .reset-backdrop { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.5); }
  .reset-dialog { max-width: 36rem; max-height: 90vh; overflow: auto; padding: var(--acp-4); border: 1px solid var(--vscode-panel-border); border-radius: var(--acp-radius-md); background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); }
  .reset-dialog input { width: 100%; box-sizing: border-box; }
  .reset-actions { display: flex; gap: var(--acp-2); justify-content: flex-end; margin-top: var(--acp-3); }
  .reset-notice { position: fixed; bottom: var(--acp-3); left: 50%; transform: translateX(-50%); z-index: 1000; padding: var(--acp-2) var(--acp-4); border-radius: var(--acp-radius-md); background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border); cursor: pointer; }
  /* 48-11 (UI-SPEC §7.1/§7.4): the pending-request strip. Discovery only —
     one dense row per root, a 32px Open, and a list capped at two rows. */
  #pending-requests { flex: none; padding: var(--acp-1) var(--acp-3) var(--acp-2); background: var(--vscode-editorWidget-background);
    border-bottom: 1px solid var(--vscode-panel-border); }
  #pending-requests[hidden] { display: none; border-bottom: 0; }
  #pending-requests-heading { margin: 0 0 var(--acp-1); font-size: 12px; font-weight: 400; line-height: 1.4;
    color: var(--vscode-descriptionForeground); }
  #pending-request-list { list-style: none; margin: 0; padding: 0;
    max-height: var(--shell-request-list-max); overflow-y: auto; overscroll-behavior: contain; }
  #pending-request-list .pending-request-row { display: grid; grid-template-columns: minmax(0, 1fr) auto;
    align-items: center; gap: var(--acp-1) var(--acp-2); min-height: var(--shell-request-row);
    border-top: 1px solid var(--vscode-panel-border); }
  #pending-request-list .pending-request-row:first-child { border-top: 0; }
  .pending-request-main { display: grid; gap: 0; min-width: 0; }
  .pending-request-title { font-size: var(--acp-text-md); font-weight: 600; line-height: 1.3;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pending-request-meta { font-size: 12px; line-height: 1.4; color: var(--vscode-descriptionForeground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pending-request-open { flex: none; white-space: nowrap; }
  @media (forced-colors: active) {
    #pending-requests, #pending-request-list .pending-request-row { border-color: CanvasText; }
    .pending-request-open { border-color: ButtonBorder; }
  }
  /* 48-14 (UI-SPEC §10.2): the browser-only first-unseen marker. A block in
     the transcript flow — never sticky, absolutely positioned or an overlay;
     no animation, no transition. */
  [data-role="timeline"] .chat-unseen-marker { display: flex; align-items: center; gap: var(--acp-2);
    margin: var(--acp-2) 0; color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.4; }
  .chat-unseen-marker .marker-line { flex: 1 1 auto; height: 1px;
    background: var(--vscode-panel-border); }
  @media (forced-colors: active) {
    [data-role="timeline"] .chat-unseen-marker { border-color: CanvasText; color: CanvasText; }
    .chat-unseen-marker .marker-line { background: CanvasText; }
  }
  /* 53-04 (UI-SPEC §6.2/§6.3): the Files column. One width-derived layout
     state on #shell-body; exactly one visible hairline per mode. */
  #shell-body[data-files="closed"] {
    grid-template-columns: var(--shell-rail-width) var(--shell-separator-size) minmax(0, 1fr); }
  #shell-body[data-files="column"] {
    grid-template-columns: var(--shell-rail-width) var(--shell-separator-size) minmax(0, 1fr) var(--shell-separator-size) var(--shell-files-width); }
  #shell-body[data-files="takeover"] {
    grid-template-columns: var(--shell-rail-width) var(--shell-separator-size) minmax(0, 1fr); }
  #shell-body[data-files="takeover"] > #chat-region { display: none; }
  #shell-body[data-files="takeover"] > #files-region { border-left: 1px solid var(--vscode-panel-border); }
  #shell-body[data-files="closed"] > #files-region,
  #shell-body[data-files="closed"] > #files-resize,
  #shell-body[data-files="takeover"] > #files-resize { display: none; }
  /* Two tabs share the column: "This chat" and Files. */
  #files-region[data-tab="chat"] > :not(#chat-sidebar-bar, #chat-sidebar),
  #files-region[data-tab="files"] > #chat-sidebar-bar,
  #files-region[data-tab="files"] > #chat-sidebar { display: none; }
  /* The first label starts on the rail of the text below. */
  #right-tabs { display: flex; flex: none; gap: 2px; margin-inline-start: calc(-1 * var(--acp-2)); }
  .right-tab { min-height: 28px; padding: 0 var(--acp-2); border: 0; border-bottom: 2px solid transparent; border-radius: 0;
    background: transparent; color: var(--acp-text-2); font: inherit; font-size: var(--acp-text-md); white-space: nowrap; cursor: pointer; }
  .right-tab:hover { color: var(--acp-text); }
  .right-tab[aria-selected="true"] { color: var(--acp-text); font-weight: 600; border-bottom-color: var(--acp-focus); }
  .right-tab:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
  /* The tab names the pane. */
  #files-head > #right-tabs + #files-heading { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  #chat-sidebar-bar { display: flex; align-items: center; min-height: 40px; border-bottom: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editorWidget-background); }
  #chat-sidebar-close { margin-inline-start: auto; color: var(--acp-text-2); }
  #files-region[data-hosted="true"] #chat-sidebar-close { display: none; }
  #chat-sidebar { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: var(--acp-3); outline: none; font-size: var(--acp-text-md); line-height: 1.5; }
  .chat-sidebar-title { font-weight: 600; overflow-wrap: anywhere; }
  .chat-sidebar-about, .chat-sidebar-fact, .chat-sidebar-empty, .chat-sidebar-note { color: var(--acp-text-2); font-size: var(--acp-text-sm); }
  .chat-sidebar-about { overflow-wrap: anywhere; }
  .chat-sidebar-empty { margin-top: var(--acp-4); }
  .chat-sidebar-section { margin-top: var(--acp-4); }
  .chat-sidebar-heading { display: flex; align-items: baseline; justify-content: space-between; gap: var(--acp-2); margin-bottom: var(--acp-1); }
  .chat-sidebar-heading h3 { margin: 0; font-size: var(--acp-text-md); font-weight: 600; }
  .chat-sidebar-meter { height: 6px; margin: var(--acp-1) 0; border-radius: 3px; overflow: hidden; background: var(--acp-surface-2); }
  .chat-sidebar-work.chat-sidebar-quota li { display: block; }
  .chat-sidebar-quota-line { display: flex; justify-content: space-between; gap: var(--acp-1); }
  .chat-sidebar-quota-line > :first-child { min-width: 0; overflow-wrap: anywhere; }
  .chat-sidebar-meter-fill { height: 100%; background: var(--acp-focus); }
  [data-full="true"] .chat-sidebar-meter-fill { background: var(--vscode-editorWarning-foreground); }
  .chat-sidebar-warning, #chat-sidebar [data-needs-input="true"] { color: var(--vscode-editorWarning-foreground); font-size: var(--acp-text-sm); }
  .chat-sidebar-plan { display: flex; flex-direction: column; gap: 2px; width: 100%; padding: var(--acp-1); margin-inline: calc(-1 * var(--acp-1)); box-sizing: content-box;
    border: 0; border-radius: var(--acp-radius-sm); background: transparent; color: var(--acp-text); font: inherit; text-align: start; cursor: pointer; }
  .chat-sidebar-plan:hover { background: var(--acp-surface-2); }
  .chat-sidebar-plan:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
  .chat-sidebar-entry { display: flex; gap: var(--acp-2); overflow-wrap: anywhere; min-width: 0; }
  .chat-sidebar-glyph { flex: none; }
  .chat-sidebar-entry[data-status="completed"], .chat-sidebar-entry[data-status="cancelled"] { color: var(--acp-text-2); }
  .chat-sidebar-entry[data-status="in_progress"] { font-weight: 600; }
  .chat-sidebar-work { margin: 0; padding: 0; list-style: none; }
  .chat-sidebar-work > li { display: flex; align-items: center; gap: var(--acp-2); }
  .chat-sidebar-work .acp-btn { flex: none; }
  .chat-sidebar-queue > li { display: block; padding: var(--acp-1) 0; }
  .chat-sidebar-queued { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .chat-sidebar-actions { display: flex; flex-wrap: wrap; gap: var(--acp-1); margin-top: var(--acp-1); }
  .chat-sidebar-job { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; padding: var(--acp-1); margin-inline-start: calc(-1 * var(--acp-1));
    border: 0; border-radius: var(--acp-radius-sm); background: transparent; color: var(--acp-text); font: inherit; text-align: start; }
  button.chat-sidebar-job { cursor: pointer; }
  button.chat-sidebar-job:hover { background: var(--acp-surface-2); }
  button.chat-sidebar-job:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
  .chat-sidebar-job-name, .chat-sidebar-job-about { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chat-sidebar-job-about { color: var(--acp-text-2); font-size: var(--acp-text-sm); }
  #files-region { display: flex; flex-direction: column; min-width: 0; min-height: 0;
    overflow: hidden; background: var(--acp-surface); border-left: 0; }
  #files-resize { background: transparent; touch-action: none; position: relative; outline: none;
    cursor: col-resize; }
  #files-resize::after { content: ""; position: absolute; background: var(--vscode-panel-border);
    top: 0; bottom: 0; left: 3px; width: 1px; }
  #files-resize:hover::after, #files-resize:active::after, #files-resize:focus-visible::after {
    background: var(--vscode-focusBorder); }
  #files-resize:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: -1px; }
  /* UI-SPEC §6.4: exactly one close control while the region is in the drawer. */
  #files-region[data-hosted="true"] #files-close { display: none; }
  /* 53-05 (UI-SPEC §4/§6.3): the Files internals. Every host string is inert
     text; this block only typesets it and owns the two scroll axes. */
  /* One title band: the same 40px box as #chat-region-head (41px with the
     border), so every pane title centers on the same line. */
  #files-head { display: flex; align-items: center;
    min-height: 40px; border-bottom: 1px solid var(--vscode-panel-border);
    background: var(--vscode-editorWidget-background); }
  #files-heading { margin: 0; font-size: var(--acp-text-lg); font-weight: 600;
    line-height: 1.5; }
  #files-root-label { overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; font-family: var(--vscode-editor-font-family); font-size: 12px;
    line-height: 1.4; }
  /* #files-controls button / .files-state-action: STANDALONE_COMPONENTS. */
  #files-tree-pane { flex: 0 0 auto; height: 180px; min-height: 0;
    overflow: hidden; display: flex;
    flex-direction: column; background: var(--vscode-editorWidget-background); }
  #files-tree-split { flex: none; height: var(--shell-separator-size, 8px); background: transparent;
    touch-action: none; position: relative; outline: none; cursor: row-resize; }
  #files-tree-split::after { content: ""; position: absolute; background: var(--vscode-panel-border);
    left: 0; right: 0; top: 3px; height: 1px; }
  #files-tree-split:hover::after, #files-tree-split:active::after, #files-tree-split:focus-visible::after {
    background: var(--vscode-focusBorder); }
  #files-tree-split:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: -1px; }
  #files-tree { list-style: none; margin: 0; padding: var(--acp-1) 0; overflow: auto; min-height: 0;
    overscroll-behavior: contain; }
  /* A nested group adds 4px on top of the row's 8px inset: 12px content indent per level. */
  #files-tree ul { list-style: none; margin: 0; padding-inline-start: var(--acp-1); }
  #files-tree [role="treeitem"] { display: flex; flex-wrap: wrap; align-items: center;
    min-height: 24px; cursor: pointer; white-space: nowrap;
    color: var(--vscode-foreground); }
  /* 53 gap 1: an expanded group is a full-width flex line beneath its row. */
  #files-tree [role="treeitem"] > [role="group"] { flex: 1 0 100%; box-sizing: border-box; }
  #files-tree [role="treeitem"]:hover { background: var(--vscode-list-hoverBackground); }
  #files-tree [role="treeitem"][aria-selected="true"] {
    background: var(--vscode-list-activeSelectionBackground);
    color: var(--vscode-list-activeSelectionForeground); }
  #files-tree [role="treeitem"]:focus-visible { outline: 1px solid var(--vscode-focusBorder);
    outline-offset: -1px; }
  #files-tree [role="treeitem"][aria-disabled="true"] { color: var(--vscode-descriptionForeground);
    cursor: default; }
  .files-row-chevron { display: inline-flex; align-items: center; justify-content: center; flex: none;
    width: 14px; height: 14px; color: var(--vscode-descriptionForeground); }
  .files-row-name { overflow: hidden; text-overflow: ellipsis; font-family: var(--vscode-editor-font-family);
    font-size: var(--acp-text-md); line-height: 1.5; }
  .files-row-glyph, .files-row-warning { flex: none; font-size: 12px; }
  .files-row-glyph { color: var(--vscode-list-warningForeground); }
  .files-row-warning { color: var(--vscode-list-warningForeground); }
  .files-tree-note, #files-tree-state { padding: var(--acp-2); font-size: var(--acp-text-md); line-height: 1.5;
    color: var(--vscode-descriptionForeground); }
  #files-content-pane { flex: 1 1 auto; min-height: 0; min-width: 0; display: flex;
    flex-direction: column; overflow: hidden; }
  #files-content-head { display: flex; align-items: center; gap: var(--acp-2); min-height: 32px; padding: 0 var(--acp-2);
    border-bottom: 1px solid var(--vscode-panel-border); font-family: var(--vscode-editor-font-family);
    font-size: var(--acp-text-md); line-height: 1.5; color: var(--vscode-descriptionForeground); }
  #files-content-path { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; }
  .files-crumb-dir, .files-crumb-sep { color: var(--vscode-descriptionForeground); }
  .files-crumb-file { color: var(--vscode-foreground); font-weight: 400; }
  #files-content-line { flex: none; font-size: var(--acp-text-sm); white-space: nowrap; }
  .files-content-actions { flex: none; display: flex; align-items: center; gap: var(--acp-1); }
  #files-content-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; }
  #files-content { display: flex; align-items: flex-start; min-width: 0; padding: var(--acp-2) 0;
    font: 400 14px/1.5 var(--vscode-editor-font-family); outline-offset: -2px; }
  .files-gutter { flex: none; margin: 0; padding: 0 var(--acp-2) 0 var(--acp-1); text-align: right;
    font-size: 12px; line-height: 21px; white-space: pre;
    user-select: none; color: var(--vscode-descriptionForeground); }
  .files-body { flex: 1 1 auto; min-width: 0; white-space: pre; }
  #files-content-scroll[data-wrap="false"] { overflow: auto; }
  #files-content-scroll[data-wrap="true"] { overflow-x: hidden; overflow-y: auto; }
  #files-content-scroll[data-wrap="true"] .files-body { white-space: pre-wrap;
    overflow-wrap: anywhere; word-break: break-word; }
  #files-content-scroll[data-wrap="true"] .files-gutter { display: none; }
  .files-line[data-requested="true"] { background: var(--vscode-editorWidget-background);
    box-shadow: inset 2px 0 0 var(--vscode-focusBorder); }
  .files-state { padding: var(--acp-4); }
  .files-state-heading { margin: 0 0 var(--acp-2); font-size: 15px; font-weight: 600; line-height: 1.3;
    color: var(--vscode-inputValidation-errorBorder); }
  .files-state-body { margin: 0 0 var(--acp-2); font-size: var(--acp-text-md); line-height: 1.5;
    overflow-wrap: anywhere; }
  @media (forced-colors: active) {
    #files-region, #files-head { border-color: CanvasText; }
    #files-region button { border-color: ButtonBorder; }
    .files-row-badge { border: 1px solid CanvasText; forced-color-adjust: auto; }
    .files-row-dot { forced-color-adjust: auto; }
    #files-tree [role="treeitem"][aria-selected="true"],
    #files-tree [role="treeitem"]:focus-visible,
    .files-line[data-requested="true"] { outline: 2px solid Highlight;
      outline-offset: -2px; }
  }
  /* 56-19 (SUB-01/SUB-04, UI-SPEC §3/§4/§5/§14.4): browser-only child
     conformance. Every rule lands here; the shared VSIX sheets stay
     byte-identical (D-02). Each block matches the scope root of the shared rule
     it competes with so scope proximity ties and this later source order wins. */
@scope (.overview) {
    .child-row-main { font-size: var(--acp-text-md); min-height: 24px; }
    .child-title { font-size: var(--acp-text-md); font-weight: 600; }
    .child-state { font-size: 12px; }
    .child-row.selected { background: var(--vscode-list-activeSelectionBackground); }
    .child-row.error .child-state { color: var(--vscode-errorForeground); }
    .child-input-dot { background: var(--vscode-editorWarning-foreground); }
}
@scope (.chat-mount) {
    /* The shared child-cancel presentation lives under .overview, which the
       standalone document never opens in the chat region. */
    .child-cancel { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 1px solid var(--vscode-panel-border); border-radius: 2px; padding: 2px var(--acp-2); min-height: 24px; cursor: pointer; font: inherit; }
    .child-cancel-confirm { display: flex; align-items: center; gap: var(--acp-1); padding: var(--acp-1); border: 1px solid var(--vscode-inputValidation-warningBorder); border-radius: var(--acp-radius-sm); }
    .child-cancel-confirm-text { font-size: 12px; color: var(--vscode-descriptionForeground); }
    .child-cancel-confirm-stop, .child-cancel-confirm-keep { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 1px solid var(--vscode-panel-border); border-radius: 2px; padding: 2px var(--acp-2); min-height: 24px; cursor: pointer; font: inherit; }
    .child-cancel-confirm-stop { color: var(--vscode-errorForeground); }
    /* After the base rules above, so font: inherit cannot undo the tier. */
    .child-state, .child-cancelling, .ctx-footer, .child-cancel, .child-cancel-confirm, .child-cancel-confirm-stop, .child-cancel-confirm-keep { font-size: 12px; }
    .child-cancelling { font-style: normal; }
    .child-designation { font-size: 15px; font-weight: 600; }
    .child-notice, .child-historical-banner { font-size: var(--acp-text-md); line-height: 1.5; white-space: normal; overflow-wrap: anywhere; }
    .child-historical-gap { font-size: 12px; }
    .child-breadcrumb .crumb[aria-current="true"] { background: var(--vscode-list-activeSelectionBackground); }
}
`;

/** The shell frame. Ordered last so its body reset wins
 * over PANEL_STYLES' standalone gutter; the shared component CSS is composed
 * under @scope above and never edited. */
export const SHELL_STYLES = `
  html, body { height: 100%; }
  html body:has(#app[data-shell]) { padding: 0; overflow: hidden; }
  #app[data-shell="ready"] {
    --shell-bar-height: 28px;
    display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: var(--shell-header-height) minmax(0, 1fr) var(--shell-bar-height);
    height: 100dvh; min-height: 100dvh; overflow: hidden;
    background: var(--vscode-panel-background); color: var(--vscode-foreground);
    font: 400 14px/1.5 var(--vscode-font-family);
  }
  /* 2D: the one message bar spans the window under rail, chat and files; its
     list opens upward over them. The grid row reserves exactly one line. */
  #app[data-shell="ready"] > .mbar { height: var(--shell-bar-height); min-height: 0; }
  /* 5.1: one canvas — the switcher is the header's only text control; the brand is not a control. */
  #shell-header { display: flex; align-items: center; padding: 0 var(--acp-3); min-width: 0; position: relative; z-index: 40;
    gap: var(--acp-2); padding-inline: var(--acp-2); background: var(--acp-bg); border: 0;
    box-shadow: var(--acp-shadow-1); }
  #shell-identity { display: flex; gap: var(--acp-2); min-width: 0; flex: 1 1 auto; align-items: center; }
  .brand { display: flex; align-items: center; gap: var(--acp-2); flex: none; }
  .brand-mark { display: block; flex: none; }
  .brand-name { font-weight: 600; white-space: nowrap; }
  #shell-identity > .brand { padding-inline-end: var(--acp-3); border-inline-end: 1px solid var(--acp-border);
    font-size: var(--acp-text-md); color: var(--acp-text-2); }
  #shell-project-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #shell-project-branch { display: inline-flex; align-items: center; gap: var(--acp-1); min-width: 0; font-size: var(--acp-text-sm); color: var(--acp-text-2); }
  #shell-project-branch[hidden] { display: none; }
  #shell-project-branch svg { flex: none; }
  #shell-project-branch span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #shell-header-actions { display: flex; align-items: center; gap: var(--acp-2); flex: none; position: relative; }
  .header-more-menu {
    position: absolute; inset-block-start: calc(100% + var(--acp-2)); inset-inline-end: 0;
    z-index: 30; min-width: 200px; padding: var(--acp-1);
    display: flex; flex-direction: column; gap: 2px;
    border: 1px solid var(--acp-border-strong); border-radius: var(--acp-radius-md);
    background: var(--acp-surface); box-shadow: var(--acp-shadow-3);
  }
  .header-more-item {
    display: flex; align-items: center; gap: var(--acp-2);
    min-height: 32px; width: 100%; padding: 0 var(--acp-3);
    border: 0; border-radius: var(--acp-radius-sm); background: transparent;
    color: var(--acp-text); font-size: var(--acp-text-md); text-align: start; cursor: pointer;
    white-space: nowrap;
  }
  .header-more-item:hover { background: var(--acp-surface-2); }
  .header-more-item:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
  .header-more-item .action-menu-icon { display: inline-flex; align-items: center; color: var(--acp-text-2); }
  .header-more-item .action-menu-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  #shell-body { display: grid; grid-template-columns: var(--shell-rail-width) var(--shell-separator-size) minmax(0, 1fr);
    min-height: 0; overflow: hidden; }
  /* R2-6 (F17): Agents leads the rail, as in the VS Code sidebar (D-05); with
     no saved split it is content-sized (and capped) so Running agents gets the
     rest. A user-set split sizes the Agents row. The list scrolls inside the
     region. */
  #shell-rail { display: grid; min-height: 0; min-width: 0; overflow: hidden; background: var(--acp-bg);
    grid-template-rows: var(--agents-height, fit-content(45%)) var(--shell-separator-size) minmax(var(--shell-region-min), 1fr); }
  #shell-strip-nav { display: none; }
  #agents-region, #running-region { display: flex; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; }
  .region-head { display: flex; align-items: center; gap: var(--acp-2); padding: 0 var(--acp-2); flex: none; min-height: 40px;
    border-bottom: 1px solid var(--vscode-panel-border); }
  /* 5.4: region heads stop truncating; the search becomes an icon control. */
  .region-head h2 { margin: 0; flex: 1 1 auto; min-width: 0; font-size: var(--acp-text-lg); font-weight: 600;
    white-space: nowrap; overflow: visible; text-overflow: clip; }
  .region-body { flex: 1 1 auto; min-height: 0; overflow: hidden; }
  #rail-split, #rail-resize { background: transparent; touch-action: none; position: relative; outline: none; }
  #rail-split { cursor: row-resize; } #rail-resize { cursor: col-resize; }
  #rail-split::after, #rail-resize::after { content: ""; position: absolute; background: var(--vscode-panel-border); }
  #rail-split::after { left: 0; right: 0; top: 3px; height: 1px; }
  #rail-resize::after { top: 0; bottom: 0; left: 3px; width: 1px; }
  #rail-split:hover::after, #rail-split:active::after, #rail-resize:hover::after, #rail-resize:active::after,
  #rail-split:focus-visible::after, #rail-resize:focus-visible::after { background: var(--vscode-focusBorder); }
  #rail-split:focus-visible, #rail-resize:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: -1px; }
  #chat-region { display: grid; grid-template-rows: 40px minmax(0, 1fr); min-width: 0; min-height: 0; overflow: hidden;
    background: var(--acp-surface); }
  #chat-region-head { display: flex; align-items: center; padding: 0 var(--acp-2); min-width: 0;
    flex-wrap: wrap; border-bottom: 1px solid var(--vscode-panel-border); }
  #chat-region-title { min-width: 0; margin: 0; font-size: var(--acp-text-lg); font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #chat-region-head { min-height: 40px; }
  /* 49-12 (UI-SPEC §7.3): the sentence carries the state; inert text is never
     dimmed, and no focus is moved or dropped. */
  #app [data-connection-inert="true"] { cursor: default; }
  #chat-actions { display: flex; flex: none; align-items: center; gap: var(--acp-2); }
  #chat-body { position: relative; min-height: 0; min-width: 0; overflow: hidden; display: flex; flex-direction: column; }
  #chat-mount { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: hidden; display: flex; flex-direction: column; }
  /* The renderer root is #chat-mount itself (chatMount adds .chat-mount to it),
     so the mount gutter must target the same element, not a child. */
  /* The split side matches the rail's 4px content inset; the far side keeps
     the 12px pane gutter. */
  #chat-mount.chat-mount { --chat-inline-start: var(--acp-1); --chat-inline-end: var(--acp-3); flex: 1 1 auto; min-height: 0; padding-inline: var(--acp-1) var(--acp-3); box-sizing: border-box; }
  /* Consent is a centred surface, not transcript content: keep both gutters
     equal so the card stays centred in the column. */
  #chat-region[data-display="consent"] #chat-mount.chat-mount { --chat-inline-start: var(--acp-3); padding-inline: var(--acp-3); }
  #stop-decision, #stopped-work, #stop-ended, #stop-expired {
    flex: none; padding: var(--acp-2) var(--acp-3); border: 1px solid var(--vscode-panel-border); border-radius: 4px;
    margin: var(--acp-2) var(--acp-3) 0; max-height: 40%; overflow-y: auto; }
  /* 49-14 (UI-SPEC §3/§9.3): the persistent delivery-uncertain notice. A block
     in the chat body — it never overlays the transcript, carries no control and
     reserves no space while hidden. */
  #delivery-notice { flex: none; padding: var(--acp-2) var(--acp-3); margin: var(--acp-2) var(--acp-3) 0;
    background: var(--vscode-editorWidget-background); border-radius: 4px;
    border: 1px solid var(--vscode-inputValidation-warningBorder);
    max-height: 40%; overflow-y: auto; }
  #delivery-notice[hidden] { display: none; }
  #delivery-notice-heading, #rejected-work-heading, #failed-work-heading { margin: 0 0 var(--acp-1); font-size: 12px;
    font-weight: 400; line-height: 1.4; color: var(--vscode-descriptionForeground); }
  #delivery-notice-text { margin: 0; font-size: var(--acp-text-md); font-weight: 400; line-height: 1.5;
    color: var(--vscode-foreground); overflow-wrap: anywhere; }
  @media (forced-colors: active) {
    #delivery-notice { border-color: CanvasText; }
  }
  /* 49-15 (UI-SPEC §3/§10.2): the tab-private rejected-work slot. A labelled
     list of 40px rows; the section is bounded at 40% and the list at three
     rows, and the label ellipsizes instead of pushing the Restore out. */
  /* 51-07 (UI-SPEC §7.1/§7.2): the shared failed-work section. Bounded at 40%,
     with the heading outside the inner scroller so it stays put while the rows
     scroll. A collapsed row is exactly 40px wide / 120px narrow (no vertical
     padding, border-box), so the list shows three before it scrolls. */
  #rejected-work, #failed-work { flex: none; padding: var(--acp-2) var(--acp-3); margin: var(--acp-2) var(--acp-3) 0;
    background: var(--vscode-panel-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px;
    max-height: 40%; overflow-y: auto; }
  #rejected-work[hidden] { display: none; }
  #rejected-work-list { list-style: none; margin: 0; padding: 0;
    max-height: var(--shell-rejected-list-max); overflow-y: auto; overscroll-behavior: contain; }
  .rejected-work-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
    gap: var(--acp-2); min-height: 40px; box-sizing: border-box; border-top: 1px solid var(--vscode-panel-border); }
  .rejected-work-row:first-child { border-top: 0; }
  .rejected-work-label { min-width: 0; font-size: var(--acp-text-md); line-height: 1.5; color: var(--vscode-foreground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .rejected-work-restore { white-space: nowrap; }
  /* 49-15 (UI-SPEC §11): the ended-root sentence. The title wraps instead of
     being ellipsized away; the box caps at 40% and scrolls. */
  #resume-ended { flex: none; padding: var(--acp-2) var(--acp-3); margin: var(--acp-2) var(--acp-3) 0;
    border: 1px solid var(--vscode-panel-border); border-radius: 4px; max-height: 40%;
    overflow-y: auto; font-size: var(--acp-text-md); font-weight: 400; line-height: 1.5;
    color: var(--vscode-foreground); overflow-wrap: anywhere; }
  #resume-ended[hidden] { display: none; }
  @media (forced-colors: active) {
    #rejected-work, #resume-ended { border-color: CanvasText; }
    .rejected-work-row { border-color: CanvasText; }
    .rejected-work-restore { border-color: ButtonBorder; }
  }
  #failed-work[hidden] { display: none; }
  #failed-work-list { list-style: none; margin: 0; padding: 0;
    max-height: var(--shell-failed-list-max); overflow-y: auto; overscroll-behavior: contain; }
  .failed-work-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
    gap: var(--acp-2); min-height: 40px; box-sizing: border-box; padding: 0;
    border-top: 1px solid var(--vscode-panel-border); }
  .failed-work-row:first-child { border-top: 0; }
  .failed-work-summary { display: flex; flex-direction: column; min-width: 0; }
  .failed-work-outcome { font-size: 12px; font-weight: 600; line-height: 1.4; }
  .failed-work-outcome[data-outcome="failed"] { color: var(--vscode-errorForeground); }
  .failed-work-outcome[data-outcome="uncertain"] { color: var(--vscode-list-warningForeground); }
  .failed-work-preview { min-width: 0; font-size: var(--acp-text-md); line-height: 1.5; color: var(--vscode-foreground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .failed-work-actions { display: flex; flex-wrap: wrap; gap: var(--acp-2); }
  /* .failed-work-* action buttons: STANDALONE_COMPONENTS. */
  .failed-work-detail-body, .failed-work-conflict, .failed-work-confirm {
    grid-column: 1 / -1; min-width: 0; }
  .failed-work-detail-body { padding: var(--acp-1) 0 var(--acp-2); display: grid; gap: var(--acp-1); }
  .failed-work-text { margin: 0; font-size: var(--acp-text-md); line-height: 1.5; white-space: pre-wrap;
    overflow-wrap: anywhere; }
  .failed-work-attachments { list-style: none; margin: 0; padding: 0; font-size: 12px; line-height: 1.4;
    color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
  .failed-work-reason, .failed-work-meaning { margin: 0; font-size: 12px; line-height: 1.4;
    color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
  .failed-work-conflict, .failed-work-confirm { padding: var(--acp-2) 0 var(--acp-1); display: grid; gap: var(--acp-2);
    border-top: 1px solid var(--vscode-panel-border); }
  .failed-work-conflict-heading { margin: 0; font-size: var(--acp-text-md); font-weight: 600; line-height: 1.3; }
  .failed-work-conflict-body, .failed-work-confirm-prompt { margin: 0; font-size: var(--acp-text-md); line-height: 1.5; }
  .failed-work-conflict-actions, .failed-work-confirm-actions { display: flex; flex-wrap: wrap; gap: var(--acp-2); }
  /* The confirm-state Discard renders in the components' danger variant. */
  .failed-work-detail-body[hidden], .failed-work-conflict[hidden], .failed-work-confirm[hidden] { display: none; }
  /* 51-07 (UI-SPEC §7.2/§7.6): at ≤480px the row stacks and the actions become a
     two-column grid, so three collapsed rows are 3 × 120px. */
  @media (max-width: 480px) {
    #failed-work-list { max-height: var(--shell-failed-list-max-narrow); }
    .failed-work-row { grid-template-columns: minmax(0, 1fr); min-height: 120px; }
    .failed-work-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .failed-work-detail { grid-column: 1 / -1; }
  }
  @media (forced-colors: active) {
    #failed-work, .failed-work-row, .failed-work-conflict, .failed-work-confirm { border-color: CanvasText; }
    .failed-work-recover, .failed-work-detail, .failed-work-discard { border-color: ButtonBorder; }
    .failed-work-outcome { color: CanvasText; }
  }
  /* 51-07 (UI-SPEC §6.3/§3): the queue handoff label occupies the remove column. */
  /* The sidebar lists what waits. An offer, an open editor and a message on its way stay. */
  body[data-queue-beside] .composer [data-role="queue-preview"]:not([data-expanded="true"]) :is(.queue-preview-head, .queue-item:not([data-state="limit"], [data-state="delivering"], [data-state="sent"])) { display: none; }
  body[data-queue-beside] .composer [data-role="queue-preview"]:not([data-expanded="true"], :has([data-state="limit"], [data-state="delivering"], [data-state="sent"])) { display: none; }
  .queue-item[data-state="delivering"] .queue-item-state { font-size: 12px; line-height: 1.4;
    color: var(--vscode-descriptionForeground); }
  #stop-decision { border-color: var(--vscode-inputValidation-warningBorder); }
  #stop-ended, #stop-expired { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="chat-empty"] h3 { margin: 0 0 var(--acp-2); font-size: var(--acp-text-xl); font-weight: 600; }
  [data-role="chat-empty"] p { margin: 0 0 var(--acp-4); font-size: var(--acp-text-md); line-height: 1.5; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
  [data-role="chat-empty-actions"] { display: flex; gap: var(--acp-2); flex-wrap: wrap; }
  [data-role="launcher"] { display: grid; }
  [data-role="launcher"] h3 { margin: 0; font-size: var(--acp-text-xl); font-weight: 600; }
  [data-role="launcher"] label { font-size: var(--acp-text-sm); font-weight: 500; color: var(--vscode-descriptionForeground); }
  [data-role="launcher"] select, [data-role="launcher"] textarea, #projects-shell #directory { width: 100%;
    box-sizing: border-box; }
  [data-role="launcher"] textarea {
    min-height: 72px; resize: vertical; font-family: var(--vscode-font-family);
    font-size: var(--acp-text-md); line-height: 1.5;
  }
  [data-role="launcher"] p { margin: 0; font-size: 12px; color: var(--vscode-descriptionForeground); }
  [data-role="launcher-status"][data-result="refused"] { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="launcher-actions"] { display: flex; gap: var(--acp-2); }
  #launcher-start:disabled, #launcher-agent:disabled { opacity: 0.6; cursor: default; }
  #running-search-row { display: flex; gap: var(--acp-2); padding: var(--acp-2); align-items: center; }
  #running-search-input { flex: 1 1 auto; min-width: 0; }
  #running-search-status { margin: 0 var(--acp-2); font-size: 12px; color: var(--vscode-descriptionForeground); }
  #running-search-results { display: grid; gap: var(--acp-1); padding: var(--acp-1); overflow-y: auto; min-height: 0; }
  #running-region[data-searching="true"] .overview-groups.grouped,
  #running-region[data-searching="true"] .overview-list,
  #running-region[data-searching="true"] .overview-empty { display: none; }
  .search-result { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--acp-1) var(--acp-2);
    width: 100%; min-height: 32px; padding: var(--acp-2); text-align: left; font: inherit; cursor: pointer;
    border: 1px solid var(--vscode-panel-border); border-radius: var(--acp-radius-sm);
    background: var(--vscode-panel-background); color: var(--vscode-foreground); }
  .search-result:hover { background: var(--vscode-list-hoverBackground); }
  .search-result:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: -2px; }
  .search-result-title { font-size: var(--acp-text-md); font-weight: 600; overflow: hidden;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .search-result-meta { font-size: 12px; color: var(--vscode-descriptionForeground);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .search-result-state { grid-column: 2; grid-row: 1; font-size: 12px; }
  .search-result[data-primary="needs-input"] .search-result-state,
  .search-result[data-primary="sign-in-required"] .search-result-state,
  .search-result[data-primary="signing-in"] .search-result-state { color: var(--vscode-editorWarning-foreground); }
  .search-result[data-primary="crashed"] .search-result-state,
  .search-result[data-primary="error"] .search-result-state,
  .search-result[data-primary="open-failed"] .search-result-state,
  .search-result[data-primary="restore-failed"] .search-result-state,
  .search-result[data-primary="session-creation-failed"] .search-result-state,
  .search-result[data-primary="session-unavailable"] .search-result-state,
  .search-result[data-primary="state-unavailable"] .search-result-state { color: var(--vscode-errorForeground); }
  .search-result-badges { grid-column: 2; display: flex; gap: var(--acp-1); flex: none; }
  .search-result-badge { font-size: 12px; padding: 0 var(--acp-1); border: 1px solid var(--vscode-panel-border);
    border-radius: var(--acp-radius-sm); white-space: nowrap; }
  .search-empty { padding: var(--acp-2); }
  .search-empty p { margin: 0 0 var(--acp-1); font-size: 12px; color: var(--vscode-descriptionForeground); }
  .search-empty p:first-child { font-size: var(--acp-text-md); color: var(--vscode-foreground); }
  #shell-scrim { position: fixed; top: var(--shell-header-height); left: 0; right: 0; bottom: var(--shell-bar-height);
    background: var(--shell-scrim); z-index: 29; }
  #shell-drawer { position: fixed; top: var(--shell-header-height); right: 0; bottom: var(--shell-bar-height);
    width: min(var(--shell-drawer-width), calc(100vw - 48px)); z-index: 30;
    display: flex; flex-direction: column; overflow: hidden;
    background: var(--vscode-panel-background); border-left: 1px solid var(--vscode-panel-border);
    box-shadow: var(--acp-shadow-3); }
  #shell-drawer > * { flex: 0 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; }
  #shell-drawer-head { flex: none; display: flex; align-items: center; gap: var(--acp-2); padding: var(--acp-2) var(--acp-4);
    border-bottom: 1px solid var(--vscode-panel-border); overflow: visible; }
  #shell-drawer-title { margin: 0; flex: 1 1 auto; font-size: var(--acp-text-lg); font-weight: 600; }
  #projects-shell, #settings-shell, #diagnostics { flex: 1 1 auto; min-height: 0; }
  #projects-shell { display: flex; flex-direction: column; min-width: 0; }
  #projects-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--acp-2); flex-wrap: wrap; }
  #projects-link { font-size: var(--acp-text-md); text-decoration: none; color: var(--vscode-textLink-foreground); min-height: 32px;
    display: inline-flex; align-items: center; }
  #projects-shell #project-form { border-top: 1px solid var(--vscode-panel-border); order: 4; display: grid;
    gap: var(--acp-2); padding-top: var(--acp-3); }
  #recents { list-style: none; margin: 0; padding: 0; display: grid; gap: calc(var(--acp-2) + var(--acp-gap)); }
  #settings-shell { margin: 0; display: flex; flex-direction: column; min-width: 0; }
  #diagnostics { padding: var(--acp-4); border: 0; max-height: none; margin: 0; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
    clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  /* 47-09: the shared roots are composed under @scope, so their own root
     rule does not reach the scope root itself; the shell restores the
     flex column here so .overview-list is the only vertical scroller. */
  .overview, .agents { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; }
  /* The refreshed layer owns the list gap and the card padding (density moves
     them); these id rules only keep what the scope does not reach. */
  /* The card's left edge shares the region heading's 8px line; the split side
     keeps the 4px inset that matches the chat's split gutter. */
  #running-region .overview-list { padding: var(--acp-1); padding-inline-start: var(--acp-2); }
  #running-region .card { margin: 0; gap: var(--acp-1); background: var(--vscode-panel-background); }
  #running-region .card.selected { background: var(--ui-selected-neutral); border-color: var(--ui-border-strong); }
  #running-region .card-title { font-size: var(--acp-text-md); }
  #running-region .card-agent, #running-region .card-detail, #running-region .card-health { font-size: 12px; }
  #running-region .card-main { gap: var(--acp-1); }
  #running-region .card-menu { padding: var(--acp-1) var(--acp-2); min-height: 24px; min-width: 24px; }
  #running-region .card-disclosure { min-height: 24px; min-width: 24px; }
  #running-region .card-draft, #running-region .card-queued, #running-region .card-background { font-size: 12px; }
  #running-region .overview-start { padding: var(--acp-1) var(--acp-3); min-height: 24px; }
  #running-region .overview-next-input { font-size: 12px; }
  #running-region .overview-counts { font-size: 12px; }
  #agents-region .agents-list { padding: var(--acp-1) 0; }
  #agents-region .row-label { font-size: var(--acp-text-md); }
  #agents-region .row-desc { font-size: 12px; color: var(--vscode-descriptionForeground); }
  /* Stage 2.3: the rail search joins the button layer; its tight head keeps
     the 8px inline padding. */
  #running-search { white-space: nowrap; flex: none; }
  #running-search-close, #shell-drawer-close { white-space: nowrap; }
  #shell-strip-nav svg { width: 16px; height: 16px; display: block; }
  #shell-strip-nav .shell-strip-separator { display: none; }
  @media (max-width: 600px) {
    /* Round 3: the chat gets the full width; the fixed bottom tab bar owns
       its own grid row so the message bar and composer always sit above it. */
    #app[data-shell="ready"] {
      grid-template-rows: var(--shell-header-height) minmax(0, 1fr) var(--shell-bar-height) var(--shell-tab-bar-height);
    }
    #shell-body,
    /* 53-04: at ≤600px the Files region lives in the drawer; one column. */
    #shell-body[data-files="closed"],
    #shell-body[data-files="column"],
    #shell-body[data-files="takeover"] { grid-template-columns: minmax(0, 1fr); }
    #shell-body[data-files="takeover"] > #chat-region { display: flex; }
    #shell-identity > .brand, #shell-project-path, #shell-project-branch { display: none; }
    /* The rail collapses into the fixed bottom tab bar: no left strip. */
    #shell-rail[data-collapsed="true"] { display: contents; }
    #shell-rail[data-collapsed="true"] > #agents-region,
    #shell-rail[data-collapsed="true"] > #rail-split,
    #shell-rail[data-collapsed="true"] > #running-region { display: none; }
    #shell-strip-nav {
      display: flex; position: fixed; inset-inline: 0; inset-block-end: 0;
      height: var(--shell-tab-bar-height); box-sizing: border-box;
      padding: 0 var(--acp-1) env(safe-area-inset-bottom, 0px);
      flex-direction: row; align-items: stretch; justify-content: center; gap: 0;
      background: var(--acp-bg); border-top: 1px solid var(--vscode-panel-border);
      z-index: 45; overflow: visible;
    }
    #shell-strip-nav button {
      flex: 1 1 0; min-width: 0; height: 100%; padding: 2px 2px 0;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
      background: transparent; color: var(--acp-text-2); border: 1px solid transparent;
      border-radius: var(--acp-radius-sm); cursor: pointer; font-size: 11px; line-height: 1.2;
    }
    #shell-strip-nav button:hover { color: var(--acp-text); background: var(--acp-surface-2); }
    #shell-strip-nav button[aria-expanded="true"] {
      color: var(--acp-text); background: var(--acp-surface-2);
      border-color: transparent; outline: none;
      box-shadow: inset 0 -2px 0 var(--acp-focus);
    }
    #shell-strip-nav button:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
    #shell-strip-nav .strip-label {
      display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; font-size: 11px; line-height: 1.2; color: inherit;
    }
    #shell-strip-nav .shell-strip-separator,
    #shell-strip-nav #strip-settings,
    #shell-strip-nav #strip-agent-management,
    #shell-strip-nav #strip-diagnostics { display: none; }
    #rail-resize, #rail-split { display: none; }
    #chat-region { grid-template-rows: auto minmax(0, 1fr); }
    /* No split at this width: keep the pane gutter on both sides. */
    #chat-mount.chat-mount { --chat-inline-start: var(--acp-3); padding-inline: var(--acp-3); }
    #shell-drawer {
      width: min(320px, calc(100vw - 16px));
      bottom: calc(var(--shell-bar-height) + var(--shell-tab-bar-height));
    }
    #shell-scrim { bottom: calc(var(--shell-bar-height) + var(--shell-tab-bar-height)); }
  }
  @media (forced-colors: active) {
    .card.selected, .agents-row.focused, .child-row.selected, .child-breadcrumb .crumb[aria-current="true"] { outline: 2px solid Highlight;
      outline-offset: -2px; }
    [data-badge], .card-draft, .card-queued, .card-background, .configuration-scope-badge {
      border: 1px solid CanvasText; forced-color-adjust: auto; }
    .settings-row, .settings-section + .settings-section, .settings-scope-switch { border-color: CanvasText; }
    .settings-scope-option[aria-checked="true"] { outline: 2px solid Highlight; outline-offset: -2px; forced-color-adjust: auto; }
    .settings-reset-link, .settings-undo-link { color: LinkText; forced-color-adjust: auto; }
    #rail-resize, #rail-split { border-color: CanvasText; }
    .unread-dot { background: Highlight; }
    .card-state[data-primary="needs-input"],
    .card-state[data-primary="sign-in-required"],
    .agents-hint.hint-warning .row-label, .agents-hint.hint-warning .row-icon { color: CanvasText; forced-color-adjust: auto; }
    .card-state[data-primary="crashed"],
    .card-state[data-primary="error"] { color: CanvasText; }
    :focus-visible { outline: 2px solid Highlight; outline-offset: 1px; }
    #shell-scrim { background: rgba(0, 0, 0, 0.2); }
  }
  /* 56-10 (SUB-12, UI-SPEC §3/§5): the browser-only child-recovery banner —
     a plain block between the child strip and the middle region. No animation
     or transition; the inherited reduced-motion guard stays the only motion
     rule. */
  #child-recovery-banner { flex: none; padding: var(--acp-2) var(--acp-3); margin: var(--acp-2) var(--acp-3) 0;
    border: 1px solid var(--vscode-inputValidation-warningBorder); border-radius: 4px;
    font-size: var(--acp-text-md); font-weight: 400; line-height: 1.5; color: var(--vscode-foreground);
    overflow-wrap: anywhere; }
  #child-recovery-banner[hidden] { display: none; }
  @media (forced-colors: active) {
    .child-row.error .child-state, .child-input-dot, .child-unavailable,
    .child-historical-banner, .child-historical-gap, #child-recovery-banner { color: CanvasText; forced-color-adjust: auto; }
    .child-cancel, .child-cancel-confirm,
    #child-recovery-banner { border-color: CanvasText; }
  }
  @media (prefers-reduced-motion: reduce) {
    #app *, #app *::before, #app *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
  }
`;

/** The browser shell chrome — header, chat head and the
 * rail's shared cards. Every rule is standalone-only (the VSIX never loads
 * this sheet); the rail rules are scoped so they win over the frozen shared
 * OVERVIEW_STYLES without editing it. */
export const REFRESH_SHELL = `
  /* The mirror #shell-project-name stays for existing reads; the switcher is
     the visible name. */
  #shell-project-name { font-size: var(--acp-text-md); font-weight: 600; text-overflow: ellipsis; position: absolute; width: 1px;
    height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  #projects-toggle.project-switcher {
    min-width: 0; max-width: min(320px, 40vw); min-height: 32px;
    /* The brand holds the rail heading's 8px left edge. On phones it is hidden
       and the name takes that line; -1px cancels the transparent border. */
    margin-inline-start: -1px; padding: 0 var(--acp-2) 0 0;
    border: 1px solid transparent; border-radius: var(--acp-radius-sm);
    background: transparent; box-shadow: none; color: var(--acp-text);
    font-size: var(--acp-text-md); font-weight: 600;
  }
  #projects-toggle.project-switcher:hover { background: var(--acp-surface-2); border-color: transparent; }
  #projects-toggle.project-switcher[aria-expanded="true"] {
    background: var(--acp-surface-2);
    box-shadow: inset 0 -2px 0 var(--acp-accent);
  }
  .project-switcher-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #projects-toggle .acp-icon { flex: none; color: var(--acp-text-3); }
  #shell-project-path {
    color: var(--acp-text-3); font-family: var(--acp-font-mono);
    font-size: var(--acp-text-xs); max-width: 48ch;
  }
  #shell-header-actions .acp-icon-btn { border-color: transparent; box-shadow: none; color: var(--acp-text-2); }
  #shell-header-actions .acp-icon-btn:hover { background: var(--acp-surface-2); color: var(--acp-text); }
  #shell-header-actions .acp-icon-btn[aria-expanded="true"] {
    background: var(--acp-surface-2); color: var(--acp-text);
    box-shadow: inset 0 -2px 0 var(--acp-accent);
  }
  /* The bell: muted when nothing waits; the badge carries the count. */
  #attention.acp-icon-btn { position: relative; color: var(--acp-text-2); }
  #attention[data-state="none"] { color: var(--acp-text-3); }
  #attention[data-state="pending"] { border-color: transparent; color: var(--acp-warn-text); }
  #attention .acp-chip {
    /* R2-1 (F2) + round 3: a 16px badge with an 11px count stays inside the
       44px header band and is legible on a phone. */
    position: absolute; inset-block-start: 0; inset-inline-end: -6px;
    box-sizing: border-box; min-width: 16px; height: 16px; min-height: 16px;
    justify-content: center; padding: 0 4px; font-size: 11px; font-weight: 600; line-height: 1;
  }
  #attention .acp-chip[hidden] { display: none; }

  /* 5.2/R2-3 (F13): one chat-head band — title, state chip, the muted
     agent · project subtitle, the status line, then the View and action
     clusters. The shared banner's rows are hidden, never removed. */
  #chat-region-head {
    gap: var(--acp-2); position: relative;
    /* The head shares the composer's inline gutters at every width. */
    padding-inline: var(--acp-1) var(--acp-3);
    /* R2-8: the head's own width decides the Duplicate label (the Files column
       narrows it at any viewport). z-index keeps the View menu above the chat
       now that the head is a containment context. */
    container: chat-head / inline-size; z-index: 4;
  }
  /* R2-8 (F22): labelled from a 900px viewport, but only while the head can
     carry it without truncating the title or pushing actions out. */
  @media (min-width: 900px) {
    @container chat-head (min-width: 760px) {
      #duplicate-tab { gap: var(--acp-2); padding: 0 var(--acp-3); }
      #duplicate-tab .duplicate-label { display: inline; }
    }
  }
  #chat-region-title { flex: 0 1 auto; max-width: 40%; }
  #chat-state-chip { flex: none; }
  #chat-state-chip[hidden] { display: none; }
  #chat-subtitle {
    display: flex; align-items: baseline; gap: var(--acp-1);
    flex: 1 1 auto; min-width: 0; margin: 0;
    color: var(--acp-text-3); font-size: var(--acp-text-xs); line-height: var(--acp-leading-tight);
    white-space: nowrap; overflow: hidden;
  }
  #chat-subtitle[hidden] { display: none; }
  #chat-subtitle > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  #chat-subtitle .chat-subtitle-sep { flex: none; }
  #chat-head-tools { display: flex; align-items: center; gap: var(--acp-2); flex: none; position: relative; }
  /* Round 3: the one overflow control is a ≤600px mobile affordance. */
  #chat-head-more { display: none; }
  #chat-view-toggle[hidden] { display: none; }
  #chat-view-menu {
    position: absolute; inset-block-start: calc(100% + var(--acp-2)); inset-inline-end: 0;
    z-index: 4; min-width: 232px; padding: var(--acp-2);
    border: 1px solid var(--acp-border-strong); border-radius: var(--acp-radius-md);
    background: var(--acp-surface); box-shadow: var(--acp-shadow-3);
  }
  #chat-view-menu[hidden] { display: none; }
  /* R2-3 (D8): #stop-chat ends the agent process; red is reserved for the
     composer's turn Stop. */
  #stop-chat { background: transparent; border-color: transparent; color: var(--acp-text-2); box-shadow: none; }
  #stop-chat:hover, #new-conversation:hover, #duplicate-tab:hover { background: var(--acp-surface-2);
    border-color: var(--acp-border); color: var(--acp-text); }
  #new-conversation, #duplicate-tab {
    background: transparent; border-color: transparent; box-shadow: none; color: var(--acp-text-2);
  }
  @scope (.chat-mount) {
    /* R2-3 (F13): the banner stays in the DOM (banner-state is read by
       specs) but contributes no visible row or gap. */
    .banner { padding: 0; }
    .banner .banner-title { display: none; }
    .banner .banner-title-text { display: none; }
    .banner .banner-controls { gap: var(--acp-1); }
    .banner .view-menu-toggle {
      min-height: 24px; padding: 0 var(--acp-2);
      border: 1px solid var(--acp-border); border-radius: var(--acp-radius-sm);
      background: var(--acp-surface-2); color: var(--acp-text-2);
      font-size: var(--acp-text-xs);
    }
    .banner .view-menu-toggle:hover { background: var(--acp-surface-3); color: var(--acp-text); }
    .banner .banner-sub { display: none; color: var(--acp-text-3); font-size: var(--acp-text-xs); }
  }

  #running-search { width: 32px; min-width: 32px; padding: 0; }
  #running-new { color: var(--acp-text-2); }
  /* R2-7 (F8): while the consent card owns the chat, the rail's "no open
     conversations" copy and its count would contradict it. Cards for real
     conversations stay untouched. */
  body:has(#chat-region[data-display="consent"]) #running-region :is(.overview-empty, .overview-counts) {
    display: none;
  }

  /* One group per project. Without another project the wrappers take no part
     in the layout, and the pane is what it was with one project. */
  .overview-groups:not(.grouped), .overview-groups:not(.grouped) .agent-group:not([hidden]),
  .overview-groups:not(.grouped) .agent-group-own { display: contents; }
  .overview-groups.grouped { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; }
  .overview-groups.grouped .overview-list { flex: none; overflow: visible; }
  .agent-group[hidden], .agent-group-head[hidden], .agent-group-body[hidden] { display: none; }
  .agent-group-head { display: flex; align-items: center; gap: var(--acp-1); padding: var(--acp-1) var(--acp-1) 0; }
  .agent-group-toggle { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: var(--acp-1); flex: 1 1 auto; min-width: 0; min-height: 28px; padding: 0 var(--acp-1); cursor: pointer; border-radius: var(--acp-radius-sm); font-size: var(--acp-text-sm); }
  .agent-group-toggle:hover, .agent-group-new:hover { background: var(--acp-surface-3); }
  .agent-group-toggle:focus-visible, .agent-group-new:focus-visible, .other-card a:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
  .agent-group-toggle svg { flex: none; }
  .agent-group-toggle[aria-expanded="true"] svg { transform: rotate(90deg); }
  .agent-group-name { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .agent-group-hint { color: var(--acp-text-3); min-width: 0; flex-shrink: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .agent-group-mark { flex: none; font-size: var(--acp-text-xs); color: var(--acp-text-2); border: 1px solid var(--acp-border); border-radius: var(--acp-radius-sm); padding: 0 var(--acp-1); }
  .agent-group-state { flex: none; margin-inline-start: auto; font-size: var(--acp-text-xs); }
  .agent-group-count { flex: none; color: var(--acp-text-2); font-size: var(--acp-text-xs); font-variant-numeric: tabular-nums; }
  .agent-group-state[hidden] + .agent-group-count { margin-inline-start: auto; }
  .agent-group-new { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; cursor: pointer; border-radius: var(--acp-radius-sm); color: var(--acp-text-2); }
  .agent-group:not(.agent-group-open) .agent-group-body:not([hidden]) { display: flex; flex-direction: column; gap: calc(var(--acp-1) + var(--acp-gap)); padding: var(--acp-1); padding-inline-start: var(--acp-2); }
  .agents-projects:not(.grouped), .agents-projects:not(.grouped) .agents-project,
  .agents-projects:not(.grouped) .agents-project-body { display: contents; }
  #agents-region > .region-body { display: flex; flex-direction: column; }
  .agents-projects:not(.grouped) .agents { flex: 1 1 auto; height: auto; }
  .agents-projects.grouped { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; padding-bottom: var(--acp-1); }
  .agents-projects.grouped .agents { height: auto; overflow: visible; }
  .agents-projects.grouped .agents-list[role="tree"] { overflow: visible; }
  /* The rows start below the name of their project, not below its arrow. */
  .agents-projects.grouped .agents-project-body { padding-inline-start: var(--acp-4); }
  .agents-project[hidden], .agents-project-body[hidden] { display: none; }
  .agents-project-note { margin: 0; padding: var(--acp-1) var(--acp-2); font-size: var(--acp-text-sm); color: var(--acp-text-2); }
  .agents-project-note[hidden] { display: none; }
  .other-badges { display: contents; }
  /* As tall as the same card in the open project, which ends with an empty row. */
  #running-region .card.other-card { padding-bottom: calc(var(--acp-2) + var(--acp-row-y) + var(--acp-1)); }
  .agent-group-stale { opacity: 0.6; }
  .agent-group-stale a, .agent-group-new[aria-disabled="true"] { cursor: default; }

  @scope (.overview) {
    /* The empty state moves to the top of the region. */
    .overview-empty { order: -1; }
    /* The shared node stays in the tree with no text while cards exist; at the
       top it would otherwise leave a 24px gap above the list. */
    .overview-empty:empty { display: none; }
    /* 7.2: the compact density gap is exactly the shared 4px list gap. */
    .overview-list { gap: calc(var(--acp-1) + var(--acp-gap)); }
    .card {
      padding: calc(var(--acp-2) + var(--acp-row-y)) var(--acp-3);
      border: 1px solid var(--acp-border);
      border-radius: var(--acp-radius-md);
      background: var(--acp-surface);
      gap: var(--acp-1);
    }
    .card:hover { background: var(--acp-surface-2); }
    .card-title { color: var(--acp-text); font-size: var(--acp-text-md); }
    .card-agent, .card-detail { color: var(--acp-text-2); font-size: var(--acp-text-xs); }
    /* E2 (F16/D6): the activity time rides the card's status line. */
    .card-status > .card-time {
      margin-inline-start: auto; flex: none; color: var(--acp-text-3);
      font-size: var(--acp-text-xs); line-height: var(--acp-leading-tight);
      font-variant-numeric: tabular-nums;
    }
    .card.selected .card-time { color: var(--acp-text-2); }
    .card-state { font-size: var(--acp-text-xs); }
    /* Dot colours come from the shared card rules; working states pulse. */
    .card-state[data-primary="working"]::before,
    .card-state[data-primary="stopping"]::before,
    .card-state[data-primary="connecting"]::before,
    .card-state[data-primary="signing-in"]::before,
    .card-state[data-primary="opening-session"]::before,
    .card-state[data-primary="restoring-session"]::before,
    .card-state[data-primary="creating-session"]::before,
    .card-state[data-primary="cancelling"]::before {
      animation: acp-dot-pulse 1.4s var(--acp-ease) infinite;
    }
    .card-draft, .card-queued, .card-background {
      min-height: 20px; padding: 0 var(--acp-2);
      border-radius: var(--acp-radius-pill);
      background: var(--acp-surface-2); color: var(--acp-text-2);
      font-size: var(--acp-text-xs); font-weight: 500;
    }
    .card-main:focus-visible,
    .card-menu:focus-visible,
    .card-disclosure:focus-visible,
    .card-alert-dismiss:focus-visible { outline: 2px solid var(--acp-focus);
      outline-offset: 2px; }
    .card-menu { min-width: 24px; min-height: 24px; padding: 0 var(--acp-1); border-radius: var(--acp-radius-sm); color: var(--acp-text-2); }
    .card-menu:hover { background: var(--acp-surface-3); color: var(--acp-text); }
    /* Inactivity alert: a bordered row beside the activation button (never
       inside it), with a 24px X. It is one extra line, not a layout shift. */
    .card-alert {
      display: flex;
      align-items: center;
      gap: var(--acp-1);
      min-width: 0;
      padding: var(--acp-1) var(--acp-2);
      border: 1px solid var(--acp-warn);
      border-radius: var(--acp-radius-sm);
      background: var(--acp-warn-soft);
    }
    .card-alert[hidden] { display: none; }
    .card-alert .card-health {
      flex: 1 1 auto;
      min-width: 0;
      color: var(--acp-warn-text);
      font-size: var(--acp-text-xs);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .card-alert-dismiss {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      min-width: 24px;
      height: 24px;
      min-height: 24px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--acp-radius-sm);
      background: transparent;
      color: var(--acp-warn-text);
      font: inherit;
      font-size: var(--acp-text-md);
      line-height: 1;
      cursor: pointer;
    }
    .card-alert-dismiss:hover { background: var(--acp-surface-3); color: var(--acp-text); }
    /* R2-6 (F16): one plain dot. The unread span stays in the tree (and so does
       the sr-only "New activity" text); unread is a semibold title. Child rows
       keep their own dots. */
    .card-title { font-weight: 500; }
    .card-status > .unread-dot { display: none; }
    .card:has(.card-status > .unread-dot:not([hidden])) .card-title { font-weight: 600; }
    /* R2-6 (F16): the queue summary rides the state line, so a request never
       grows the card by a line. */
    .card:has(.card-state[data-primary="needs-input"]) .card-main {
      display: grid; align-items: center;
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-areas: "title title" "agent agent" "status detail";
      column-gap: var(--acp-1);
    }
    .card:has(.card-state[data-primary="needs-input"]) .card-title { grid-area: title; }
    .card:has(.card-state[data-primary="needs-input"]) .card-agent { grid-area: agent; }
    .card:has(.card-state[data-primary="needs-input"]) .card-status { grid-area: status; }
    .card:has(.card-state[data-primary="needs-input"]) .card-detail {
      grid-area: detail; align-self: center; line-height: var(--acp-leading-tight);
    }
    /* Only visible add-ons create a row, so a hidden one adds no gap. */
    .card:has(.card-state[data-primary="needs-input"]) .card-health,
    .card:has(.card-state[data-primary="needs-input"]) .card-descendant { grid-column: 1 / -1; }
    .card:has(.card-state[data-primary="needs-input"]) .card-detail::before {
      content: "·"; margin-inline-end: var(--acp-1); color: var(--acp-text-3);
    }
    /* R2-6 (F12): the rail's own start affordance duplicates the chat head's
       New and the centre empty-state button (shared DOM, CSS only). */
    .overview-start { display: none; }
  }
  /* R2-6 (F12): "0 open" restates the empty state below it. */
  .overview:not(:has(.overview-groups.grouped)):has(.overview-empty:not(:empty)) .overview-counts { display: none; }
  /* R2-6 (F17): the snapshot's focused row is the keyboard owner, not a
     selection — no resting fill; hover and the real focus ring remain. */
  @scope (.agents) {
    /* E2 (F17/D6): the browser agent row's source-scope chip. */
    .row-scope {
      flex: none; max-width: 48%; overflow: hidden; text-overflow: ellipsis;
      padding: 0 var(--acp-2); border: 1px solid var(--acp-border);
      border-radius: var(--acp-radius-pill); background: var(--acp-surface-2);
      color: var(--acp-text-2); font-size: var(--acp-text-xs);
      line-height: var(--acp-leading-tight); white-space: nowrap;
    }
    .agents-row.focused { background: transparent; color: inherit; }
    .agents-row.focused:hover { background: var(--acp-surface-2); }
    .agents-row.focused:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: -2px; }
  }
  /* R2-1 (F5): the one reconnect strip above the transcript. Visibility is
     the shell root's own connection fact; no second writer. */
  .connection-strip {
    display: none; flex: none; align-items: center; gap: var(--acp-2);
    padding: var(--acp-1) var(--acp-4);
    border-block-end: 1px solid var(--acp-border);
    background: var(--acp-surface-2); color: var(--acp-text-2);
    font-size: var(--acp-text-sm); line-height: var(--acp-leading-tight);
  }
  #app[data-connection="reconnecting"] .connection-strip { display: flex; }
  .connection-strip .acp-icon { flex: none; animation: acp-spin 1.2s linear infinite; }
  /* Round 3: at ≤600px the chat head is one row — title (ellipsis), state
     chip and the one overflow menu; the old action clusters move inside it. */
  @media (max-width: 600px) {
    #chat-region-head {
      display: flex; flex-wrap: nowrap; align-items: center;
      gap: var(--acp-2); height: auto; min-height: 40px; padding: 0 var(--acp-3);
    }
    #chat-region-title { order: 1; flex: 1 1 auto; min-width: 0; max-width: none; }
    #chat-state-chip { order: 2; flex: none; }
    #chat-subtitle { display: none; }
    /* Keep the View menu in the tree and positioned against the head while
       the standalone eye toggle and action buttons are hidden. */
    #chat-head-tools { display: contents; }
    #files-toggle, #chat-sidebar-toggle, #chat-view-toggle { display: none; }
    #chat-actions { display: none; }
    /* The tab bar carries Projects and its own More with the rest of the
       header menu, so the header's More would only repeat it. */
    #header-more { display: none; }
    #chat-head-more { display: inline-flex; order: 3; flex: none; color: var(--acp-text-2); }
    #chat-head-more:hover { background: var(--acp-surface-2); color: var(--acp-text); }
    #chat-view-menu {
      position: absolute; inset-block-start: calc(100% + var(--acp-2)); inset-inline-end: var(--acp-3);
      z-index: 30; min-width: min(232px, calc(100vw - 24px)); max-width: calc(100vw - 24px);
    }
    .chat-head-menu { inset-inline-end: var(--acp-3); min-width: min(200px, calc(100vw - 24px)); }
    .strip-more-menu {
      inset-block-start: auto; inset-block-end: calc(100% + var(--acp-2));
      inset-inline-end: var(--acp-2); min-width: min(200px, calc(100vw - 16px));
    }
    /* Composer: attach and session options on the left, send on the right,
       all on one row. Inline pickers stay reachable by scrolling the control
       strip; the options opener leads it because it is the one action. */
    #app .composer .composer-actions {
      flex-wrap: nowrap; align-items: center; justify-content: flex-start;
      gap: var(--ui-space-sm);
    }
    #app .composer .composer-actions > .composer-attach { order: 0; flex: none; }
    #app .composer .composer-actions > [data-role="status-bar"] {
      order: 1; flex: 1 1 auto; min-width: 0; width: auto;
      flex-direction: row; align-items: center; justify-content: flex-start;
      gap: var(--ui-space-xs);
    }
    #app .composer [data-role="status-bar"] .status-controls {
      flex-direction: row; flex-wrap: nowrap; align-items: center; justify-content: flex-start;
      flex: 1 1 auto; min-width: 0; gap: var(--ui-space-xs);
      overflow-x: auto; scrollbar-width: none;
    }
    #app .composer [data-role="status-bar"] .status-controls::-webkit-scrollbar { display: none; }
    #app .composer [data-role="status-bar"] .status-controls > [data-role="options-opener"] { order: -1; flex: none; }
    #app .composer [data-role="status-bar"] .status-controls > .session-control-group { flex: 0 0 auto; min-width: 0; }
    #app .composer [data-role="status-bar"] .status-controls .session-control-group > .model-picker { min-width: 0; }
    #app .composer [data-role="status-bar"] .status-controls .model-picker-input { width: auto; max-width: 100%; box-sizing: border-box; }
    #app .composer [data-role="status-bar"] .status-stats { display: none; }
  }
  @media (forced-colors: active) {
    .connection-strip { border-color: CanvasText; background: Canvas; color: CanvasText; forced-color-adjust: auto; }
    .row-scope { border: 1px solid CanvasText; background: Canvas; color: CanvasText; forced-color-adjust: auto; }
    #chat-view-menu { border-color: CanvasText; forced-color-adjust: auto; }
    .header-more-menu { border-color: CanvasText; forced-color-adjust: auto; }
    #projects-toggle.project-switcher[aria-expanded="true"],
    #shell-header-actions .acp-icon-btn[aria-expanded="true"] {
      outline: 2px solid Highlight; outline-offset: -2px; forced-color-adjust: auto;
    }
    #attention .acp-chip { border: 1px solid CanvasText; forced-color-adjust: auto; }
    .card-state::before { background: CanvasText; forced-color-adjust: auto; }
    .card.selected { border-color: CanvasText; }
    .card-alert { border-color: CanvasText; background: Canvas; forced-color-adjust: auto; }
    .card-alert .card-health { color: CanvasText; forced-color-adjust: auto; }
    .card-alert-dismiss {
      border-color: ButtonBorder;
      background: ButtonFace;
      color: ButtonText;
      forced-color-adjust: auto;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .card-state::before { animation: none; }
    .connection-strip .acp-icon { animation: none; }
  }
`;
