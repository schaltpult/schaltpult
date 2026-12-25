// The chat's presentation: transcript rows, cards, code chrome, composer card, slash popup.
// One stylesheet for both hosts (composed into PANEL_RULES). Rules reference `--ui-*` tokens
// only; each host maps them in uiTokens.ts. Moved from the browser's REFRESH_CHAT and
// REFRESH_COMPOSER layers; the `data-presentation="refreshed"` gate is gone because both
// hosts render the refreshed markup now.

/** Transcript and cards. Consecutive tool rows form one card without a wrapper element:
 * the timeline orders rows by its direct children, so grouping is drawn with
 * adjacent-sibling and :has() selectors. */
export const CHAT_TRANSCRIPT_RULES = `
  @keyframes acp-spin { to { transform: rotate(360deg); } }
  @scope (.chat-mount) {
    /* 3b.2: one card segment per row; the run end restores the bottom edge. */
    .row.tool {
      margin-block: var(--ui-space-md) 0;
      padding: var(--ui-row-pad-y) var(--ui-space-lg);
      min-height: 32px;
      background: var(--ui-surface-widget);
      border: 1px solid var(--ui-border);
      border-block-end-width: 0;
      border-radius: var(--ui-radius-card);
    }
    .row.tool:hover { background: var(--ui-surface-sunken); }
    /* A row that follows another row of the run joins it: no gap, square top.
       A failure notice only belongs to the run when tools sit on both sides. */
    .row.tool + .row.tool,
    .row.tool + .row.tool-failure + .row.tool {
      margin-block-start: 0;
      border-start-start-radius: 0;
      border-start-end-radius: 0;
    }
    /* Rows that continue below keep square inner corners. */
    .row.tool:has(+ .row.tool),
    .row.tool:has(+ .row.tool-failure + .row.tool) {
      border-end-start-radius: 0;
      border-end-end-radius: 0;
    }
    .row.tool:not(:has(+ .row.tool)):not(:has(+ .row.tool-failure + .row.tool)) {
      border-block-end-width: 1px;
      margin-block-end: var(--ui-space-md);
    }

    /* 3b.1: chevron | kind icon | mono title (1fr, ellipsis) | diff stat | chip. */
    .row.tool .tool-toggle {
      display: grid;
      grid-template-columns: 12px 16px minmax(0, 1fr) auto auto;
      align-items: center;
      gap: var(--ui-space-md);
      width: 100%;
      min-height: 32px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--ui-text-muted);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .row.tool .tool-toggle:focus-visible,
    [data-role="timeline"] > .row.thought .thought-toggle:focus-visible {
      outline: 2px solid var(--ui-focus);
      outline-offset: -2px;
    }
    /* Every grid item is placed explicitly: the chip must stay in the last
       explicit column even when the diff stat is hidden. */
    .row.tool .tool-toggle > .toggle-glyph { grid-column: 1; grid-row: 1; }
    .row.tool .tool-toggle > .acp-icon {
      grid-column: 2;
      grid-row: 1;
      color: var(--ui-text-muted);
    }
    /* A finished call carries no pill: the kind icon turns ok-green and the
       word "done" stays as visually hidden text (D-32). */
    .row.tool .tool-toggle > .acp-icon.kind-ok { color: var(--ui-success); }
    .row.tool .tool-toggle:not(:has(.acp-chip)) {
      grid-template-columns: 12px 16px minmax(0, 1fr) auto;
    }
    .row.tool .toggle-glyph {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 12px;
      height: 16px;
      color: var(--ui-text-subtle);
    }
    .row.tool .tool-toggle > .sr-only { grid-area: 1 / 1; }
    /* The mono title's line box sits ~1px above its caps (font ascent/descent are not
       symmetric about the cap height): trim the box to cap height and baseline so the
       grid's align-items: center centres the glyphs. Where unsupported, nothing trims. */
    .row.tool .tool-toggle > .tool-target { text-box: trim-both cap alphabetic; }
    .row.tool .status-running .acp-icon { animation: acp-spin 1s linear infinite; }

    /* 3b.2: the expanded body aligns under the mono title. */
    .row.tool .tool-body {
      padding-block-end: var(--ui-space-md);
      padding-inline-start: calc(var(--ui-space-lg) + 12px + var(--ui-space-md) + 16px + var(--ui-space-md));
    }
    .row.tool .tool-body .content {
      font-size: var(--ui-text-compact);
      color: var(--ui-text-muted);
    }

    /* 3b.3: the row's actions use the component look without new classes. */
    .row.tool :is(.copy-btn, .loc, .review-diff, .disclosure .toggle) {
      display: inline-flex;
      align-items: center;
      gap: var(--ui-space-xs);
      min-height: 24px;
      padding: 0 var(--ui-space-md);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-control);
      background: var(--ui-surface-panel);
      color: var(--ui-text-muted);
      font-size: var(--ui-text-xs);
      font-weight: 500;
      line-height: var(--ui-leading-tight);
      text-align: left;
      cursor: pointer;
    }
    .row.tool :is(.copy-btn, .loc, .review-diff, .disclosure .toggle):hover {
      background: var(--ui-surface-sunken);
      border-color: var(--ui-border-strong);
      color: var(--ui-text);
    }
    .row.tool :is(.copy-btn, .loc, .review-diff):disabled {
      cursor: default;
      opacity: .6;
    }

    /* 3b.4: a hidden failed call's notice is a bad-soft card. */
    .row.tool-failure {
      display: flex;
      align-items: center;
      gap: var(--ui-space-md);
      min-height: 32px;
      margin-block: var(--ui-space-md);
      padding: var(--ui-space-xs) var(--ui-space-lg);
      background: var(--ui-error-soft);
      border: 1px solid var(--ui-error);
      border-radius: var(--ui-radius-card);
      color: var(--ui-text);
    }
    .row.tool-failure > .acp-icon { flex: none; color: var(--ui-error); }
    .row.tool + .row.tool-failure:has(+ .row.tool) {
      margin-block: 0;
      border-color: var(--ui-border);
      border-radius: 0;
      border-block-end-width: 0;
    }

    /* Round 3: a run of finished tool calls folds into one summary row. The
       summary is the disclosure button; the original rows stay mounted inside
       the body and are reused when the run expands. */
    [data-role="timeline"] > .row.tool-run {
      margin-block-end: var(--ui-space-md);
      background: var(--ui-surface-widget);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-card);
    }
    .row.tool-run .tool-run-summary {
      display: grid;
      grid-template-columns: 12px 16px minmax(0, 1fr);
      align-items: center;
      gap: var(--ui-space-md);
      width: 100%;
      min-height: 32px;
      padding: var(--ui-row-pad-y) var(--ui-space-lg);
      border: 0;
      background: transparent;
      color: var(--ui-text-muted);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .row.tool-run .tool-run-summary:focus-visible {
      outline: 2px solid var(--ui-focus);
      outline-offset: -2px;
    }
    .row.tool-run .tool-run-summary > .toggle-glyph {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 12px;
      height: 16px;
      color: var(--ui-text-subtle);
    }
    .row.tool-run .tool-run-summary > .acp-icon { color: var(--ui-text-muted); }
    .row.tool-run .tool-run-content {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--ui-text-muted);
      font-size: var(--ui-text-compact);
      line-height: var(--ui-leading-normal);
    }
    .row.tool-run .tool-run-count {
      color: var(--ui-text);
      font-family: var(--ui-font-mono);
      font-weight: 500;
    }
    .row.tool-run .tool-run-content .tool-diffstat {
      display: inline-flex;
      vertical-align: baseline;
      gap: var(--ui-space-xs);
      font-family: var(--ui-font-mono);
      font-size: var(--ui-text-xs);
    }
    .row.tool-run .tool-run-content .diffstat-add { color: var(--ui-success); }
    .row.tool-run .tool-run-content .diffstat-del { color: var(--ui-failed); }
    .row.tool-run .tool-run-kinds { color: var(--ui-text-muted); }
    .row.tool-run .tool-run-rows { border-block-start: 1px solid var(--ui-border); }
    .row.tool-run .tool-run-rows[hidden] { display: none; }
    .row.tool-run .tool-run-rows > .row.tool {
      margin-block: 0;
      min-height: 32px;
      padding: var(--ui-row-pad-y) var(--ui-space-lg);
      background: transparent;
      border: 0;
      border-radius: 0;
    }
    .row.tool-run .tool-run-rows > .row.tool + .row.tool { border-block-start: 1px solid var(--ui-border); }
    .row.tool-run .tool-run-rows > .row.tool:hover { background: var(--ui-surface-sunken); }
    .row.tool-run .tool-run-rows > .row.tool:last-child {
      border-end-start-radius: var(--ui-radius-card);
      border-end-end-radius: var(--ui-radius-card);
    }

    /* 3c.2/3c.5: the unified diff. One text-only flex line per row, a numeric
       gutter, and the op column that stays readable in forced colors. */
    .diff-unified {
      box-sizing: border-box;
      margin: var(--ui-space-md) 0;
      padding: var(--ui-space-xs) 0;
      max-height: 320px;
      overflow: auto;
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-panel);
      color: var(--ui-text-muted);
      font-family: var(--ui-font-mono);
      font-size: var(--ui-text-compact);
      line-height: 1.5;
      white-space: pre;
    }
    .diff-unified .diff-line { display: flex; width: max-content; min-width: 100%; }
    .diff-unified .diff-line[data-op="+"] { background: var(--ui-diff-add-bg); color: var(--ui-diff-add-fg); }
    .diff-unified .diff-line[data-op="-"] { background: var(--ui-diff-del-bg); color: var(--ui-diff-del-fg); }
    .diff-unified .diff-ln {
      flex: none;
      min-width: 3ch;
      padding: 0 var(--ui-space-xs);
      text-align: right;
      color: var(--ui-text-subtle);
      user-select: none;
    }
    .diff-unified .diff-op { flex: none; width: 1ch; padding-inline-end: var(--ui-space-xs); user-select: none; }
    .diff-unified .diff-text { flex: none; padding-inline-end: var(--ui-space-lg); }
    .diff-unified .diff-hunk-sep {
      padding: 0 var(--ui-space-lg);
      border-block: 1px dashed var(--ui-border);
      color: var(--ui-text-subtle);
      user-select: none;
    }
    .diff-unified .diff-note {
      padding: var(--ui-space-xs) var(--ui-space-md);
      color: var(--ui-text-muted);
      font-family: var(--ui-font-ui);
      white-space: normal;
    }

    /* 3c.4: the captured viewer's mode toggle and its unified body. The
       viewer already caps its own height, so the inner body never scrolls
       twice. */
    .diff-view-mode {
      align-self: flex-start;
      min-height: 24px;
      padding: 0 var(--ui-space-md);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-control);
      background: transparent;
      color: var(--ui-text-muted);
      font-size: var(--ui-text-xs);
      font-weight: 500;
      text-box: trim-both cap alphabetic; /* centre the caps, not the line box (see .tool-target) */
      cursor: pointer;
    }
    .diff-view-mode:hover { background: var(--ui-surface-widget); color: var(--ui-text); }
    .diff-view-mode[hidden] { display: none; }
    /* "Find in this chat" floats over the transcript, beside its scrollbar. */
    .find-bar {
      position: absolute; z-index: 2; inset-block-start: var(--ui-space-sm);
      inset-inline-end: calc(var(--chat-scrollbar-width, 0px) + var(--ui-space-md));
      display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--ui-space-xs); box-sizing: border-box;
      max-width: calc(100% - 2 * var(--ui-space-md)); padding: var(--ui-space-xs) var(--ui-space-sm);
      border: 1px solid var(--ui-border-strong); border-radius: var(--ui-radius-md);
      background: var(--ui-surface-widget); color: var(--ui-text); box-shadow: var(--ui-elevation-raised);
    }
    .find-input {
      flex: 1 1 12em; min-width: 5em; width: 12em; padding: var(--ui-space-xs) var(--ui-space-sm);
      border: 0; background: transparent; color: inherit; font: inherit;
    }
    .find-input:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -1px; }
    .find-count { flex: none; white-space: nowrap; color: var(--ui-text-muted); font-size: var(--ui-text-xs); }
    .find-button {
      display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0;
      border: 0; border-radius: var(--ui-radius-md); background: transparent; color: inherit; cursor: pointer;
    }
    .find-button:hover { background: var(--ui-hover); }
    .find-button:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -1px; }
    [data-find-row] { outline: 2px solid var(--ui-focus); outline-offset: 2px; }
    ::highlight(chat-find) { background-color: color-mix(in srgb, var(--ui-focus) 35%, transparent); }
    ::highlight(chat-find-current) { background-color: #ffd33d; color: #000; }
    /* "Review changes" covers the transcript, not the composer. */
    .review-panel {
      position: absolute; inset: 0; z-index: 2;
      display: flex; flex-direction: column; min-height: 0;
      background: var(--ui-surface-panel); color: var(--ui-text);
      border-block-start: 1px solid var(--ui-border);
    }
    .review-head {
      display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-md);
      padding: var(--ui-space-md) var(--ui-space-lg);
      border-block-end: 1px solid var(--ui-border);
    }
    /* Not only covered: some themes have no panel background. */
    .middle:has(> .review-panel) > :not(.review-panel) { visibility: hidden; }
    .review-panel .tool-diffstat { display: inline-flex; flex: none; gap: var(--ui-space-xs); font-family: var(--ui-font-mono); font-size: var(--ui-text-compact); }
    .review-panel .tool-diffstat[hidden] { display: none; }
    .review-panel .diffstat-add { color: var(--ui-success); }
    .review-panel .diffstat-del { color: var(--ui-failed); }
    .row.tool.review-edit .diff-head { justify-content: flex-end; margin: 0; }
    .prompt-search .review-title { flex: 1; }
    .prompt-search-input {
      margin: var(--ui-space-md) var(--ui-space-lg) 0; padding: var(--ui-space-sm) var(--ui-space-md);
      border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md);
      background: var(--ui-surface-widget); color: var(--ui-text); font: inherit;
    }
    .prompt-search-input:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -1px; }
    .prompt-search > .review-note { margin: var(--ui-space-sm) var(--ui-space-lg) 0; }
    .prompt-row { padding: var(--ui-space-sm) var(--ui-space-md); border-radius: var(--ui-radius-md); cursor: pointer; }
    .prompt-row:hover, .prompt-row[aria-selected="true"] { background: var(--ui-hover); }
    .prompt-row[aria-selected="true"] { box-shadow: inset 2px 0 var(--ui-focus); }
    .prompt-row-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; }
    .prompt-row-line { -webkit-line-clamp: 1; }
    .prompt-row-about { color: var(--ui-text-muted); font-size: var(--ui-text-xs); }
    .saved-prompt-form { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-md); padding: var(--ui-space-md) var(--ui-space-lg) 0; }
    .saved-prompt-form > .prompt-search-input { flex: 1; min-width: 10em; margin: 0; }
    .saved-prompt-form > .review-note { flex-basis: 100%; margin: 0; }
    .saved-prompt-form > .review-note:empty { display: none; }
    .saved-prompt-head { display: flex; align-items: center; gap: var(--ui-space-md); }
    .saved-prompt-name { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
    .saved-prompt-remove { flex: none; font-size: var(--ui-text-xs); }
    .quote-button { position: absolute; z-index: 1; box-shadow: var(--ui-elevation-raised); font-size: var(--ui-text-compact); }
    .quote-button[hidden], .context-notice[hidden], .context-notice [hidden], .review-insert[hidden] { display: none; }
    .context-notice {
      display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-md);
      margin-block-end: var(--ui-space-md); padding: var(--ui-space-sm) var(--ui-space-md);
      border: 1px solid var(--ui-border); border-radius: var(--ui-radius-card);
      background: var(--ui-surface-widget); color: var(--ui-text); font-size: var(--ui-text-compact);
    }
    .context-notice-text { flex: 1; min-width: 14em; margin: 0; }
    .review-insert { flex: none; font-size: var(--ui-text-compact); }
    .review-problem { padding: var(--ui-space-sm) var(--ui-space-lg) 0; }
    .review-panel .diff-line { cursor: pointer; }
    .review-panel .diff-line:hover { box-shadow: inset 2px 0 var(--ui-border-strong); }
    .review-panel .diff-line[data-selected] { box-shadow: inset 3px 0 var(--ui-focus); }
    .review-panel .diff-unified:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
    /* Between the lines of a diff, which keep their blanks and scroll sideways. */
    .review-comment {
      position: sticky; inset-inline-start: 0; box-sizing: border-box; max-width: 40em;
      margin: var(--ui-space-sm) 0; padding: var(--ui-space-sm) var(--ui-space-md);
      border: 1px solid var(--ui-border-strong); border-radius: var(--ui-radius-md);
      background: var(--ui-surface-widget); color: var(--ui-text);
      font-family: var(--ui-font-ui); font-size: var(--ui-text-compact); white-space: normal;
    }
    .review-comment:not(.review-comment-form) { display: flex; align-items: center; gap: var(--ui-space-md); }
    .review-comment-text { flex: 1; min-width: 0; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    .review-comment textarea {
      box-sizing: border-box; width: 100%; min-height: 4.5em; padding: var(--ui-space-sm); resize: vertical;
      border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); background: var(--ui-surface-panel); color: var(--ui-text); font: inherit;
    }
    .review-comment-actions { display: flex; gap: var(--ui-space-md); margin-block-start: var(--ui-space-sm); }
    .review-title { margin: 0; font-size: var(--ui-text-sm); font-weight: 600; }
    .review-summary { flex: 1; color: var(--ui-text-muted); font-size: var(--ui-text-compact); }
    .review-back { flex: none; font-size: var(--ui-text-compact); }
    .review-waiting { margin: 0; padding: var(--ui-space-sm) var(--ui-space-lg); background: var(--ui-accent-soft); font-size: var(--ui-text-compact); }
    .review-waiting[hidden], .review-note[hidden], .review-file-body[hidden] { display: none; }
    .review-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: var(--ui-space-md) var(--ui-space-lg); }
    .review-note, .review-empty { margin: 0 0 var(--ui-space-md); color: var(--ui-text-muted); font-size: var(--ui-text-compact); }
    .review-empty:has(+ .review-files[data-empty="false"]) { display: none; }
    .review-file { margin-block-end: var(--ui-space-md); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-card); background: var(--ui-surface-widget); }
    .review-file-heading { margin: 0; font: inherit; }
    .review-file-toggle {
      display: flex; align-items: center; gap: var(--ui-space-md); width: 100%; min-height: 32px;
      padding: 0 var(--ui-space-lg); border: 0; border-radius: var(--ui-radius-card);
      background: transparent; color: var(--ui-text); font: inherit; text-align: start; cursor: pointer;
    }
    .review-file-toggle:hover { background: var(--ui-hover); }
    .review-file-toggle:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
    .review-file-mark { flex: none; width: 1em; color: var(--ui-text-muted); }
    /* The end of a path names the file, so a long one wraps. */
    .review-file-path { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: var(--ui-text-compact); }
    .review-file-kind { flex: none; color: var(--ui-text-muted); font-size: var(--ui-text-xs); }
    .review-file-body { padding: 0 var(--ui-space-lg) var(--ui-space-md); }
    .row.tool.review-edit { margin: 0; padding: var(--ui-space-sm) 0; border: 0; border-block-start: 1px solid var(--ui-border); border-radius: 0; background: transparent; }
    .review-edit-head { display: flex; align-items: center; gap: var(--ui-space-md); font-size: var(--ui-text-compact); color: var(--ui-text-muted); }
    .review-edit-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .review-edit .diff-unified { max-height: 60vh; }
    .diff-viewer .diff-unified { max-height: none; }
    /* R2-5 (F9): the inline diff's header carries the path and the view
       toggle; the scrollable body starts below it. */
    .row.tool .diff-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--ui-space-md);
      margin-block-start: var(--ui-space-md);
    }
    .row.tool .diff-head .diff-path { min-width: 0; }
    .row.tool .diff-head .diff-view-mode { flex: none; }
    .row.tool .diff-viewer[data-view="split"] {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      align-items: start;
    }
    .row.tool .diff-viewer[data-view="split"] > .diff-side-old[hidden] + .diff-side-new {
      grid-column: 1 / -1;
    }
    @media (max-width: 600px) {
      .row.tool .diff-viewer[data-view="split"] { grid-template-columns: minmax(0, 1fr); }
    }

    /* 3d.1/3d.2: turn rhythm without wrappers. The timeline orders rows by
       scanning its direct children, so a user message opens a turn with
       spacing alone: the large gap before it, the small gap between the rows inside. */
    [data-role="timeline"] > .row { margin-block: 0; }
    [data-role="timeline"] > .row + .row { margin-block-start: var(--ui-space-md); }
    [data-role="timeline"] > .row.user:first-child { margin-block-start: 0; }

    /* 3d.2: the user bubble — alignment carries the role, no avatar. */
    [data-role="timeline"] > .row.user {
      margin-block-start: var(--ui-space-3xl);
      width: fit-content;
      max-width: 80%;
      margin-inline-start: auto;
      margin-inline-end: 0;
      padding: var(--ui-space-md) var(--ui-space-lg);
      border: 0;
      border-radius: var(--ui-radius-sheet);
      background: var(--ui-accent-soft);
      color: var(--ui-text);
      overflow-wrap: anywhere;
    }
    [data-role="timeline"] > .row.user .attachments {
      margin-block-start: var(--ui-space-xs);
      color: var(--ui-text-muted);
      font-size: var(--ui-text-compact);
    }
    [data-role="timeline"] > .row.user .image-frame {
      height: auto;
      max-width: 100%;
      border-color: var(--ui-border);
    }

    /* R2-5 (F15, D4): reasoning is a tool-shaped card on a neutral raised
       surface — same box, chevron and height as a refreshed tool row, with a
       brain glyph and a right-aligned duration chip (none under one second). */
    [data-role="timeline"] > .row.thought {
      margin-block: var(--ui-space-md) 0;
      padding: var(--ui-row-pad-y) var(--ui-space-lg);
      min-height: 32px;
      border: 1px solid var(--ui-border-strong);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-thought);
      color: var(--ui-text-muted);
      font-style: normal;
    }
    [data-role="timeline"] > .row.thought .thought-head {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: var(--ui-space-md);
    }
    [data-role="timeline"] > .row.thought .thought-toggle {
      display: grid;
      grid-template-columns: 12px 16px minmax(0, 1fr);
      align-items: center;
      gap: var(--ui-space-md);
      width: 100%;
      min-height: 32px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--ui-text-muted);
      font: inherit;
      text-align: left;
    }
    [data-role="timeline"] > .row.thought .thought-toggle > .acp-icon { color: var(--ui-text-muted); }
    [data-role="timeline"] > .row.thought .toggle-glyph {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 12px;
      height: 16px;
      color: var(--ui-text-subtle);
    }
    [data-role="timeline"] > .row.thought .thought-label {
      color: var(--ui-text);
      font-size: var(--ui-text-compact);
      font-weight: 500;
      font-style: normal;
    }
    [data-role="timeline"] > .row.thought .thought-elapsed {
      justify-self: end;
      min-height: 20px;
      padding: 0 var(--ui-space-md);
      border-radius: var(--ui-radius-pill);
      background: var(--ui-surface-panel);
      color: var(--ui-text-muted);
      font-family: var(--ui-font-mono);
      font-size: var(--ui-text-xs);
      line-height: 20px;
      font-variant-numeric: tabular-nums;
    }
    [data-role="timeline"] > .row.thought .thought-body {
      margin-block-start: var(--ui-space-xs);
      padding-inline-start: calc(12px + var(--ui-space-md) + 16px + var(--ui-space-md));
      border: 0;
      color: var(--ui-text-muted);
    }

    /* 3d.4: the plan card — icon-led entries. */
    [data-role="timeline"] > .row.plan { display: block; padding: var(--ui-space-lg); }
    .plan-entry { align-items: start; gap: var(--ui-space-md); font-size: var(--ui-text-compact); }
    .plan-entry + .plan-entry { margin-top: var(--ui-space-xs); }
    .plan-status {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 18px;
    }
    .plan-entry--completed .plan-status { color: var(--ui-success); }
    .plan-entry--in_progress .plan-status { color: var(--ui-accent-text); }
    .plan-entry--pending .plan-status { color: var(--ui-text-subtle); }
    .plan-entry--completed .plan-content { color: var(--ui-text-muted); text-decoration: none; }
    .plan-entry--in_progress .plan-content { color: var(--ui-accent-text); }

    /* 3d.5: a stderr run is one ghost row; members keep their own text node
       and appear with the run. The head's word is the colour-free cue. */
    [data-role="timeline"] > .row.stderr {
      color: var(--ui-text-muted);
      font-family: var(--ui-font-ui);
      font-size: var(--ui-text-compact);
    }
    [data-role="timeline"] > .row.stderr .toggle {
      display: inline-flex;
      align-items: center;
      gap: var(--ui-space-xs);
      min-height: 24px;
      min-width: 24px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--ui-text-muted);
      font: inherit;
      cursor: pointer;
    }
    [data-role="timeline"] > .row.stderr .toggle:hover { color: var(--ui-text); }
    [data-role="timeline"] > .row.stderr .toggle:focus-visible,
    .row.tool :is(.copy-btn, .loc, .review-diff, .disclosure .toggle):focus-visible,
    .diff-view-mode:focus-visible,
    :is(.permission-card, .elicitation-card) .opts button:focus-visible,
    .consent .consent-argv summary:focus-visible,
    .stalled-dismiss:focus-visible { outline: 2px solid var(--ui-focus);
      outline-offset: 2px; }
    [data-role="timeline"] > .row.stderr .toggle-glyph { display: inline-flex; align-items: center; color: var(--ui-text-subtle); }
    [data-role="timeline"] > .row.stderr .toggle > .acp-icon { color: var(--ui-text-subtle); }
    [data-role="timeline"] > .row.stderr .text {
      margin-block-start: var(--ui-space-xs);
      padding-inline-start: var(--ui-space-xl);
      color: var(--ui-text-muted);
      font-family: var(--ui-font-mono);
      font-size: var(--ui-text-compact);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    /* R2-5 (F11, D10): start-up noise reads as one quiet row; the first user
       message follows it closely instead of opening a full turn gap. */
    [data-role="timeline"] > .row.stderr[data-stderr-tail="1"] + .row.user {
      margin-block-start: var(--ui-space-md);
    }
    /* The UA [hidden] rule loses to any author display; keep the member rows
       and their text out of layout while the run is collapsed. */
    [data-role="timeline"] > .row.stderr[hidden],
    [data-role="timeline"] > .row.stderr [hidden] { display: none; }

    /* 3d.6: the first-unseen boundary — an accent hairline with a pill. */
    .chat-unseen-marker { gap: var(--ui-space-md); color: var(--ui-accent-text); font-size: var(--ui-text-xs); }
    .chat-unseen-marker .marker-line { background: var(--ui-accent); opacity: .55; }
    .chat-unseen-marker .marker-text {
      display: inline-flex;
      align-items: center;
      min-height: 20px;
      padding: 0 var(--ui-space-md);
      border-radius: var(--ui-radius-pill);
      background: var(--ui-accent-soft);
      color: var(--ui-accent-text);
      font-weight: 500;
    }

    .chat-unseen-marker .marker-link { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
    .chat-unseen-marker .marker-link:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 1px; }

    /* The line after a finished turn. */
    [data-role="timeline"] > .turn-receipt { margin-block: var(--ui-space-sm); color: var(--ui-text-muted); font-size: var(--ui-text-xs); }
    [data-role="timeline"] > .turn-receipt + .row { margin-block-start: var(--ui-space-md); }

    /* 3d.7/3d.8: prose beats, one card per code block, and the Copy chrome. */
    .md { line-height: 1.6; }
    .md :where(:not(pre) > code) {
      padding: 0 var(--ui-space-xs);
      border-radius: var(--ui-radius-control);
      background: var(--ui-surface-code);
      font-family: var(--ui-font-mono);
      font-size: 0.92em;
    }
    .md pre {
      margin-block: var(--ui-space-lg);
      padding: var(--ui-space-lg);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-widget);
      overflow-x: auto;
    }
    .md pre code { padding: 0; border-radius: 0; background: transparent; font-family: var(--ui-font-mono); font-size: var(--ui-text-compact); }
    .code-block {
      margin-block: var(--ui-space-lg);
      overflow: hidden;
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-widget);
    }
    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--ui-space-md);
      min-height: 30px;
      padding-inline: var(--ui-space-lg) var(--ui-space-xs);
      border-block-end: 1px solid var(--ui-border);
      background: var(--ui-surface-panel);
      color: var(--ui-text-subtle);
      font-size: var(--ui-text-xs);
    }
    .code-lang { font-family: var(--ui-font-mono); }
    /* Text-only label: a block button keeps the UA's vertical centring, which text-box can trim. */
    .code-copy { display: block; min-height: 24px; min-width: 24px; padding-inline: var(--ui-space-md); font-size: var(--ui-text-xs); text-box: trim-both cap alphabetic; }
    .code-block > pre {
      margin: 0;
      padding: var(--ui-space-lg);
      border: 0;
      border-radius: 0;
      background: transparent;
    }
    .md table { margin-block: var(--ui-space-lg); border-collapse: collapse; }
    .md :is(th, td) { padding: var(--ui-space-xs) var(--ui-space-md); border: 1px solid var(--ui-border); }
    .md tbody tr:nth-child(even) { background: var(--ui-surface-widget); }
    .md blockquote {
      margin-inline: 0;
      padding-inline-start: var(--ui-space-lg);
      border-inline-start: 3px solid var(--ui-accent);
      color: var(--ui-text-muted);
    }
    .md a { color: var(--ui-info); }

    /* 3d.9: the "needs you" cards are the loudest surface; a crash is a card
       too, not a bare red border. */
    :is(.permission-card, .elicitation-card) {
      padding: var(--ui-space-lg) var(--ui-space-xl);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-panel);
      box-shadow: inset 3px 0 0 var(--ui-border-warning), var(--ui-elevation-card);
    }
    :is(.permission-card, .elicitation-card) > .card-title {
      margin: calc(var(--ui-space-lg) * -1) calc(var(--ui-space-xl) * -1) var(--ui-space-md);
      padding: var(--ui-space-xs) var(--ui-space-xl);
      background: var(--ui-surface-warning);
      border-start-start-radius: var(--ui-radius-card);
      border-start-end-radius: var(--ui-radius-card);
      color: var(--ui-text);
    }
    :is(.permission-card, .elicitation-card) .opts button {
      min-height: 32px;
      padding: 0 var(--ui-space-lg);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-control);
      background: var(--ui-surface-panel);
      color: var(--ui-text);
      font: inherit;
      font-size: var(--ui-text-compact);
      font-weight: 500;
      cursor: pointer;
    }
    :is(.permission-card, .elicitation-card) .opts button:hover {
      border-color: var(--ui-border-strong);
      background: var(--ui-surface-widget);
    }
    :is(.permission-card, .elicitation-card) .opts .opt-allow {
      border-color: transparent;
      background: var(--ui-accent);
      color: var(--ui-text-on-accent);
    }
    :is(.permission-card, .elicitation-card) .opts .opt-allow:hover {
      border-color: transparent;
      background: var(--ui-accent-hover);
    }
    :is(.permission-card, .elicitation-card) .opts .opt-secondary {
      border-color: var(--ui-border);
      background: var(--ui-surface-panel);
      color: var(--ui-text);
    }
    :is(.permission-card, .elicitation-card) .opts .opt-secondary:hover {
      border-color: var(--ui-border-strong);
      background: var(--ui-surface-widget);
    }
    :is(.permission-card, .elicitation-card) .opts .opt-reject {
      border-color: var(--ui-error);
      background: transparent;
      color: var(--ui-error);
    }
    :is(.permission-card, .elicitation-card) .opts .opt-reject:hover {
      background: var(--ui-error-soft);
    }
    /* R2-1 (F5): a gated or settled answer never keeps the accent fill. The
       connection gate marks aria-disabled; the renderer's settled cards use
       the native disabled property. */
    :is(.permission-card, .elicitation-card) .opts button:is(:disabled, [aria-disabled="true"]),
    :is(.permission-card, .elicitation-card) .opts button:is(:disabled, [aria-disabled="true"]):hover {
      border-color: var(--ui-border);
      background: var(--ui-surface-widget);
      color: var(--ui-text-muted);
      box-shadow: none;
      cursor: not-allowed;
    }
    /* R2-5 (F10): a settled card collapses to one receipt line (the option
       audit stays). */
    .permission-card.frozen {
      position: relative;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ui-space-xs) var(--ui-space-lg);
      padding: var(--ui-space-xs) var(--ui-space-lg);
      border-color: var(--ui-border);
      box-shadow: var(--ui-elevation-card);
    }
    .permission-card.frozen[data-outcome="allowed"] .permission-receipt > .acp-icon { color: var(--ui-success); }
    .permission-card.frozen[data-outcome="rejected"] .permission-receipt > .acp-icon,
    .permission-card.frozen[data-outcome="cancelled"] .permission-receipt > .acp-icon { color: var(--ui-error); }
    /* The frozen option buttons are the audit record for assistive tech; the
       receipt text carries the outcome on screen. */
    .permission-card.frozen .opts {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    [data-role="timeline"] > .row.crash {
      padding: var(--ui-space-lg);
      border: 1px solid var(--ui-error);
      border-radius: var(--ui-radius-card);
      background: var(--ui-error-soft);
    }
    [data-role="timeline"] > .row.crash > div:first-child { color: var(--ui-error); font-weight: 600; }

    /* R2-7 (F8): the consent card is a centred, launcher-width surface in the
       chat column. The shared consent rules still dress the native mount. */
    .consent {
      width: calc(100% - var(--ui-space-3xl));
      max-width: 640px;
      margin: var(--ui-space-3xl) auto;
      padding: var(--ui-space-2xl);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-sheet);
      background: var(--ui-surface-panel);
      box-shadow: var(--ui-elevation-raised);
    }
    .consent .cwd {
      margin: 0;
      padding: 0;
      color: var(--ui-text-muted);
      font-family: var(--ui-font-mono);
      font-size: var(--ui-text-xs);
      line-height: var(--ui-leading-body);
      overflow-wrap: anywhere;
    }
    .consent .consent-argv { margin-block-start: var(--ui-space-lg); }
    .consent .consent-argv summary {
      display: flex;
      align-items: center;
      gap: var(--ui-space-md);
      min-height: 32px;
      margin: 0;
      padding: 0;
      list-style: none;
      cursor: pointer;
    }
    .consent .consent-argv summary::-webkit-details-marker { display: none; }
    .consent .consent-argv summary:hover { color: var(--ui-text); }
    .consent .consent-argv-list { margin-block: var(--ui-space-md) 0; }
    .consent .btn-row { margin-block-start: var(--ui-space-xl); }
    /* Inactivity warning: the shared .consent border is kept, re-toned as a
       warning, and the card stocks a 24px dismiss target. */
    .consent[data-role="stalled-card"] {
      position: relative;
      border: 1px solid var(--ui-border-warning);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-warning);
      padding-inline-end: calc(var(--ui-space-lg) + 24px);
    }
    .consent[data-role="stalled-card"] .msg { color: var(--ui-text); font-weight: 600; }
    .stalled-dismiss {
      position: absolute;
      inset-block-start: var(--ui-space-xs);
      inset-inline-end: var(--ui-space-xs);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      min-width: 24px;
      height: 24px;
      min-height: 24px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--ui-radius-control);
      background: transparent;
      color: var(--ui-warning);
      font: inherit;
      font-size: var(--ui-text-base);
      line-height: 1;
      cursor: pointer;
    }
    .stalled-dismiss:hover { background: var(--ui-surface-widget); color: var(--ui-text); }
    /* R2-4 (F21): the guidance matches the session, not a stale sentence. */
    [data-role="timeline"] > [data-role="timeline-empty"] {
      display: flex;
      align-items: center;
      gap: var(--ui-space-md);
      padding: var(--ui-space-xl) 0;
      color: var(--ui-text-muted);
      font-style: normal;
    }
    [data-role="timeline"] > [data-role="timeline-empty"] > .acp-icon {
      flex: none;
      color: var(--ui-text-subtle);
      animation: acp-spin 1s linear infinite;
    }

    @media (forced-colors: active) {
      /* 3c: backgrounds flatten to Canvas; the + / - op characters and the
         line numbers carry the change without the tint. */
      .row.tool,
      .row.tool-run,
      .row.tool-failure,
      .row.tool .acp-chip,
      .diff-unified,
      .code-head,
      .consent,
      .consent[data-role="stalled-card"] { border-color: CanvasText;
        forced-color-adjust: auto; }
      .row.tool .tool-toggle:focus-visible,
      .row.tool-run .tool-run-summary:focus-visible,
      .row.tool :is(.copy-btn, .loc, .review-diff, .disclosure .toggle):focus-visible {
        outline: 2px solid Highlight;
      }
      /* The glyph text replaces the colour icon as the high-contrast cue. */
      .row.tool-failure .tool-failure-glyph,
      .plan-glyph {
        position: static;
        width: auto;
        height: auto;
        padding: 0;
        margin: 0;
        overflow: visible;
        clip: auto;
        white-space: normal;
      }
      .row.tool-failure > .acp-icon { display: none; }
      .diff-unified .diff-line,
      .diff-unified .diff-hunk-sep { background: Canvas; color: CanvasText; }
      .diff-unified .diff-ln,
      .diff-unified .diff-op { color: CanvasText; }
      .diff-view-mode, :is(.permission-card, .elicitation-card) .opts button {
        background: ButtonFace;
        border-color: ButtonBorder;
        color: ButtonText;
        forced-color-adjust: auto;
      }
      .diff-view-mode:focus-visible { outline: 2px solid Highlight; }

      /* 3d: cards, bubbles and code chrome keep a CanvasText boundary; the
         icon set flattens and the host glyphs return as the state cue. */
      [data-role="timeline"] > .row.user { border: 1px solid CanvasText; forced-color-adjust: auto; }
      [data-role="timeline"] > .row.plan,
      .code-block,
      [data-role="timeline"] > .row.crash,
      [data-role="timeline"] > .row.thought,
      :is(.permission-card, .elicitation-card) {
        border-color: CanvasText;
        forced-color-adjust: auto;
      }
      [data-role="timeline"] > .row.thought .thought-elapsed,
      .consent .consent-icon,
      .consent .consent-facts {
        border: 1px solid CanvasText;
        background: Canvas;
        color: CanvasText;
        forced-color-adjust: auto;
      }
      .plan-status > .acp-icon { display: none; }
      [data-role="timeline"] > .row.stderr .toggle:focus-visible,
      .code-copy:focus-visible,
      :is(.permission-card, .elicitation-card) .opts button:focus-visible {
        outline: 2px solid Highlight;
      }
      :is(.permission-card, .elicitation-card) .opts button:is(:disabled, [aria-disabled="true"]) {
        border-color: GrayText;
        color: GrayText;
        forced-color-adjust: auto;
      }
      .consent[data-role="stalled-card"] .msg,
      .permission-card.frozen .permission-receipt > .acp-icon { color: CanvasText;
        forced-color-adjust: auto; }
      .stalled-dismiss {
        border-color: ButtonBorder;
        background: ButtonFace;
        color: ButtonText;
        forced-color-adjust: auto;
      }
      .chat-unseen-marker .marker-line { background: CanvasText; }
      .chat-unseen-marker .marker-text {
        border: 1px solid CanvasText;
        background: Canvas;
        color: CanvasText;
        forced-color-adjust: auto;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .row.tool .status-running .acp-icon { animation: none; }
      [data-role="timeline"] > [data-role="timeline-empty"] > .acp-icon { animation: none; }
    }
  }
`;

/** The composer card: the status bar mounts into the toolbar, so one border, shadow and
 * focus ring own the whole input surface. */
export const CHAT_COMPOSER_RULES = `
  @scope (.chat-mount) {
    /* 4.3: one floating card — the textarea and the toolbar share it. */
    .composer {
      gap: var(--ui-space-xs);
      /* The mount gutter owns the inline inset; only the bottom gap is local. */
      margin-block-end: var(--ui-space-lg);
      background: var(--ui-surface-panel);
      border: 1px solid var(--ui-border);
      border-radius: var(--ui-radius-sheet);
      box-shadow: var(--ui-elevation-raised);
    }
    /* The author display beats the UA rule: a composer hidden under a consent stays hidden. */
    .composer[hidden] { display: none; }
    .composer textarea {
      min-height: 0;
      padding: var(--ui-space-lg);
      border: 0;
      border-radius: var(--ui-radius-card);
      background: transparent;
      color: var(--ui-text);
      font-size: var(--ui-text-base);
      line-height: var(--ui-leading-body);
    }
    /* R2-4 (F14): one ring, on the card — the field never draws its own.
       The ring is inset: the composer fills the bottom scroller's content box,
       so an outside ring would be clipped by its overflow on both sides. */
    .composer:focus-within {
      outline: 2px solid var(--ui-focus);
      outline-offset: -3px;
    }
    .composer textarea,
    .composer textarea:focus,
    .composer textarea:focus-visible {
      outline: none;
    }
    /* The queue strip is borderless inside the composer card, so header, rows
       and expanded text share the field's --ui-space-lg text inset. */
    .composer [data-role="queue-preview"] .queue-preview-head {
      padding: var(--ui-space-xs) var(--ui-space-lg) var(--ui-space-xxs);
    }
    .composer [data-role="queue-preview"] .queue-item {
      padding: var(--ui-space-xxs) var(--ui-space-lg);
    }
    .composer [data-role="queue-preview"] .queue-full-text {
      padding: var(--ui-space-xxs) var(--ui-space-lg) var(--ui-space-sm);
    }
    /* An empty notice is not a row; a populated one keeps its own padding. */
    .composer .composer-paste-note:empty,
    .composer .composer-file-note:empty { display: none; }

    /* 4.3: one toolbar row — Attach | status bar (controls … stats) | Send. */
    .composer .composer-actions {
      align-items: center;
      gap: var(--ui-space-md);
      padding: 0 var(--ui-space-lg) var(--ui-space-xs);
    }
    /* The host status line stays one quiet row inside the card. */
    .composer .composer-reason {
      flex: none;
      padding: 0 var(--ui-space-lg) var(--ui-space-xs);
      font-size: var(--ui-text-compact);
      line-height: var(--ui-leading-tight);
    }
    .composer .composer-reason-link {
      appearance: none;
      margin: 0;
      padding: 0;
      border: 0;
      border-radius: var(--ui-radius-sm);
      background: transparent;
      color: var(--ui-link);
      font: inherit;
      text-decoration: underline;
      text-underline-offset: 2px;
      cursor: pointer;
    }
    .composer .composer-reason-link:hover { color: var(--ui-text); }
    .composer .composer-reason.warn .composer-reason-link { color: inherit; }
    .composer .composer-reason-link:focus-visible {
      outline: 2px solid var(--ui-focus);
      outline-offset: 2px;
    }
    .composer .composer-actions > .composer-attach {
      order: 0;
      align-self: center;
      min-width: 32px;
      min-height: 32px;
      padding: 0;
    }
    .composer .composer-actions > .composer-pending-chip { order: 2; align-self: center; min-height: 32px; }
    .composer .composer-actions > .composer-later { order: 2; align-self: center; min-height: 32px; min-width: 32px; }
    .composer .composer-actions > .composer-send-now { order: 2; align-self: center; min-height: 32px; }
    .composer .composer-actions > [data-role="composer-btn"] {
      order: 3;
      align-self: center;
      width: 32px;
      height: 32px;
      min-width: 32px;
      min-height: 32px;
      padding: 0;
      border-radius: var(--ui-radius-pill);
    }
    .composer [data-role="composer-btn"][data-action="cancelling"] .acp-icon {
      animation: acp-spin 1s linear infinite;
    }
    /* R2-1 (F5): Send/Stop loses the accent while the connection gate marks
       it inert. The native disabled states (waiting for ready, cancelling)
       keep the stage-4 one-accent action and carry their own visible reason. */
    .composer [data-role="composer-btn"][aria-disabled="true"] {
      border-color: var(--ui-border);
      background: var(--ui-surface-widget);
      color: var(--ui-text-muted);
      box-shadow: none;
      cursor: not-allowed;
    }

    /* R2-4 (F14): the slash list is a card in the composer's column. */
    :is([data-role="slash-popup"], [data-role="file-popup"]) {
      margin-block-end: var(--ui-space-md);
      padding: var(--ui-space-xs);
      border: 1px solid var(--ui-border-strong);
      border-radius: var(--ui-radius-card);
      background: var(--ui-surface-widget);
      box-shadow: var(--ui-elevation-raised);
      max-height: 240px;
    }
    :is([data-role="slash-popup"], [data-role="file-popup"]) .slash-opt {
      gap: var(--ui-space-md);
      min-height: 28px;
      padding: var(--ui-space-xs) var(--ui-space-md);
      border-radius: var(--ui-radius-control);
    }
    :is([data-role="slash-popup"], [data-role="file-popup"]) .slash-opt:hover { background: var(--ui-surface-sunken); }
    :is([data-role="slash-popup"], [data-role="file-popup"]) .slash-opt.active {
      background: var(--ui-selected);
      color: var(--ui-text-selected);
    }
    :is([data-role="slash-popup"], [data-role="file-popup"]) .slash-empty {
      padding: var(--ui-space-md);
      color: var(--ui-text-muted);
      font-size: var(--ui-text-compact);
    }

    /* R2-3 (F13): a transcript edge so a scrolled row is never cut off with
       no boundary. The fade is driven by the shell's scroll listener. */
    .middle > [data-role="timeline"] { border-block-start: 1px solid var(--ui-border);
      padding-block-end: var(--ui-space-xs); }
    .middle::before {
      content: "";
      position: absolute;
      inset-inline: 0;
      inset-block-start: 0;
      height: 12px;
      background: linear-gradient(to bottom, var(--ui-surface-panel), transparent);
      opacity: 0;
      transition: opacity var(--ui-duration-fast) var(--ui-ease);
      pointer-events: none;
      z-index: 1;
    }
    .middle[data-scrolled="true"]::before { opacity: 1; }

    @media (forced-colors: active) {
      .composer,
      .composer [data-role="status-bar"] :is(.model-picker-input, [data-role="options-opener"], [data-role="ctx-footer"]),
      .composer-key-hint .acp-kbd,
      :is([data-role="slash-popup"], [data-role="file-popup"]) { border-color: CanvasText;
        forced-color-adjust: auto; }
      .composer:focus-within {
        outline: 2px solid Highlight;
        forced-color-adjust: auto;
      }
      .composer textarea { background: Canvas; color: CanvasText; forced-color-adjust: auto; }
      .composer [data-role="composer-btn"][aria-disabled="true"] {
        border-color: GrayText;
        background: ButtonFace;
        color: GrayText;
        forced-color-adjust: auto;
      }
      :is([data-role="slash-popup"], [data-role="file-popup"]) .slash-opt.active {
        background: Highlight;
        color: HighlightText;
        forced-color-adjust: auto;
      }
      .middle > [data-role="timeline"] { border-block-start-color: CanvasText; }
      .middle::before { display: none; }
    }
    .row.tool .diff-changes {
      display: flex; flex-direction: column; gap: var(--ui-space-xs);
      margin-block-start: var(--ui-space-md);
    }
    .row.tool .diff-change {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--ui-space-md);
      min-width: 0; font-size: var(--ui-text-compact); color: var(--ui-text-muted);
    }
    .row.tool .diff-change-op {
      flex: none; font-weight: 600; color: var(--ui-text);
    }
    .row.tool .diff-change-path {
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    /* V5: v2-only diff rows. The change list is authoritative; the hunks
       reuse the existing unified look and the side-by-side toggle. */
    .row.tool .diff-change-type, .banner .banner-sub .banner-background { flex: none;
      color: var(--ui-text-subtle); font-size: var(--ui-text-xs); }
    .row.plan .plan-markdown { font-size: var(--ui-text-compact); color: var(--ui-text-muted); }
    .row.plan .plan-status-raw,
    .row.plan .plan-priority-raw {
      margin-inline-start: var(--ui-space-md); font-size: var(--ui-text-xs);
    }
    /* V6: v2 display terminals — a sanitized transcript, not an emulator. */
    .row.tool .tool-terminals {
      display: flex; flex-direction: column; gap: var(--ui-space-md);
      margin-block-start: var(--ui-space-md); min-width: 0;
    }
    .row.tool .tool-terminal-head {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--ui-space-md);
      min-width: 0;
    }
    .row.tool .tool-terminal-command {
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      color: var(--ui-text);
    }
    .row.tool .tool-terminal-cwd,
    .row.tool .tool-terminal-truncated {
      color: var(--ui-text-subtle); font-size: var(--ui-text-xs);
    }
    .row.tool .tool-terminal-status {
      display: inline-flex; align-items: center; gap: var(--ui-space-xs);
      margin-inline-start: auto; color: var(--ui-text-muted); font-size: var(--ui-text-xs);
    }
    .row.tool .tool-terminal-output {
      max-height: 240px; overflow: auto; margin: 0;
      padding: var(--ui-space-md); border-radius: var(--ui-radius-control);
      background: var(--ui-surface-sunken);
    }
    .row.tool .tool-cancel-item { align-self: flex-start; }
    @media (prefers-reduced-motion: reduce) {
      .composer [data-role="composer-btn"] .acp-icon { animation: none; }
    }
  }
`;
