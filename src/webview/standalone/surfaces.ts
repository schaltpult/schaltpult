// Refreshed secondary surfaces: empty states, launcher, drawers, Files, diagnostics.
// Split from standaloneStyles.ts, which composes the sheet.

/** The secondary surfaces — empty states, the launcher
 * cards, the Projects drawer, Files, Diagnostics, and the Settings /
 * configuration chips. Appended last; every rule is standalone-only. */
export const REFRESH_SURFACES = `
  /* Round 3: the chat empty surface is a centred block about a third down the
     region; the start page's recent list and inline open-folder form lead. */
  [data-role="chat-empty"] {
    flex: 1 1 auto; min-height: 0; overflow-y: auto;
    display: flex; justify-content: center; align-items: flex-start;
    width: 100%; max-width: none; box-sizing: border-box;
    padding-block-start: max(var(--acp-4), calc((100dvh - var(--shell-header-height, 44px) - var(--shell-bar-height, 28px) - 40px) / 3));
    padding-block-end: var(--acp-8);
    padding-inline: var(--acp-6);
  }
  [data-role="chat-empty"] .acp-empty { width: 100%; max-width: 640px; }
  [data-role="chat-empty"] .acp-empty-start { display: grid; gap: var(--acp-4); width: 100%; min-width: 0; }
  .acp-empty-open { display: grid; gap: var(--acp-2); width: 100%; min-width: 0; }
  .acp-empty-open-label { font-size: var(--acp-text-sm); font-weight: 500; color: var(--acp-text-2); }
  .acp-empty-open-row { display: flex; flex-wrap: wrap; gap: var(--acp-2); align-items: center; width: 100%; }
  .acp-empty-open-row input { flex: 1 1 180px; min-width: 0; }
  .acp-empty-open-message {
    margin: 0; min-height: 0; font-size: var(--acp-text-sm); color: var(--acp-text-2);
    overflow-wrap: anywhere;
  }
  .acp-empty-open-message:empty { display: none; }
  .acp-empty-open-message[data-result="refused"] { color: var(--acp-bad); }
  .acp-empty-manage {
    justify-self: start; min-height: 24px; padding: 0 var(--acp-2);
    font-size: var(--acp-text-sm); color: var(--acp-text-2);
  }
  @media (max-width: 600px) {
    [data-role="chat-empty"] { padding-inline: var(--acp-4); }
  }
  /* No open project: the rail's empty regions collapse to their headings, no split. */
  #app:is([data-project=""], :not([data-project])) #shell-rail {
    grid-template-rows: auto auto; align-content: start;
  }
  #app:is([data-project=""], :not([data-project])) #rail-split { display: none; }
  #app:is([data-project=""], :not([data-project])) #running-region:has(.overview-empty:not(:empty)) .region-body,
  #app:is([data-project=""], :not([data-project])) #agents-region:has(.agents-list:empty) .region-body {
    display: none;
  }

  /* 6.1: the recent-project rows of the empty state (the primitive itself is shared: componentStyles.ts). */
  .acp-empty-recents { display: grid; gap: var(--acp-2); width: 100%; }
  .acp-empty-recent {
    display: grid; grid-template-columns: minmax(0, 1fr) auto;
    gap: 2px var(--acp-3); align-items: center; width: 100%; min-height: 44px;
    padding: var(--acp-2) var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-md);
    background: var(--acp-surface); color: var(--acp-text);
    font: inherit; text-align: start; cursor: pointer;
  }
  .acp-empty-recent:hover, #recents li[data-project-id]:hover { background: var(--acp-surface-2);
    border-color: var(--acp-border-strong); }
  .acp-empty-recent-name {
    min-width: 0; font-size: var(--acp-text-md); font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .acp-empty-recent-path {
    grid-column: 1; min-width: 0; font-family: var(--acp-font-mono);
    font-size: var(--acp-text-xs); color: var(--acp-text-2);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .acp-empty-recent-meta {
    grid-column: 2; grid-row: 1 / span 2; justify-self: end;
    font-size: var(--acp-text-xs); color: var(--acp-text-2);
  }
  .acp-empty-recent .acp-chip { grid-column: 2; grid-row: 1; justify-self: end; }
  .acp-empty-recent .acp-chip + .acp-empty-recent-meta { grid-row: 2; }
  [data-role="files-content"] .acp-empty { padding: var(--acp-4); font-family: var(--acp-font-sans); }

  /* 6.2: launcher agent cards, directory chip and both-way select sync. */
  /* Round 3: the launcher shares the start page's centred 640px content column. */
  [data-role="launcher"] { max-width: calc(640px + 2 * var(--acp-6)); width: 100%; box-sizing: border-box;
    margin-inline: auto;
    padding: var(--acp-6); gap: var(--acp-3); min-height: 0; overflow-y: auto; }
  [data-role="launcher"] .launcher-label { font-size: var(--acp-text-sm); font-weight: 500; color: var(--acp-text-2); }
  #launcher-agent {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
  }
  .launcher-agents {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--acp-2); min-width: 0;
  }
  .launcher-agents[hidden] { display: none; }
  .launcher-agent {
    display: grid; grid-template-columns: auto minmax(0, 1fr) auto;
    gap: var(--acp-1) var(--acp-2); align-items: center;
    min-height: 44px; padding: var(--acp-2) var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-md);
    background: var(--acp-surface); color: var(--acp-text);
    font: inherit; text-align: start; cursor: pointer;
  }
  .launcher-agent:hover { background: var(--acp-surface-2); }
  .launcher-agent[aria-checked="true"] {
    border-color: var(--acp-accent);
    box-shadow: inset 0 0 0 1px var(--acp-accent), var(--acp-shadow-1);
  }
  .launcher-agent-icon { grid-row: 1 / span 2; display: inline-flex; color: var(--acp-accent-text); }
  .launcher-agent-name {
    min-width: 0; font-size: var(--acp-text-md); font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .launcher-agent-desc {
    grid-column: 2 / -1; min-width: 0; font-size: var(--acp-text-xs);
    color: var(--acp-text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .launcher-agent-scope { justify-self: end; }
  .launcher-directory-chip {
    display: flex; align-items: center; gap: var(--acp-2); min-width: 0;
    padding: var(--acp-1) var(--acp-2) var(--acp-1) var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-sm);
    background: var(--acp-surface-2);
  }
  .launcher-directory-chip[hidden] { display: none; }
  .launcher-directory-chip-path {
    flex: 1 1 auto; min-width: 0; font-family: var(--acp-font-mono);
    font-size: var(--acp-text-xs); color: var(--acp-text-2);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .launcher-directory-chip .acp-btn { flex: none; min-height: 24px; padding: 0 var(--acp-2); }
  [data-role="launcher-actions"] { align-items: center; flex-wrap: wrap; }
  @media (max-width: 600px) {
    [data-role="launcher"] { padding: var(--acp-4); }
  }

  /* Username/password sign-in: a compact centered form in the chat body. */
  .login-surface { display: grid; place-items: center; padding: var(--acp-6); }
  .login-surface[hidden] { display: none; }
  [data-role="login-form"] {
    display: grid; gap: var(--acp-3); width: 100%; max-width: 360px; box-sizing: border-box;
    padding: var(--acp-5); border: 1px solid var(--acp-border);
    border-radius: var(--acp-radius-md); background: var(--acp-surface);
  }
  [data-role="login-form"] h2 { margin: 0; font-size: var(--acp-text-xl); font-weight: 600; }
  [data-role="login-form"] label { font-size: var(--acp-text-sm); font-weight: 500; color: var(--acp-text-2); }
  [data-role="login-form"] input {
    width: 100%; min-height: 32px; padding: var(--acp-1) var(--acp-2); box-sizing: border-box;
    border: 1px solid var(--vscode-input-border); border-radius: var(--acp-radius-sm);
    background: var(--vscode-input-background); color: var(--vscode-input-foreground); font: inherit;
  }
  [data-role="login-form"] input:focus {
    outline: none; border-color: var(--acp-accent); box-shadow: 0 0 0 1px var(--acp-accent);
  }
  [data-role="login-form"] input:disabled, [data-role="login-submit"]:disabled { opacity: 0.6; cursor: default; }
  [data-role="login-error"] { margin: 0; font-size: var(--acp-text-sm); color: var(--vscode-inputValidation-errorBorder); overflow-wrap: anywhere; }
  [data-role="login-error"][hidden] { display: none; }
  @media (max-width: 600px) {
    .login-surface { padding: var(--acp-4); }
    [data-role="login-form"] { padding: var(--acp-4); }
  }

  /* 6.3: Projects drawer. */
  #projects-shell { gap: var(--acp-3); padding: var(--acp-4); }
  /* R2-7 (F6/F7): the lock sentence leads, then the project list, then the
     collapsed add form. A tab that is not in a conversation hides the
     sentence and the disclosure, so the add form stays the main action. */
  #projects-shell #project-form-lock { order: 0; }
  #projects-shell #recents { order: 1; }
  #projects-shell #catalog-error { order: 2; }
  #projects-shell #project-form-toggle { order: 3; align-self: start; }
  #projects-shell #project-message { order: 5; }
  #projects-shell #canonical-dir { order: 6; }
  /* R2-7 (F7): an empty saved-projects section is nothing, divider included. */
  #projects-shell #recents[hidden] { display: none; }
  #projects-shell:has(#recents[hidden]) #project-form { border-top: 0; padding-top: 0; }
  #projects-shell #project-form[hidden] { display: none; }
  /* The disclosure button already says "Add a project", so the form does not
     repeat it. Without the button (no conversation) the heading is the only
     title, so it stays in the DOM. */
  #projects-shell #project-form-toggle:not([hidden]) ~ #project-form #project-form-heading { display: none; }
  /* R2-7 (F6): a disabled Open never keeps the accent fill — the same muted
     treatment as stage R2-1's gated controls. */
  #projects-shell #select-project:disabled,
  #projects-shell #select-project:disabled:hover {
    border-color: var(--acp-border);
    background: var(--acp-surface-2);
    color: var(--acp-text-2);
    box-shadow: none;
    cursor: not-allowed;
  }
  #projects-shell #directory:disabled {
    border-color: var(--acp-border);
    background: var(--acp-surface-2);
    color: var(--acp-text-2);
    cursor: not-allowed;
  }
  /* R2-7 (F7): with a Current row, the separate "Selected project" line and
     its canonical path only repeat it. They stay in the tree for the status
     role and the existing specs, but never paint. A detail error is a fact
     and stays visible. */
  #projects-shell[data-current-project="true"] #canonical-dir,
  #projects-shell[data-current-project="true"] #project-message[data-result="selected"]:not([data-detail-error="true"]) {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
  /* The duplicate link stays in the tree for the specs but is not a second
     visible title; the higher-specificity panel rule is overridden here. */
  #projects-shell #projects-link {
    position: absolute; width: 1px; height: 1px; min-height: 0; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
  }
  /* Still in the tab order: it must be visible while it holds keyboard focus. */
  #projects-shell #projects-link:focus-visible {
    position: static; width: auto; height: auto; min-height: 32px; margin: 0; overflow: visible; clip: auto;
    align-self: start;
  }
  #project-form-heading { margin: 0; font-size: var(--acp-text-lg); font-weight: 600; line-height: var(--acp-leading-tight); }
  #recents li[data-project-id] { display: grid; grid-template-columns: minmax(0, 1fr) auto; min-width: 0;
    position: relative;
    border: 1px solid var(--vscode-panel-border); padding: calc(var(--acp-3) + var(--acp-row-y));
    padding-inline-end: calc(var(--acp-2) + 32px);
    gap: 2px var(--acp-2); background: var(--acp-surface); border-color: var(--acp-border);
    border-radius: var(--acp-radius-md); }
  /* Round 3: "Open in new tab" is the row's top-right icon action, revealed on
     hover/focus; touch devices without hover always show it. */
  #recents .open-in-new-tab {
    position: absolute; inset-block-start: var(--acp-2); inset-inline-end: var(--acp-2);
    width: 28px; min-width: 28px; height: 28px; min-height: 28px; padding: 0;
    border: 1px solid transparent; border-radius: var(--acp-radius-sm);
    background: transparent; box-shadow: none; color: var(--acp-text-2);
    opacity: 0; transition: opacity var(--acp-fast) var(--acp-ease), background var(--acp-fast) var(--acp-ease);
  }
  #recents li[data-project-id]:hover .open-in-new-tab,
  #recents li[data-project-id]:focus-within .open-in-new-tab,
  #recents .open-in-new-tab:focus-visible { opacity: 1; }
  #recents .open-in-new-tab:hover { background: var(--acp-surface-2); color: var(--acp-text); }
  @media (hover: none) {
    #recents .open-in-new-tab { opacity: 1; }
  }
  #recents .recents-name { font-size: var(--acp-text-md); font-weight: 600; }
  #recents .recents-path { font-family: var(--acp-font-mono); font-size: var(--acp-text-xs); color: var(--acp-text-2); }
  #recents .recents-last-opened, [data-role="diagnostic-time"] { font-size: var(--acp-text-xs);
    color: var(--acp-text-2); }
  #recents .acp-chip { align-self: start; }
  #recents .recents-current { justify-self: end; }
  #recents [data-badge] { padding: 0 var(--acp-2); background: var(--acp-surface); color: var(--acp-text-2); border: 1px solid var(--acp-border); }
  #recents [data-badge="missing"] { background: var(--acp-warn-soft); border-color: transparent; color: var(--acp-warn-text); }
  #shell-drawer:not([hidden]) { animation: acp-drawer-slide var(--acp-med) var(--acp-ease); }
  @keyframes acp-drawer-slide {
    from { transform: translateX(16px); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }

  /* 6.4: Files head and tree. */
  /* One left rail: the head, the tree rows and the content path all inset 8px,
     so the title, the first row's icon and the content path share one x. */
  #files-head { flex-wrap: nowrap; gap: var(--acp-2); padding: 0 var(--acp-2); }
  /* The title never shrinks; the root-path chip absorbs the shrink so a narrow
     drawer keeps "Files" whole. */
  #files-heading { flex: 0 0 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #files-root-label {
    flex: 1 1 auto; min-width: 0; max-width: 16ch; padding: 2px var(--acp-2);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-pill);
    background: var(--acp-surface-2); color: var(--acp-text-2);
  }
  #files-controls { display: flex; margin-inline-start: auto; flex: none; flex-wrap: nowrap; gap: var(--acp-1); }
  #files-controls .acp-icon-btn { color: var(--acp-text-2); }
  #files-controls .acp-icon-btn[aria-pressed="true"] {
    background: var(--acp-accent-soft); color: var(--acp-accent-text);
  }
  #files-tree [role="treeitem"] { gap: var(--acp-1); padding: 0 var(--acp-2); }
  #files-tree .files-row-chevron { color: var(--acp-text-3); }
  #files-tree .files-row-icon { display: inline-flex; flex: none; color: var(--acp-text-3); }
  #files-tree [data-kind="dir"] .files-row-icon { color: var(--acp-accent-text); }
  #files-tree .files-row-name { flex: 1 1 auto; min-width: 0; }
  #files-tree .files-row-badge {
    flex: none; display: inline-flex; align-items: center; justify-content: center;
    min-width: 14px; height: 14px; padding: 0 3px; box-sizing: border-box;
    border-radius: 3px; background: var(--acp-warn-soft); color: var(--acp-warn-text);
    font-family: var(--acp-font-mono); font-size: 10px; font-weight: 600; line-height: 1;
  }
  #files-tree .files-row-dot { flex: none; width: 6px; height: 6px; border-radius: 50%;
    background: var(--acp-warn-text); }
  .files-content-actions .acp-icon-btn { color: var(--acp-text-2); font-family: var(--vscode-font-family); }
  .files-content-actions .acp-icon-btn[aria-pressed="true"] {
    background: var(--acp-accent-soft); color: var(--acp-accent-text);
  }
  #files-content .files-state-heading { color: var(--acp-text); }
  #files-content .files-state[data-tone="error"] .files-state-heading,
  #files-tree-state .files-state[data-tone="error"] .files-state-heading { color: var(--acp-bad); }

  /* 6.5: Diagnostics toolbar, project groups and the entry grid. */
  [data-role="diagnostics-filter-bar"] {
    position: sticky; top: 0; z-index: 1;
    display: flex; flex-wrap: wrap; gap: var(--acp-1);
    margin: 0 0 var(--acp-2); padding: var(--acp-2) 0;
    background: var(--acp-surface); border-bottom: 1px solid var(--acp-border);
  }
  [data-role="diagnostics-filter-bar"][hidden] { display: none; }
  [data-role="diagnostics-filter"] { min-height: 28px; padding: 0 var(--acp-2); }
  [data-role="diagnostics-filter"][aria-pressed="true"] {
    background: var(--acp-accent-soft); border-color: transparent; color: var(--acp-accent-text);
  }
  #diagnostics [data-role="diagnostics-entries"] { display: flex; flex-direction: column; gap: var(--acp-4); }
  #diagnostics [data-role="diagnostic-group"] { margin: 0; }
  #diagnostics [data-role="diagnostic-project"] {
    margin: 0 0 var(--acp-2); font-family: var(--acp-font-mono); font-size: var(--acp-text-xs);
    font-weight: 600; color: var(--acp-text-2); overflow-wrap: anywhere;
  }
  #diagnostics .diagnostic-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--acp-2); }
  #diagnostics [data-role="diagnostic-entry"] {
    display: grid; gap: var(--acp-1); padding: calc(var(--acp-2) + var(--acp-row-y)) var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-sm);
    background: var(--acp-surface-2);
  }
  #diagnostics [data-role="diagnostic-entry"][hidden] { display: none; }
  /* "Details" on a message: the entry it names. */
  #diagnostics [data-role="diagnostic-entry"][data-focused="true"] { border-color: var(--acp-accent); }
  #diagnostics [data-role="diagnostic-group"][hidden] { display: none; }
  [data-role="diagnostic-meta"] { display: flex; flex-wrap: wrap; align-items: center; gap: var(--acp-1); }
  #diagnostics [data-role="diagnostic-line"] { color: var(--acp-text); }

  /* 6.6: status lines and scope badges join the component layer. */
  #settings-status, #configuration-status {
    justify-self: start; width: fit-content; max-width: 100%; white-space: normal;
    text-align: start; line-height: var(--acp-leading);
  }
  #settings-status .acp-icon, #configuration-status .acp-icon { flex: none; }

  @media (forced-colors: active) {
    .acp-empty-icon, .launcher-agent[aria-checked="true"], .launcher-directory-chip,
    #files-root-label, [data-role="diagnostics-filter"][aria-pressed="true"] {
      border: 1px solid CanvasText; forced-color-adjust: auto;
    }
    #recents .open-in-new-tab { border-color: ButtonBorder; forced-color-adjust: auto; }
    #projects-shell #select-project:disabled,
    #projects-shell #directory:disabled {
      border-color: GrayText; background: ButtonFace; color: GrayText; forced-color-adjust: auto;
    }
    .launcher-agent[aria-checked="true"] { outline: 2px solid Highlight; outline-offset: 2px; }
    [data-role="diagnostics-filter"][aria-pressed="true"] { outline: 2px solid Highlight; outline-offset: -2px; }
  }
  @media (prefers-reduced-motion: reduce) {
    #shell-drawer:not([hidden]) { animation: none; }
  }
`;
