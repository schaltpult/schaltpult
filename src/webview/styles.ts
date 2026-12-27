// Production stylesheet: moved byte-for-byte from
// the old panelContract facade (since removed) — authorization and wire DTOs no longer share its ownership.

import { vscodeUiTokenBlock } from "./uiTokens.js";
import { CHAT_COMPOSER_RULES, CHAT_TRANSCRIPT_RULES } from "./chatStyles.js";
import { COMPONENT_RULES, EMPTY_STATE_RULES } from "./componentStyles.js";

/** The panel's stylesheet, injected via the nonce'd style tag in the shell. */
export const PANEL_RULES = `
  html, body { height: 100%; }
  /* Messages refactor 2A: one severity vocabulary for every surface; glyphs
     keep the meaning, these variables only add the tone. */
  :root {
    --msg-error: var(--vscode-errorForeground, var(--vscode-testing-iconFailed, #f14c4c));
    --msg-warning: var(--vscode-editorWarning-foreground, var(--vscode-list-warningForeground, #cca700));
    --msg-info: var(--vscode-editorInfo-foreground, #3794ff);
    --msg-success: var(--vscode-testing-iconPassed, #89d185);
    --msg-error-tint: var(--vscode-inputValidation-errorBackground, color-mix(in srgb, var(--msg-error) 12%, transparent));
    --msg-warning-tint: var(--vscode-inputValidation-warningBackground, color-mix(in srgb, var(--msg-warning) 12%, transparent));
    --msg-info-tint: var(--vscode-inputValidation-infoBackground, color-mix(in srgb, var(--msg-info) 12%, transparent));
    --msg-success-tint: color-mix(in srgb, var(--msg-success) 12%, transparent);
    --mbar-height: 24px;
    --mbar-gap: 6px;
    --mbar-pad-inline: 8px;
    --mbar-radius: 2px;
  }
  /* 06.1 step 4: shared theme-aware controls + 12px horizontal pane padding */
  /* Border-box padding keeps the inset inside the viewport: margins would make the document scroll. */
  body { box-sizing: border-box; font-family: var(--ui-font-ui); color: var(--ui-text); margin: 0; padding: var(--ui-space-md) var(--ui-space-lg); }
  .chat-mount { display: flex; flex-direction: column; height: 100%; min-width: 0; }
  @scope (.chat-mount) {
  .btn-primary { background: var(--ui-accent); color: var(--ui-text-on-accent); border: none; border-radius: var(--ui-radius-sm); padding: var(--ui-space-xs) var(--ui-space-lg); min-height: var(--ui-control-height); cursor: pointer; font: inherit; }
  .btn-primary:hover { background: var(--ui-accent-hover); }
  .btn-secondary { background: var(--ui-surface-button-secondary); color: var(--ui-text-button-secondary); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-sm); padding: var(--ui-space-xs) var(--ui-space-lg); min-height: var(--ui-control-height); cursor: pointer; font: inherit; }
  .btn-secondary:hover { background: var(--ui-hover); }
  .btn-primary:focus-visible, .btn-secondary:focus-visible { outline: 1px solid var(--ui-focus); }
  .btn-row { display: flex; flex-wrap: wrap; gap: var(--ui-space-sm); margin-top: var(--ui-space-md); flex: none; }
  /* 06.1 step 1: full-height flex shell — middle region scrolls, [data-role='bottom'] anchors */
  .card { border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-md) 10px; margin: var(--ui-space-sm) 0; cursor: pointer; }
  .card:hover { background: var(--ui-hover); }
  /* 06.1 step 4: compact bottom-anchored welcome launcher (D-05/D-06/D-08) */
  .welcome-content { flex: 1; min-height: 0; display: flex; flex-direction: column; justify-content: flex-end; padding: 24px 0 var(--ui-space-md); }
  .welcome-heading { font-size: var(--ui-text-md); font-weight: 600; line-height: var(--ui-leading-tight); margin-bottom: var(--ui-space-md); }
  .welcome-hint { font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); color: var(--ui-text-muted); margin-bottom: var(--ui-space-md); }
  .welcome-launcher { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); align-items: center; }
  .welcome-launcher label { display: flex; gap: var(--ui-space-xs); align-items: center; font-size: var(--ui-text-sm); color: var(--ui-text-muted); }
  .welcome-launcher select { background: var(--ui-surface-dropdown); color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground, inherit)); border: 1px solid var(--ui-border-dropdown); border-radius: var(--ui-radius-sm); font: inherit; min-height: var(--ui-control-height); max-width: 60%; }
  .empty { color: var(--ui-text-muted); font-style: italic; padding: var(--ui-space-lg) 0; }
  .close-confirm .btn-row button { margin-right: var(--ui-space-sm); }
  .consent { border: 1px solid var(--ui-border-warning); border-radius: var(--ui-radius-lg); padding: var(--ui-space-md); margin: var(--ui-space-sm) 0; }
  [data-role=stalled-card] { position: relative; padding-right: 36px; }
  [data-role=stalled-card] .detail { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); margin-top: var(--ui-space-xs); overflow-wrap: anywhere; }
  .stalled-dismiss { position: absolute; top: 4px; right: 4px; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; width: 24px; min-width: 24px; height: 24px; min-height: var(--ui-control-height); padding: 0; border: 1px solid transparent; border-radius: var(--ui-radius-sm); background: transparent; color: var(--ui-text-muted); font: inherit; font-size: var(--ui-text-md); line-height: 1; cursor: pointer; }
  .stalled-dismiss:hover { background: var(--ui-hover); color: var(--ui-text); }
  .stalled-dismiss:focus-visible { outline: 1px solid var(--ui-focus); }
  /* 36-01 (UXR-02a): collapsed argv disclosure — bounded scroll, verbatim wrap. */
  .consent-argv summary { display: flex; align-items: center; gap: var(--ui-space-xs); list-style: none; cursor: pointer; font-size: var(--ui-text-base); line-height: var(--ui-leading-relaxed); color: var(--ui-text-muted); min-height: var(--ui-control-height); padding: var(--ui-space-xs) 0; }
  .consent-argv summary::-webkit-details-marker { display: none; }
  .consent-argv-chevron { flex: none; display: inline-flex; align-items: center; }
  .consent-argv[open] .consent-argv-chevron { transform: rotate(90deg); }
  .consent-argv summary:hover, .consent-argv summary:active { color: var(--ui-text); }
  .consent-argv summary:focus-visible { outline: 1px solid var(--ui-focus); }
  .consent-argv[open] summary { margin-bottom: var(--ui-space-xs); }
  .consent-argv-caption { font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); color: var(--ui-text-muted); margin-bottom: var(--ui-space-md); }
  .consent-argv-list { box-sizing: border-box; margin: 0 0 var(--ui-space-md); padding: var(--ui-space-md); max-height: 200px; overflow: auto; background: var(--vscode-textCodeBlock-background, #eee); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); line-height: var(--ui-leading-relaxed); white-space: pre-wrap; overflow-wrap: anywhere; }
  .consent-argv-list:focus-visible,
  .jump-to-latest:focus-visible,
  .card-message pre:focus-visible,
  .card-message table:focus-visible,
  .model-picker-input:focus-visible { outline: 1px solid var(--ui-focus);
    outline-offset: 1px; }
  .argv-line { display: flex; align-items: baseline; gap: var(--ui-space-md); }
  .argv-index { flex: none; min-width: 2.5ch; text-align: right; color: var(--ui-text-muted); }
  .argv-value { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  /* 06.2-06 (U06): compact chat-scoped recovery card in the middle region. */
  [data-role=recovery-card] { border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-md) 10px; margin: var(--ui-space-sm) 0; flex: none; }
  [data-role=recovery-card] .msg { overflow-wrap: anywhere; }
  [data-role=recovery-card] .recovery-consequences { margin-top: var(--ui-space-xs); overflow-wrap: anywhere; }
  .recovery-consequence { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); }
  [data-role=recovery-card] .detail { color: var(--ui-text-muted); font-size: var(--ui-text-sm); overflow-wrap: anywhere; margin-top: var(--ui-space-xs); }
  .cwd { color: var(--ui-text-muted); font-size: var(--ui-text-sm); padding: var(--ui-space-xxs) 0 var(--ui-space-sm); word-break: break-all; }
  /* 06.3-09 (§9.2): two-line self-identifying header — title; agent · directory label · state */
  .banner { padding: var(--ui-space-xxs) 0 var(--ui-space-md); }
  /* 33-01 (D-01): line 1 is a flex row — ellipsized title left, visibility toggles right. */
  .banner .banner-title { font-weight: 600; font-size: var(--ui-text-md); line-height: var(--ui-leading-tight); overflow: visible; white-space: nowrap; display: flex; align-items: baseline; gap: var(--ui-space-xs); min-width: 0; }
  .banner .banner-title .banner-title-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 0; min-width: 24px; }
  /* 33-05: the visibility control is structural — it mounts in the root banner
     AND the restricted child strip (D-12), so these rules are not .banner-scoped. */
  .banner-controls { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--ui-space-xs); min-width: min-content; font-size: var(--ui-text-sm); font-weight: 400; }
  /* 33-05: below ~420px of banner the title takes its own row so it stays
     readable; the controls keep the next row, right-aligned. */
  .banner { container-type: inline-size; }
  @container (max-width: 420px) {
    .banner .banner-title { flex-wrap: wrap; }
    .banner .banner-title .banner-title-text { flex-basis: 100%; }
    .banner .banner-controls { flex: 1 1 100%; }
  }
  .banner .banner-sub { display: flex; gap: var(--ui-space-sm); align-items: baseline; color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); overflow: hidden; white-space: nowrap; min-width: 0; }
  .banner .banner-sub .agent, .banner .banner-sub .dir { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .banner .banner-sub .sep { flex: none; }
  /* §9.2: long titles/paths never displace the state word */
  .banner .banner-sub .state { flex: none; color: var(--ui-text-muted); }
  .banner .banner-sub .state.warn { color: var(--ui-warning); }
  .banner .banner-sub .state.bad { color: var(--ui-border-error); }
  .ctx-footer { color: var(--ui-text-muted); font-size: var(--ui-text-sm); padding: var(--ui-space-xxs) 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ctx-footer.warn { color: var(--ui-border-warning); }
  .ctx-footer.hot { color: var(--ui-border-error); }
  .row { margin: var(--ui-space-xs) 0; }
  /* R05 (06.2-19): literal argument list — one multiline box per argv entry. */
  .arg-list { margin: var(--ui-space-xs) 0; }
  .arg-help { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); margin: var(--ui-space-xxs) 0 var(--ui-space-sm); }
  .arg-rows { display: flex; flex-direction: column; gap: var(--ui-space-md); max-height: 40vh; overflow-y: auto; }
  .arg-row-head { display: flex; align-items: center; gap: var(--ui-space-sm); margin-bottom: var(--ui-space-xxs); }
  .arg-row-label { color: var(--ui-text-muted); font-size: var(--ui-text-sm); flex: 1; }
  .arg-row-head .btn-secondary { min-height: var(--ui-control-height-sm); padding: 0 var(--ui-space-sm); font-size: var(--ui-text-sm); }
  textarea.arg-input { width: 100%; box-sizing: border-box; resize: vertical; min-height: 2.4em; background: var(--ui-surface-input); color: var(--vscode-input-foreground, inherit); border: 1px solid var(--ui-border-input); border-radius: var(--ui-radius-md); padding: var(--ui-space-xs) var(--ui-space-sm); font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
  textarea.arg-input:focus-visible { outline: 1px solid var(--ui-focus); }
  [data-role=agent-args-add] { margin-top: var(--ui-space-md); }
  .user { border-left: 2px solid var(--ui-border); padding-left: var(--ui-space-md); white-space: pre-wrap; }
  .tool { font-size: var(--ui-text-base); color: var(--ui-text-muted); }
  .tool .status-done { color: var(--ui-success); }
  .tool .status-failed { color: var(--ui-failed); }
  .tool .content { white-space: pre-wrap; font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); }
  /* 05-05 tool output (UI-13/UI-03): expander, raw-detail disclosures, diff previews */
  .tool .tool-toggle { display: inline-flex; align-items: baseline; gap: var(--ui-space-xs); background: transparent; border: none; color: inherit; font: inherit; text-align: left; cursor: pointer; padding: 0; min-height: var(--ui-control-height-sm); }
  .tool .tool-body { display: none; }
  .tool.open .tool-body { display: block; }
  /* 33-03 (SC-3): the compact failure notice a hidden failed tool mounts —
     one line, fixed glyph so high contrast reads without color. */
  .row.tool-failure { display: flex; align-items: baseline; font-size: var(--ui-text-base); color: var(--ui-failed); overflow-wrap: anywhere; }
  .tool-failure-glyph { flex: none; margin-right: var(--ui-space-xs); }
  .tool-failure-text { flex: 1 1 auto; min-width: 0; }
  .raw-detail { white-space: pre-wrap; overflow-x: auto; font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); }
  .disclosure-head { display: flex; gap: var(--ui-space-md); align-items: baseline; margin-top: var(--ui-space-xs); }
  .disclosure .toggle { display: inline-flex; align-items: baseline; gap: var(--ui-space-xs); background: none; border: none; color: var(--ui-text-muted); cursor: pointer; padding: 0; font-size: var(--ui-text-base); min-height: var(--ui-control-height-sm); }
  .disclosure .copy-btn { min-height: var(--ui-control-height-sm); }
  .disclosure .raw-detail { display: none; }
  .disclosure.open .raw-detail { display: block; }
  .tool-label { color: var(--ui-text-muted); font-style: italic; font-size: var(--ui-text-base); }
  /* Shared disclosure glyph: upright even inside italic rows (.row.thought); flex-none so the gap applies between glyph and label. */
  .toggle-glyph { flex: none; display: inline-flex; align-items: center; align-self: center; font-style: normal; }
  .diff-row { margin: var(--ui-space-xs) 0; }
  .diff-path { word-break: break-all; }
  .diff-preview { border-left: 2px solid var(--ui-border); padding-left: var(--ui-space-sm); max-height: 140px; overflow: auto; }
  .tool .loc, .diff-row .review-diff { min-height: var(--ui-control-height-sm); margin: var(--ui-space-xxs) var(--ui-space-xs) var(--ui-space-xxs) 0; }
  /* 54-04 (UI-SPEC §6.2/§6.3): compact stacked read-only captured diff. */
  .diff-viewer { --tool-diff-view-max: 320px; box-sizing: border-box; margin: var(--ui-space-md) 0; display: flex; flex-direction: column; gap: var(--ui-space-md); max-height: var(--tool-diff-view-max); overflow-y: auto; overflow-x: hidden; border-top: 1px solid var(--ui-border); padding-top: var(--ui-space-md); }
  .diff-side { border-left: 2px solid var(--ui-border); padding: var(--ui-space-xs) var(--ui-space-md); min-height: 0; }
  .diff-side-new { background: var(--vscode-editorWidget-background); }
  .diff-side-label { font-size: var(--vscode-ui-font-size2, 12px); color: var(--ui-text-muted); margin: 0 0 var(--ui-space-xs) 0; }
  .diff-side-body { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); }
  /* 25-03 (FIX-04/FIX-02): long variant names wrap at 240px instead of overflowing. */
  .row.notice { overflow-wrap: anywhere; }
  .row.notice.tone-error { color: var(--ui-failed); }
  .row.notice.tone-warning { color: var(--ui-warning); }
  .stderr { font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); color: var(--ui-text-muted); }
  .stderr .toggle { display: inline-flex; align-items: center; gap: var(--ui-space-xs); background: none; border: none; color: inherit; font: inherit; padding: 0; cursor: pointer; user-select: none; }
  .stderr .text { display: none; white-space: pre-wrap; overflow-wrap: anywhere; }
  .stderr.open .text { display: block; }
  /* 35-01 (SC-1): directed inter-session message row — label line above the
   * markdown body; label never truncates (D-label), unbroken tokens wrap. */
  .row.directed { display: block; }
  .directed-label { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); overflow-wrap: anywhere; }
  /* 35-03 (SC-2): the linked label line is a link-styled native button; inert states render visibly muted. */
  .directed-link { background: transparent; border: none; padding: 0; font: inherit; font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); overflow-wrap: anywhere; color: var(--ui-link); text-decoration: underline; text-align: left; cursor: pointer; }
  .directed-label.directed-muted { opacity: 0.6; }
  .directed-body { overflow-wrap: anywhere; }
  .crash { border: 1px solid var(--vscode-inputValidation-errorBorder, red); border-radius: var(--ui-radius-lg); padding: var(--ui-space-md); margin: var(--ui-space-md) 0; }
  .crash .text { white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); }
  .placeholder, .row.thought { color: var(--ui-text-muted); font-style: italic; }
  /* Context compaction: a quiet line, with the summary folded below. */
  .compaction-line { display: flex; align-items: center; gap: var(--ui-space-xs); min-height: 24px; color: var(--ui-text-muted); font: inherit; text-align: left; overflow-wrap: anywhere; }
  .compaction-line[hidden], .compaction-error[hidden], .compaction-body[hidden] { display: none; }
  .compaction-toggle { padding: 0; border: none; background: transparent; cursor: pointer; }
  .compaction-toggle:hover { color: var(--ui-text); }
  .compaction-line > .acp-icon { flex: none; }
  .compaction-label { min-width: 0; }
  .compaction-error { color: var(--ui-failed); overflow-wrap: anywhere; }
  .compaction-body { margin-block-start: var(--ui-space-xs); padding-inline-start: var(--ui-space-lg); border-inline-start: 2px solid var(--ui-border); color: var(--ui-text-muted); overflow-wrap: anywhere; }
  .image-reject { display: block; max-width: 100%; box-sizing: border-box; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-xs) var(--ui-space-md); margin: var(--ui-space-xs) 0; color: var(--ui-text-muted); font-size: var(--ui-text-base); line-height: var(--ui-leading-relaxed); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 25-03 (FIX-04): the image-reject full label moves inside the ellipsized row. */
  .clip-label { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 15-03 (IMG-09): GIF click-to-play under reduced motion — reject-box family, button reset, native focus outline (panel-wide button:focus-visible) */
  .image-play { display: block; max-width: 100%; box-sizing: border-box; background: transparent; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-xs) var(--ui-space-md); margin: var(--ui-space-xs) 0; color: var(--ui-text-muted); font: inherit; font-size: var(--ui-text-base); text-align: left; cursor: pointer; min-height: var(--ui-control-height-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .image-frame { display: block; max-width: 100%; max-height: 300px; object-fit: contain; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); margin: var(--ui-space-xs) 0; box-sizing: border-box; }
  /* 25-03 (FIX-03): thought disclosure head + live/frozen elapsed label. */
  .thought-head { display: flex; align-items: center; gap: var(--ui-space-xs); width: 100%; overflow-wrap: anywhere; }
  /* Zero left padding: the header sits flush with the body and the sibling
     tool-row disclosures; glyph, label and clock share one baseline. */
  .thought-toggle { display: inline-flex; align-items: baseline; gap: var(--ui-space-xs); background: transparent; border: none; color: var(--ui-text-muted); font: inherit; text-align: left; cursor: pointer; padding: 0; min-height: var(--ui-control-height); min-width: 24px; }
  .thought-label { flex: none; font-size: var(--ui-text-base); line-height: var(--ui-leading-normal); font-style: normal; }
  .thought-elapsed { flex: none; font-size: var(--ui-text-base); line-height: var(--ui-leading-normal); font-style: normal; font-variant-numeric: tabular-nums; }
  /* UI review 25: long unbroken agent tokens must wrap, never clip. */
  .thought-body { overflow-wrap: anywhere; }
  /* 25-03 (FIX-01): plan row — glyph column + wrapping content, no interactivity. */
  .row.plan { display: block; }
  .plan-path { font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); color: var(--ui-text-muted); overflow-wrap: anywhere; }
  .plan-entries { list-style: none; margin: 0; padding: 0; }
  .plan-entry { display: flex; gap: var(--ui-space-xs); align-items: baseline; padding: 0; }
  .plan-entry + .plan-entry { margin-top: var(--ui-space-xs); }
  .plan-status { flex: none; min-width: 16px; text-align: center; font-variant-numeric: normal; }
  .plan-content { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .plan-entry--completed .plan-status { color: var(--vscode-testing-iconPassed, var(--ui-text-muted)); }
  .plan-entry--in_progress .plan-status { color: var(--ui-text); }
  .plan-entry--pending .plan-status { color: var(--ui-text-muted); }
  .plan-entry--empty { color: var(--ui-text-muted); font-style: italic; }
  .composer { display: flex; flex-direction: column; gap: var(--ui-space-xs); margin-top: 0; flex: none; min-height: 0; max-height: 45vh; }
  .composer textarea { flex: 1 1 auto; resize: none; min-height: 2.4em; background: var(--ui-surface-input); color: var(--vscode-input-foreground, inherit); border: 1px solid var(--ui-border-input); border-radius: var(--ui-radius-md); padding: var(--ui-space-xs) var(--ui-space-sm); font: inherit; overflow-y: auto; }
  .composer textarea:focus-visible { outline: 1px solid var(--ui-focus); }
  .composer button { align-self: flex-end; flex: none; }
  [data-role='composer-btn'] { display: inline-flex; align-items: center; justify-content: center; gap: var(--ui-space-xs); }
  .composer-actions svg { display: block; flex: none; }
  .composer-actions { display: flex; justify-content: flex-end; align-items: center; gap: var(--ui-space-md); flex: none; }
  .resize-handle { height: 4px; padding: var(--ui-space-xxs) 0; margin-top: 0; cursor: ns-resize; touch-action: none; }
  /* U02 (06.2-24): persistent composer help / disabled-send reason — real text
     for assistive tech, never visible layout participants. */
  .composer .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  /* 36-02 (UXR-01): the visible composer state line — wraps, never ellipsized;
     no margin/padding (the .composer flex gap is the only separation). */
  .composer-reason { font-size: var(--ui-text-base); line-height: var(--ui-leading-relaxed); color: var(--ui-text-muted); overflow-wrap: anywhere; }
  .composer-reason.warn { color: var(--ui-warning); }
  .composer-reason[hidden] { display: none; }
  /* 09-02 (ATT-01): attach affordance + chip strip — subordinate band above
     the textarea; --vscode-* tokens only; 24px controls (UI-SPEC). */
  .composer .composer-attach { display: inline-flex; align-items: center; justify-content: center; gap: var(--ui-space-xs); align-self: stretch; flex: none; min-height: var(--ui-control-height); min-width: 24px; }
  .composer .composer-attach:disabled { cursor: default; color: var(--ui-text-muted); }
  .composer .composer-attach[hidden] { display: none; }
  [data-role=attachment-row] { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); flex: none; max-height: 96px; overflow-y: auto; padding: var(--ui-space-xxs) 0; background: var(--vscode-editorWidget-background, transparent); }
  .attachment-chip { display: flex; align-items: center; gap: var(--ui-space-xs); max-width: 100%; min-width: 0; border: 1px solid var(--ui-border-input); border-radius: var(--ui-radius-md); background: var(--ui-surface-input); color: var(--vscode-input-foreground, inherit); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); padding: var(--ui-space-xxs) var(--ui-space-xs); }
  .attachment-chip .attach-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 3em; }
  .attachment-chip .attach-glyph, .attachment-chip .attach-size { color: var(--ui-text-muted);
    flex: none; }
  .attachment-chip.pending { opacity: 0.7; }
  .attachment-chip .attach-pending { color: var(--ui-text-muted); flex: none; font-style: italic; }
  /* 55-08: the pending-copy sentence is long; let it ellipsize like the error
     reason instead of widening the chip. The short Reading… text is unchanged. */
  .attachment-chip.pending .attach-pending { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .attachment-chip.error { border-color: var(--vscode-errorForeground, var(--vscode-input-border)); }
  .attachment-chip.unavailable { border-color: var(--vscode-errorForeground, var(--vscode-input-border)); }
  /* UI-REVIEW 29 BLOCKER: the reason is the only shrinkable part of the
     one-line chip — it ellipsizes instead of pushing Remove out of view. */
  .attachment-chip .attach-error { color: var(--ui-error); flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 09-07 (UI-SPEC rows 87/103): the composer's notes about a refused
     attachment are in the Error color — visible, never sr-only. */
  .composer-file-note.attachment-notice-error, .composer-length-note.attachment-notice-error, .composer-paste-note.attachment-notice-error { color: var(--ui-error); font-size: var(--ui-text-base); line-height: var(--ui-leading-relaxed); padding: var(--ui-space-xxs) 0; }
  .attachment-chip .attachment-remove { background: none; border: none; cursor: pointer; color: inherit; font: inherit; min-height: var(--ui-control-height-sm); min-width: 20px; padding: 0 var(--ui-space-xxs); flex: none; align-self: center; }
  /* 17-03 (QUEUE-06, UI-SPEC §1-3): queue surfaces — the strip is a borderless
     section of the composer card with one bottom divider, bounded at 96px
     ([data-role=attachment-row] precedent, never displaces the composer). */
  [data-role='queue-preview'] { border: 0; border-block-end: 1px solid var(--ui-border); margin: 0; padding: 0; box-sizing: border-box; max-height: 96px; overflow-y: auto; flex: none; }
  [data-role='queue-preview'][data-expanded='true'] { max-height: min(40vh, 320px); }
  [data-role='queue-preview'][hidden] { display: none; }
  .queue-preview-head { display: flex; align-items: center; gap: var(--ui-space-xs); padding: var(--ui-space-xxs) var(--ui-space-xs); flex: none; }
  .queue-preview-title { font-size: var(--ui-text-sm); font-weight: 600; line-height: var(--ui-leading-normal); color: var(--ui-text-muted); flex: 1 1 auto; min-width: 0; }
  .queue-clear, .queue-resume, .queue-discard, .queue-action { background: transparent; border: none; color: var(--ui-text-muted); font: inherit; font-size: var(--ui-text-sm); cursor: pointer; min-height: var(--ui-control-height-sm); padding: 0 var(--ui-space-xxs); text-decoration: underline; flex: none; }
  .queue-item { display: flex; align-items: center; gap: var(--ui-space-xs); padding: 0 var(--ui-space-xs); }
  .queue-item[data-expanded='true'] { justify-content: flex-end; }
  .queue-item .queue-text { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; white-space: normal; flex: 1 1 auto; min-width: 0; font-size: var(--ui-text-base); line-height: var(--ui-leading-relaxed); }
  .queue-item .queue-files { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); flex: none; }
  .queue-item .queue-remove { background: none; border: none; cursor: pointer; color: var(--ui-text-muted); font: inherit; min-height: var(--ui-control-height-sm); min-width: 20px; padding: 0 var(--ui-space-xxs); flex: none; align-self: center; }
  .queue-item .queue-show { background: transparent; border: none; color: var(--ui-text-muted); font: inherit; font-size: var(--ui-text-sm); cursor: pointer; min-height: var(--ui-control-height-sm); padding: 0 var(--ui-space-xxs); text-decoration: underline; flex: none; align-self: center; white-space: nowrap; }
  .queue-item .queue-show:hover { color: var(--ui-text); }
  .queue-item .queue-show:focus-visible { outline: 1px solid var(--ui-focus); }
  .queue-item .queue-show:is([aria-disabled='true'], [aria-busy='true']) { color: var(--ui-text-muted); text-decoration: none; cursor: default; opacity: .6; }
  .queue-item:is([data-state='scheduled'], [data-state='limit']) { flex-wrap: wrap; }
  .queue-item:is([data-state='scheduled'], [data-state='limit']) .queue-text { flex-basis: 100%; }
  .queue-item[data-state='scheduled'] .queue-item-state { flex: 1 1 auto; font-size: var(--ui-text-sm); color: var(--ui-text-muted); }
  .queue-item[data-held] .queue-item-state { color: var(--ui-text); font-weight: 600; }
  .queue-action:is([aria-disabled='true']) { text-decoration: none; cursor: default; opacity: .6; }
  .queue-action:focus-visible { outline: 1px solid var(--ui-focus); }
  .send-later-form { display: flex; flex-direction: column; gap: var(--ui-space-xs); padding: var(--ui-space-xs) var(--ui-space-lg); flex: 1 1 100%; min-width: 0; box-sizing: border-box; }
  .send-later-row, .send-later-when { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-xs); }
  .send-later-field, .send-later-text { box-sizing: border-box; min-height: var(--ui-control-height); font: inherit; color: var(--vscode-input-foreground, inherit); background: var(--vscode-input-background, transparent); border: 1px solid var(--vscode-input-border, var(--ui-border)); border-radius: var(--ui-radius-md); padding: 0 var(--ui-space-xs); }
  .send-later-field[hidden] { display: none; }
  .send-later-amount { width: 5em; }
  .send-later-text { width: 100%; resize: vertical; padding: var(--ui-space-xxs) var(--ui-space-xs); }
  .composer .send-later-text:focus-visible, .send-later-field:focus-visible { outline: 1px solid var(--ui-focus); }
  .send-later-note { margin: 0; font-size: var(--ui-text-sm); color: var(--ui-text-muted); }
  .send-later-note[role='alert'] { color: var(--ui-error); }
  .send-later-note:empty { display: none; }
  .composer-later-slot:empty { display: none; }
  .composer .composer-later { display: inline-flex; align-items: center; justify-content: center; align-self: stretch; flex: none; min-height: var(--ui-control-height); min-width: 24px; }
  .composer .composer-later:disabled { cursor: default; color: var(--ui-text-muted); }
  .queue-full-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--ui-text-base); line-height: var(--ui-leading-relaxed); padding: var(--ui-space-xxs) var(--ui-space-lg); }
  .composer-pending-chip { color: var(--ui-text-badge); background: var(--ui-surface-badge); border-radius: var(--ui-radius-md); padding: 0 var(--ui-space-xs); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); flex: none; min-height: var(--ui-control-height); display: inline-flex; align-items: center; }
  .composer-pending-chip[hidden] { display: none; }
  .composer .composer-send-now { display: inline-flex; align-items: center; min-height: var(--ui-control-height); padding: 0 var(--ui-space-xs); font: inherit; font-size: var(--ui-text-sm); cursor: pointer; flex: none; }
  .md p { margin: 0.3em 0; } .md pre { background: var(--vscode-textCodeBlock-background, #eee); padding: var(--ui-space-xs); overflow-x: auto; }
  /* 06.1: the transcript scroller claims the mount's inline-end gutter so the
     scrollbar sits at the pane edge; the content keeps the inline-start inset. */
  .middle { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; margin-inline-end: calc(var(--chat-inline-end, var(--ui-space-lg)) * -1); }
  /* U05 (06.2-26): explicit allocation replaces hidden clipping — the
     textarea shrinks first (flex basis = preferred height, floor 2.4em),
     Send/Stop and the status row are reserved, and only when even the
     minimums exceed the pane does [data-role='bottom'] scroll internally as a last
     resort. The persisted preferred height (clamp [90,400]) is never
     rewritten by fitting. */
  /* The composer's right edge tracks the transcript content: both end at the
     inline-start inset plus the scrollbar gutter. */
  /* The chat fills its pane: the transcript rows and the composer block
     (slot, composer, key hint, status bar) share the same width between the
     host's inline gutters. The timeline's percentage basis is .middle's width
     (chat region minus the start gutter); the scroll container still spans
     the whole region. */
  [data-role='bottom'] {
    flex: none;
    width: calc(100% - (var(--chat-inline-start, var(--ui-space-lg)) - var(--chat-inline-end, var(--ui-space-lg)) + var(--chat-scrollbar-width, 0px)));
    max-height: 70%;
    overflow-y: auto;
    overflow-x: hidden;
    min-width: 0;
    container-type: inline-size;
    overscroll-behavior: contain;
  }
  /* position: relative makes the timeline the containing block for absolutely positioned row content (.sr-only), so the scroll container clips it instead of .middle leaking it into the document scroll range. */
  [data-role='timeline'] {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    position: relative;
    overscroll-behavior: contain;
    padding-inline: 0 var(--chat-inline-start, var(--ui-space-lg));
  }
  /* 37-01 (UXR-03, UI-SPEC §6) + round 3: the return-to-latest control is a
     small round icon button centred over the chat content on the composer's
     top edge — absolute inside .middle so it never reflows the transcript. */
  .jump-to-latest {
    position: absolute;
    /* Centred on the transcript/composer boundary: half on the composer's
       top edge, so it covers at most 16px of the last transcript line. */
    inset-block-end: -16px;
    inset-inline-start: calc((100% - var(--chat-scrollbar-width, 0px) - var(--chat-inline-start, var(--ui-space-lg))) / 2);
    transform: translateX(-50%);
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 32px;
    height: 32px;
    min-height: 32px;
    padding: 0;
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius-pill);
    background: var(--ui-surface-widget);
    color: var(--ui-text);
    font: inherit;
    cursor: pointer;
    box-shadow: var(--ui-elevation-raised);
  }
  .jump-to-latest:hover, .jump-to-latest:active { background: var(--ui-hover); }
  .jump-to-latest:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }
  .jump-to-latest[hidden] { display: none; }
  /* The cue is a small dot badge; its sentence stays in the DOM for AT. */
  .jump-to-latest-cue { position: absolute; inset-block-start: -3px; inset-inline-end: -3px; width: 10px; height: 10px; box-sizing: border-box; border-radius: var(--ui-radius-pill); background: var(--ui-accent); color: transparent; text-indent: -999px; white-space: nowrap; overflow: hidden; pointer-events: none; }
  .jump-to-latest-cue[hidden] { display: none; }
  .jump-to-latest-label { display: inline-flex; align-items: center; justify-content: center; }
  .jump-to-latest-icon { display: inline-flex; flex: none; }
  .jump-to-latest-label svg { display: block; flex: none; width: 16px; height: 16px; }
  .jump-to-latest-text { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  /* 05-03 interaction cards (UI-SPEC: 16px card padding, 24px option hit area, 2 weights) */
  .permission-card { border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-xl); margin: var(--ui-space-md) 0; }
  .permission-card .card-title { font-weight: 600; margin-bottom: var(--ui-space-md); }
  .permission-card .meta, .queue-depth { color: var(--ui-text-muted); font-size: var(--ui-text-sm); }
  .tool .open-failure { color: var(--ui-text-muted); font-size: var(--ui-text-sm); margin: var(--ui-space-xxs) 0; }
  .permission-card .raw { word-break: break-all; overflow-wrap: anywhere; }
  .permission-card .opts { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); margin: var(--ui-space-md) 0; position: sticky; bottom: 0; background: var(--ui-surface-panel); }
  .permission-card .opts .opt, .elicitation-card .opts button { min-height: var(--ui-control-height); padding: var(--ui-space-xs) var(--ui-space-lg); }
  .permission-card .opts .opt-allow { border-color: var(--ui-focus); }
  .permission-card .opts .opt-secondary { border-color: var(--ui-border); color: var(--ui-text); }
  .permission-card .opts .opt-reject { border-color: var(--ui-border-error); color: var(--ui-failed); }
  .permission-card .badge-auto { color: var(--ui-warning); font-size: var(--ui-text-sm); margin-right: var(--ui-space-md); }
  .permission-card .auto-approval-source { font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); color: var(--ui-text-muted); margin: var(--ui-space-xs) 0 0; overflow-wrap: anywhere; }
  .permission-card .rule-offer-row, .permission-card .rule-confirm .opts { position: static; }
  .permission-card .rule-offer-row[hidden] { display: none; }
  .permission-card .rule-confirm { border-top: 1px solid var(--ui-border); margin-top: var(--ui-space-md); padding-top: var(--ui-space-md); }
  .permission-card .rule-lines { margin: var(--ui-space-md) 0; padding-inline-start: var(--ui-space-xl); }
  .permission-card .rule-lines li { white-space: pre-wrap; overflow-wrap: anywhere; }
  .permission-card .auto-approve { display: flex; align-items: center; gap: var(--ui-space-xs); margin-top: var(--ui-space-sm); color: var(--ui-text-muted); font-size: var(--ui-text-sm); }
  .mono { font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); }
  button:focus-visible, input:focus-visible { outline: 1px solid var(--ui-focus); }
  .question-turn { margin: var(--ui-space-md) 0; }
  /* D-12: pending interactions never displace the composer/status bar —
     bounded at ~40vh with internal scrolling, sticky action rows. */
  [data-role=interaction-slot]:empty { margin: 0; }
  [data-role=interaction-slot] { margin: var(--ui-space-md) 0; flex: none; max-height: min(40vh, 70%); overflow-y: auto; }
  .elicitation-card { border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-xl); }
  .elicitation-card .card-title { font-weight: 600; margin-bottom: var(--ui-space-md); }
  .elicitation-card .field-row { display: block; margin: var(--ui-space-md) 0; }
  .elicitation-card .field-label { margin-bottom: var(--ui-space-xs); }
  .elicitation-card .field-row input { background: var(--ui-surface-input); color: var(--vscode-input-foreground); border: 1px solid var(--ui-border); padding: var(--ui-space-xxs) var(--ui-space-xs); min-height: var(--ui-control-height-sm); }
  .elicitation-card .choices { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); }
  .elicitation-card .choices .choice { min-height: var(--ui-control-height); padding: var(--ui-space-xs) var(--ui-space-lg); border: 1px solid var(--ui-border); background: transparent; color: var(--ui-text); cursor: pointer; }
  .elicitation-card .choices .choice.sel, [data-role=options-panel] .choices .choice.sel { border-color: var(--ui-selected);
    background: var(--ui-selected); color: var(--ui-text-selected); }
  .elicitation-card .choices .choice-row { display: flex; align-items: center; gap: var(--ui-space-xs); }
  .elicitation-card .choices[data-described] { flex-direction: column; flex-wrap: nowrap; gap: var(--ui-space-sm); }
  .elicitation-card .choices[data-described] .choice-row { display: grid; grid-template-columns: auto minmax(0, 1fr); }
  .elicitation-card .choice-about { grid-column: 2; }
  .elicitation-card :is(.choice-about, .field-help) { color: var(--ui-text-muted); overflow-wrap: anywhere; white-space: pre-line; }
  .elicitation-card .field-help { color: var(--ui-text); margin-bottom: var(--ui-space-xs); }
  .question-tabs { display: flex; flex-wrap: wrap; gap: var(--ui-space-xs); margin: var(--ui-space-md) 0; border-block-end: 1px solid var(--ui-border); }
  .question-tab { min-height: var(--ui-control-height); padding: 0 var(--ui-space-md); border: 0; border-block-end: 2px solid transparent; background: transparent; color: var(--ui-text-muted); font: inherit; cursor: pointer; }
  .question-tab[aria-selected='true'] { border-block-end-color: var(--ui-selected); color: var(--ui-text); font-weight: 600; }
  .question-tab[data-invalid='true'] { color: var(--vscode-errorForeground); }
  .question-tab:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
  .question-page[hidden] { display: none; }
  .elicitation-card .field-error { color: var(--ui-border-error); font-size: var(--ui-text-sm); margin-top: var(--ui-space-xxs); }
  .elicitation-card .opts { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); margin-top: var(--ui-space-md); background: var(--ui-surface-panel); }
  .queue-depth { color: var(--ui-text-muted); font-size: var(--ui-text-sm); margin-top: var(--ui-space-xs); }
  .elicitation-card .url { word-break: break-all; overflow-wrap: anywhere; margin: var(--ui-space-md) 0; }
  .url-host { font-weight: 600; color: var(--ui-link); }
  /* 34-03 (QMD-01, UI-SPEC §2): agent question body Markdown. Scoped: every
     selector begins with .card-message; theme variables only. */
  .card-message { margin: 0 0 var(--ui-space-md); overflow-wrap: anywhere; min-width: 0; }
  .card-message > :first-child { margin-top: 0; }
  .card-message > :last-child { margin-bottom: 0; }
  .card-message p, .card-message ul, .card-message ol, .card-message blockquote, .card-message pre, .card-message table { margin: var(--ui-space-md) 0; }
  .card-message h1, .card-message h2, .card-message h3, .card-message h4, .card-message h5, .card-message h6 { margin: var(--ui-space-md) 0; font-size: inherit; font-weight: 600; line-height: var(--ui-leading-tight); overflow-wrap: anywhere; }
  .card-message ul, .card-message ol { padding-inline-start: 24px; }
  .card-message li + li { margin-top: var(--ui-space-xs); }
  .card-message ul ul, .card-message ul ol, .card-message ol ul, .card-message ol ol { margin: var(--ui-space-xs) 0; }
  .card-message code { font-family: var(--ui-font-mono); background: var(--ui-surface-code); border-radius: var(--ui-radius-sm); padding: 0 var(--ui-space-xxs); overflow-wrap: anywhere; }
  .card-message pre { background: var(--ui-surface-code); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); padding: var(--ui-space-xs) var(--ui-space-md); max-width: 100%; overflow-x: auto; overflow-y: hidden; font-family: var(--ui-font-mono); }
  .card-message pre > code { background: transparent; border: 0; padding: 0; white-space: pre; }
  .card-message a { color: var(--ui-link); text-decoration: underline; overflow-wrap: anywhere; }
  .card-message img { display: block; max-width: 100%; height: auto; max-height: 300px; object-fit: contain; margin: var(--ui-space-md) 0; }
  .card-message blockquote { border-left: 2px solid var(--ui-border); padding-left: var(--ui-space-md); margin: var(--ui-space-md) 0; }
  .card-message hr { border: 0; border-top: 1px solid var(--ui-border); margin: var(--ui-space-md) 0; }
  /* The width/max-width pair + normal cell wrapping are load-bearing: with the
     inherited anywhere wrap the table min-content collapses to one character
     and the internal scroll range is zero. */
  .card-message table { border-collapse: collapse; display: block; width: max-content; min-width: 100%; max-width: 100%; overflow-x: auto; }
  .card-message th, .card-message td { border: 1px solid var(--ui-border); padding: var(--ui-space-xxs) var(--ui-space-xs); overflow-wrap: normal; }
  .card-message input[type="checkbox"] { margin: 0 var(--ui-space-xs) 0 0; }
  .elicitation-card.frozen { opacity: 0.85; }
  /* 06.1 step 2: bottom status bar — session controls left, stats right */
  [data-role='status-bar'] { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); align-items: center; justify-content: space-between; padding: var(--ui-space-xxs) 0; font-size: var(--ui-text-sm); flex: none; }
  [data-role='status-bar'] .status-controls { display: flex; flex-wrap: wrap; gap: var(--ui-space-sm); align-items: center; }
  [data-role='status-bar'] .status-stats { max-width: 60%; overflow: hidden; text-overflow: ellipsis; }
  [data-role='status-bar'] .options-opener { background: transparent; border: none; color: var(--ui-text); font: inherit; cursor: pointer; min-height: var(--ui-control-height-sm); text-decoration: underline; }
  [data-role='status-bar'] .options-opener:disabled { cursor: default; color: var(--ui-text-muted); text-decoration: none; }
  [data-role='status-bar'] .pending-note { color: var(--ui-text-muted); font-style: italic; }
  [data-role='status-bar'] .status-stats { display: flex; gap: var(--ui-space-sm); align-items: center; }
  /* 39-03: the shared model combobox — one component, two list variants */
  .model-picker { position: relative; display: flex; flex-direction: column; min-width: 0; }
  .model-picker-input { background: var(--vscode-input-background, var(--vscode-dropdown-background)); color: var(--vscode-input-foreground, inherit); border: 1px solid var(--vscode-input-border, var(--ui-border-dropdown)); border-radius: var(--ui-radius-sm); font: inherit; min-height: var(--ui-control-height-sm); min-width: 120px; }
  /* An on/off option: a checkbox with its name or its state. */
  .option-toggle { display: inline-flex; align-items: center; gap: var(--ui-space-xs); min-height: var(--ui-control-height-sm); white-space: nowrap; cursor: pointer; }
  .option-toggle-input { margin: 0; }
  .model-picker-list { border: 1px solid var(--ui-border); background: var(--ui-surface-widget); box-sizing: border-box; }
  /* explicit: the variant rules below set their own display */
  .model-picker-list[hidden] { display: none; }
  [data-role=options-panel] .model-picker-list { max-height: 240px; overflow-y: auto; }
  [data-role='status-bar'] .model-picker-list { position: absolute; left: 0; bottom: 100%; z-index: 30; min-width: 0; max-height: 240px; overflow-y: auto; }
  .model-picker-group { color: var(--ui-text-muted); font-size: var(--ui-text-sm); padding: 3px var(--ui-space-sm) 1px; }
  .model-picker-option { display: flex; justify-content: space-between; gap: var(--ui-space-md); padding: 3px var(--ui-space-sm); min-height: var(--ui-control-height-sm); cursor: pointer; }
  .model-picker-option-active { background: var(--ui-selected); color: var(--ui-text-selected); }
  .model-picker-option-current { font-style: italic; color: var(--ui-text-muted); }
  .model-picker-option-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .model-picker-option-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .model-picker-option-description { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ui-text-muted); font-size: var(--ui-text-sm); }
  .model-picker-star { background: transparent; border: none; color: inherit; font: inherit; padding: 0 var(--ui-space-xxs); cursor: pointer; }
  .model-picker-star[aria-pressed="true"] { color: var(--ui-warning); }
  .model-picker-empty { color: var(--ui-text-muted); padding: 3px var(--ui-space-sm); }
  .model-picker-clear { background: transparent; border: 1px solid var(--ui-border); color: var(--ui-text); font: inherit; margin: 3px var(--ui-space-sm); cursor: pointer; }
  /* 06.1 step 5: narrow panes wrap the bar into two rows below the composer —
     controls cluster first, stats second; below 280px the session option
     pickers fold into the Options overlay before the context summary or Send. */
  @container (max-width: 360px) {
    [data-role='status-bar'] { flex-direction: column; align-items: flex-start; gap: var(--ui-space-xxs); }
    [data-role='status-bar'] .status-controls { order: 0; width: 100%; }
    [data-role='status-bar'] .status-stats { order: 1; width: 100%; max-width: 100%; }
  }
  @container (max-width: 280px) {
    /* 39-03: every bar picker folds into the Options overlay; the panel is
       unaffected. */
    [data-role='status-bar'] .status-controls :is(.model-picker, .option-toggle) { display: none; }
    [data-role='status-bar'] .status-controls .model-picker-input { max-width: 100%; }
  }
  .ctx-meter { width: 48px; height: 3px; border-radius: var(--ui-radius-sm); overflow: hidden; background: var(--vscode-editorWidget-border, #8884); }
  .ctx-meter .ctx-meter-fill { height: 100%; background: var(--vscode-focusBorder, #888); }
  .ctx-meter.warn .ctx-meter-fill { background: var(--ui-border-warning); }
  .ctx-meter.hot .ctx-meter-fill { background: var(--vscode-inputValidation-errorBorder, red); }
  [data-role=options-panel] { border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); padding: var(--ui-space-xl); margin: var(--ui-space-md) 0; max-height: 60vh; overflow-y: auto; }
  [data-role=options-panel] .panel-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: var(--ui-space-md); }
  [data-role=options-panel] .options-hint { font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); color: var(--ui-text-muted); margin: 0 0 var(--ui-space-xs); }
  [data-role=options-panel] .panel-cat { color: var(--ui-text-muted); font-size: var(--ui-text-sm); margin: var(--ui-space-xl) 0 var(--ui-space-xs); }
  [data-role=options-panel] .picker { margin: var(--ui-space-md) 0; }
  [data-role=options-panel] .picker .picker-label { font-weight: 600; }
  [data-role=options-panel] .picker-value { font-weight: 600; }
  [data-role=options-panel] .pending-label { color: var(--ui-warning); font-size: var(--ui-text-sm); margin-left: var(--ui-space-md); }
  [data-role=options-panel] .choices { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); margin-top: var(--ui-space-xs); }
  [data-role=options-panel] .choices .choice { min-height: var(--ui-control-height); padding: var(--ui-space-xs) var(--ui-space-lg); border: 1px solid var(--ui-border); background: transparent; color: var(--ui-text); cursor: pointer; }
  [data-role=options-panel] .group-label { color: var(--ui-text-muted); font-size: var(--ui-text-sm); flex-basis: 100%; }
  [data-role=options-panel] .auto-continue { margin: var(--ui-space-md) 0 0; padding: 0; border: 0; min-width: 0; }
  [data-role=options-panel] .auto-continue-choice { display: flex; align-items: center; gap: var(--ui-space-xs); margin-top: var(--ui-space-xs); }
  [data-role=options-panel] .auto-approve { display: flex; align-items: center; gap: var(--ui-space-xs); margin-top: var(--ui-space-lg); }
  /* 05-04 slash-command popup (D-10) — directly above the composer */
  :is([data-role='slash-popup'], [data-role='file-popup']) { border: 1px solid var(--ui-border); background: var(--ui-surface-widget); border-radius: var(--ui-radius-lg); margin: var(--ui-space-xs) 0; max-height: 240px; max-width: 100%; overflow-y: auto; }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-opt { display: flex; gap: var(--ui-space-md); padding: 3px var(--ui-space-md); min-height: var(--ui-control-height-sm); cursor: pointer; align-items: baseline; }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-opt.active { background: var(--ui-selected); color: var(--ui-text-selected); }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-name { font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-desc { color: var(--ui-text-muted); font-size: var(--ui-text-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 06-02 load overlay (HIST-08) — text-plus-spinner, motion-safe, --vscode-* only */
  .load-overlay { border: 1px solid var(--ui-border); background: var(--ui-surface-widget); padding: var(--ui-space-md) var(--ui-space-xl); margin: var(--ui-space-xl) 0; display: flex; flex-wrap: wrap; gap: var(--ui-space-xs); align-items: baseline; }
  .load-overlay .load-spinner { display: inline-block; color: var(--ui-text-muted); animation: acp-load-spin 1s linear infinite; }
  @keyframes acp-load-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .load-overlay .load-spinner { animation: none; } }
  .load-overlay .load-title { font-weight: 600; line-height: var(--ui-leading-normal); }
  .load-overlay .load-sub { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); word-break: break-word; }
  .load-overlay .load-hint { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); }
  .load-overlay .cancel-load { min-height: var(--ui-control-height-sm); }
  .row.notice .notice-sub { color: var(--ui-text-muted); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); margin-top: var(--ui-space-xxs); }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-empty { color: var(--ui-text-muted); padding: 3px var(--ui-space-md); font-size: var(--ui-text-sm); }
  /* G-05-4: D-10-compatible empty-state hint (no popup; '/' sends literally) */
  [data-role='slash-empty-hint'] { color: var(--ui-text-muted); padding: var(--ui-space-md); font-size: var(--ui-text-sm); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); margin: var(--ui-space-xs) 0; background: var(--ui-surface-widget); }
  /* 21-03 (INSP-02, E2 overflow/long-text): the restricted child header strip —
     one line + breadcrumb; the designation ellipsizes on the title, the pinned
     notice stays one line with the full text on the accessible title. */
  .child-strip { padding: var(--ui-space-xs) var(--ui-space-lg); border-bottom: 1px solid var(--ui-border); container-type: inline-size; }
  .child-strip-line { display: flex; align-items: center; gap: var(--ui-space-md); min-width: 0; white-space: nowrap; }
  .child-designation { font-weight: 600; overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; min-width: 40px; }
  /* 33-05: the child pair wraps under the designation/breadcrumb row instead of
     competing with it — the child's identity keeps a usable width at 480 and the
     strip never overflows at 240/320. */
  @container (max-width: 560px) {
    .child-strip-line { flex-wrap: wrap; }
    .child-strip-line .banner-controls { flex: 1 1 100%; }
  }
  .child-breadcrumb { display: flex; align-items: center; gap: var(--ui-space-xs); min-width: 0; overflow: hidden; }
  /* Path-level cap (E2 overflow): ancestor crumbs shrink so a deep path
     ellipsizes at the midpoint; the LAST crumb (the child itself) is kept. */
  .child-breadcrumb .crumb { background: none; border: none; color: var(--ui-link); cursor: pointer; padding: 0 var(--ui-space-xxs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 0 1 auto; min-width: 0; }
  .child-breadcrumb .crumb:last-of-type { flex: none; }
  .child-breadcrumb .sep { flex: none; }
  .child-notice { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ui-text-muted); font-size: 0.9em; }
  .child-cancelling { color: var(--ui-text-muted); font-style: italic; }
  .child-cancel { margin: var(--ui-space-xs) 0; }
  /* 23-05 (RCVY-06): the host-built view-level historical banner + agent
     gap lines in the child strip — plain muted text lines, no chips. */
  .child-historical-banner { color: var(--ui-text-muted); font-size: 0.9em; padding: var(--ui-space-xxs) 0; }
  .child-historical-gap { color: var(--ui-text-muted); font-size: 0.85em; }
  .child-unavailable { color: var(--ui-text-muted); padding: var(--ui-space-xl) var(--ui-space-lg); }
  /* 21-04 (SUB-13): the child view's read-only usage/context footer —
     display-only, no controls; the child's OWN record, never the root's. */
  .child-footer { display: flex; gap: var(--ui-space-xl); padding: var(--ui-space-xxs) var(--ui-space-lg) var(--ui-space-xs); border-top: 1px solid var(--ui-border); white-space: nowrap; overflow: hidden; }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-name {
    color: var(--ui-text);
    font-family: var(--ui-font-mono);
    font-size: var(--ui-text-compact);
  }
  :is([data-role='slash-popup'], [data-role='file-popup']) .slash-desc {
    color: var(--ui-text-muted);
    font-size: var(--ui-text-xs);
  }

  }
  .view-menu-controls { position: relative; align-items: center; }
  .view-menu-toggle { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: var(--ui-control-height); min-height: var(--ui-control-height); padding: 0 var(--ui-space-xs); border: none; border-radius: var(--ui-radius-sm); background: transparent; color: var(--ui-text-muted); font: inherit; cursor: pointer; }
  .view-menu-toggle:hover, .view-menu-toggle[aria-expanded="true"] { color: var(--ui-text); background: var(--ui-hover); }
  .view-menu-toggle:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }
  .view-menu-toggle > .acp-icon { display: block; flex: none; }
  .view-menu { position: absolute; inset-block-start: calc(100% + var(--ui-space-xs)); inset-inline-end: 0; z-index: 20; box-sizing: border-box; min-width: min(208px, calc(100vw - 16px)); max-width: min(280px, calc(100vw - 16px)); max-height: min(360px, 70vh); overflow-y: auto; padding: var(--ui-space-sm); border: 1px solid var(--ui-border-strong); border-radius: var(--ui-radius-card); background: var(--ui-surface-menu); color: var(--ui-text); box-shadow: var(--ui-elevation-popup); }
  .view-menu[hidden] { display: none; }
  .view-menu-groups { display: flex; flex-direction: column; gap: var(--ui-space-sm); min-width: 0; }
  .view-menu-group { display: flex; flex-direction: column; gap: 1px; }
  .background-indicator { flex: none; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-decoration: underline dotted; text-underline-offset: 2px; cursor: pointer; }
  .background-indicator:hover { color: var(--ui-text); }
  .background-indicator:focus-visible { outline: 1px solid var(--ui-focus); outline-offset: 1px; }
  .background-list { position: fixed; z-index: 30; box-sizing: border-box; width: min(380px, calc(100vw - 16px)); overflow-y: auto; padding: var(--ui-space-sm); border: 1px solid var(--ui-border-strong); border-radius: var(--ui-radius-card); background: var(--ui-surface-menu); color: var(--ui-text); box-shadow: var(--ui-elevation-popup); }
  .background-list:focus { outline: none; }
  .background-list-heading { padding: var(--ui-space-xs) var(--ui-space-sm); color: var(--ui-text-muted); font-size: var(--ui-text-xs); font-weight: 600; }
  .background-list-items { margin: 0; padding: 0; list-style: none; }
  .background-list-note { padding: 0 var(--ui-space-sm); color: var(--ui-text-muted); font-size: var(--ui-text-xs); }
  .background-item { display: flex; align-items: center; gap: var(--ui-space-sm); }
  .background-item-main { display: flex; flex: 1 1 auto; flex-direction: column; gap: 1px; min-width: 0; padding: var(--ui-space-xs) var(--ui-space-sm); border: 1px solid transparent; border-radius: var(--ui-radius-control); background: transparent; color: var(--ui-text); font: inherit; font-size: var(--ui-text-sm); text-align: start; }
  button.background-item-main { cursor: pointer; }
  button.background-item-main:hover { background: var(--ui-hover); }
  button.background-item-main:focus-visible { border-color: var(--ui-focus); outline: none; }
  .background-item-label, .background-item-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .background-item-meta { color: var(--ui-text-muted); font-size: var(--ui-text-xs); }
  .background-list .background-item-stop { flex: none; padding: var(--ui-space-xxs) var(--ui-space-sm); min-height: 24px; font-size: var(--ui-text-xs); }
  .row-actions { display: flex; width: fit-content; margin-block-start: var(--ui-space-xs); user-select: none; }
  .row-actions[hidden] { display: none; }
  .row-action, .row-action-status { display: flex; align-items: center; gap: var(--ui-space-xs); min-height: 24px; padding: 0 var(--ui-space-xs); color: var(--ui-text-muted); font-size: var(--ui-text-xs); white-space: nowrap; }
  .row-action:hover, .row-action:focus-visible { color: var(--ui-text); }
  .row.user > .joined-note { margin-block-start: var(--ui-space-xxs); color: var(--ui-text-muted); font-size: var(--ui-text-sm); }
  /* Beside the prompt bubble, outside its box: the buttons must not size the message. */
  .row.user:has(> .row-actions) { position: relative; }
  .row.user > .row-actions { position: absolute; inset-block-end: var(--ui-space-xs); inset-inline-end: calc(100% + var(--ui-space-xs)); margin: 0; }
  .row.user > .row-actions .row-action-label { display: none; }
  /* One label at a time: a wide bubble leaves a fifth of the column. */
  @media (min-width: 900px) {
    .row.user > .row-actions > .row-action:is(:hover, :focus-visible) > .row-action-label { display: inline; }
  }
  .row-rewind-confirm { margin-block-start: var(--ui-space-sm); padding-block-start: var(--ui-space-sm); border-block-start: 1px solid var(--ui-border); white-space: normal; }
  .row-rewind-text { margin: 0 0 var(--ui-space-sm); font-size: var(--ui-text-sm); }
  .row-rewind-buttons { display: flex; flex-wrap: wrap; gap: var(--ui-space-xs); }
  .view-menu-group-label { padding: var(--ui-space-xs) var(--ui-space-sm) var(--ui-space-xxs); color: var(--ui-text-muted); font-size: var(--ui-text-xs); font-weight: 600; }
  .view-menu-account-text { max-width: 260px; padding: var(--ui-space-xxs) var(--ui-space-sm); color: var(--ui-text); font-size: var(--ui-text-xs); overflow-wrap: anywhere; }
  .view-menu-item { display: flex; align-items: center; gap: var(--ui-space-xs); width: 100%; min-height: 28px; padding: 0 var(--ui-space-sm); border: 1px solid transparent; border-radius: var(--ui-radius-control); background: transparent; color: var(--ui-text); font: inherit; font-size: var(--ui-text-sm); text-align: start; cursor: pointer; }
  .view-menu-item::before { content: ""; display: inline-block; width: 1em; flex: none; color: var(--ui-accent-text); }
  .view-menu-item:hover { background: var(--ui-hover); }
  .view-menu-item[aria-checked="true"] { background: var(--ui-accent-soft); font-weight: 600; }
  .view-menu-item[aria-checked="true"]:hover { background: var(--ui-accent-soft); }
  .view-menu-item[aria-checked="true"]::before { content: "✓"; }
  .view-menu-item:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
  /* Messages refactor 2A: the message bar. One reserved line at the bottom
     edge; the list opens upward as an overlay and never pushes layout. */
  .mbar { position: relative; z-index: 40; display: flex; align-items: center; gap: var(--mbar-gap); box-sizing: border-box; width: 100%; min-height: var(--mbar-height); flex: none; padding: 0 var(--mbar-pad-inline); border-top: 1px solid var(--ui-border); background: var(--ui-surface-panel); color: var(--ui-text); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); }
  /* Round 3: a click anywhere on the row toggles the list. */
  .mbar { cursor: pointer; }
  /* VS Code mounts the bar beside [data-role='bottom'] inside .chat-mount:
     it shares the composer box's width, rounded outline and gap above. The
     web app's bar lives on #app outside .chat-mount and stays a full-width
     square edge strip. */
  .chat-mount > .mbar {
    width: calc(100% - (var(--chat-inline-start, var(--ui-space-lg)) - var(--chat-inline-end, var(--ui-space-lg)) + var(--chat-scrollbar-width, 0px)));
    margin-block-start: var(--ui-space-xs);
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius-sheet);
  }
  .mbar [hidden] { display: none; }
  .mbar .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  .mbar[data-tint="error"] { background: var(--msg-error-tint); }
  .mbar[data-tint="warning"] { background: var(--msg-warning-tint); }
  .mbar[data-tint="info"] { background: var(--msg-info-tint); }
  .mbar[data-tint="success"] { background: var(--msg-success-tint); }
  .mbar-counts { display: inline-flex; align-items: center; gap: var(--ui-space-xs); flex: none; min-height: var(--ui-control-height-sm); margin: 0; padding: 0 var(--ui-space-xs); border: 1px solid transparent; border-radius: var(--mbar-radius); background: transparent; color: var(--ui-text); font: inherit; line-height: inherit; cursor: pointer; }
  .mbar-counts:hover { background: var(--ui-hover); }
  .mbar-counts:focus-visible,
  .mbar-action:focus-visible,
  .mbar-dismiss:focus-visible,
  .mbar-toggle:focus-visible,
  .mbar-tab:focus-visible,
  .mbar-more:focus-visible { outline: 1px solid var(--ui-focus);
    outline-offset: -1px; }
  .mbar-count { display: inline-flex; align-items: center; gap: var(--ui-space-xxs); font-variant-numeric: tabular-nums; }
  .mbar-count .acp-icon { display: block; flex: none; width: 12px; height: 12px; }
  .mbar-line { display: flex; align-items: center; gap: var(--ui-space-xs); flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; }
  .mbar-glyph { display: inline-flex; align-items: center; flex: none; }
  .mbar-glyph .acp-icon { display: block; flex: none; width: 14px; height: 14px; }
  .mbar-scope { flex: none; color: var(--ui-text-muted); }
  .mbar-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mbar-text.mbar-quiet { color: var(--ui-text-muted); }
  .mbar-actions { display: inline-flex; align-items: center; gap: var(--ui-space-xs); flex: none; }
  .mbar-action, .mbar-dismiss, .mbar-toggle, .mbar-tab, .mbar-more { font: inherit; line-height: inherit; color: var(--ui-text); background: transparent; border: 1px solid transparent; border-radius: var(--mbar-radius); min-height: var(--ui-control-height-sm); padding: 0 var(--ui-space-sm); cursor: pointer; }
  .mbar-action:hover, .mbar-dismiss:hover, .mbar-toggle:hover, .mbar-tab:hover, .mbar-more:hover { background: var(--ui-hover); }
  .mbar-dismiss, .mbar-toggle { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: 20px; padding: 0; color: var(--ui-text-muted); }
  .mbar-dismiss:hover, .mbar-toggle:hover { color: var(--ui-text); }
  /* The icon set carries chevron-down; the closed bar points it up. */
  .mbar-toggle .acp-icon { transform: rotate(180deg); }
  .mbar-toggle[aria-expanded="true"] .acp-icon { transform: none; }
  .mbar-more { color: var(--ui-link); text-decoration: underline; }
  .mbar-list { position: absolute; bottom: 100%; left: 0; right: 0; z-index: 1; display: flex; flex-direction: column; max-height: 50vh; overflow: hidden; background: var(--vscode-panel-background, var(--vscode-editorWidget-background)); color: var(--ui-text); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-card); border-bottom: 0; box-shadow: 0 -2px 8px var(--vscode-widget-shadow, rgb(0 0 0 / 0.35)); cursor: default; }
  .mbar-tabs { display: flex; align-items: center; gap: var(--ui-space-xs); flex: none; padding: var(--ui-space-xs) var(--mbar-pad-inline); border-bottom: 1px solid var(--ui-border); }
  .mbar-tab { color: var(--ui-text-muted); }
  .mbar-tab[aria-selected="true"] { color: var(--ui-text); border-color: var(--ui-border); background: var(--ui-hover); }
  .mbar-entries { list-style: none; flex: 1 1 auto; min-height: 0; margin: 0; padding: 0; overflow-y: auto; }
  .mbar-entry { padding: var(--ui-space-xs) var(--mbar-pad-inline); border-top: 1px solid var(--ui-border); }
  .mbar-entry:first-child { border-top: 0; }
  .mbar-entry-head { display: flex; align-items: center; gap: var(--ui-space-xs); min-width: 0; }
  .mbar-detail { margin: var(--ui-space-xs) 0 0; padding: 0 0 0 18px; max-height: calc(8 * 1.4em); overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ui-text-muted); font-family: var(--ui-font-mono); font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); }
  .mbar-detail[data-expanded="true"] { max-height: none; }
  .mbar-marker { display: inline-flex; align-items: center; flex: none; vertical-align: middle; }
  .mbar-marker .acp-icon { display: block; flex: none; width: 14px; height: 14px; }
  .mbar-count[data-severity="error"], .mbar-glyph[data-severity="error"],
  .mbar-entry[data-severity="error"] .mbar-glyph, .mbar-marker[data-severity="error"] { color: var(--msg-error); }
  .mbar-count[data-severity="warning"], .mbar-glyph[data-severity="warning"],
  .mbar-entry[data-severity="warning"] .mbar-glyph, .mbar-marker[data-severity="warning"] { color: var(--msg-warning); }
  .mbar-count[data-severity="info"], .mbar-glyph[data-severity="info"],
  .mbar-entry[data-severity="info"] .mbar-glyph, .mbar-marker[data-severity="info"] { color: var(--msg-info); }
  .mbar-count[data-severity="success"], .mbar-glyph[data-severity="success"],
  .mbar-entry[data-severity="success"] .mbar-glyph, .mbar-marker[data-severity="success"] { color: var(--msg-success); }
  @media (prefers-reduced-motion: no-preference) {
    .mbar { transition: background-color 150ms ease-out; }
    .mbar-toggle .acp-icon { transition: transform 150ms ease-out; }
  }
  /* The composer toolbar's status bar (the browser mounts the bar inside the
     composer's action row; the VS Code bar is a sibling, so these never match
     there) and the elements only the chat builds. */
  @keyframes acp-shimmer { to { background-position: -200% 0; } }
  .composer [data-role="status-bar"] {
    order: 1;
    flex: 1 1 auto;
    min-width: 0;
    gap: var(--ui-space-md);
    padding: 0;
    font-size: var(--ui-text-xs);
    font-style: normal;
  }
  /* Ghost pickers: the values read as text until hovered. */
  .composer [data-role="status-bar"] :is(.model-picker-input, [data-role="options-opener"]) {
    min-height: 28px;
    padding: 0 var(--ui-space-md);
    border: 1px solid transparent;
    border-radius: var(--ui-radius-control);
    background: transparent;
    color: var(--ui-text-muted);
    font-size: var(--ui-text-compact);
    text-decoration: none;
  }
  .composer [data-role="status-bar"] :is(.model-picker-input, [data-role="options-opener"]):hover {
    background: var(--ui-hover);
    color: var(--ui-text);
  }
  /* Ghost pickers size to their displayed value: short values like "max" do
     not reserve a fixed field and long names are not cut at the default input
     width. The narrow-pane rule below sets width: 100% for the stacked rows. */
  .composer [data-role="status-bar"] .model-picker-input {
    field-sizing: content;
    min-width: 32px;
    max-width: 100%;
  }
  .composer [data-role="status-bar"] :is(.model-picker-input, [data-role="options-opener"]):focus-visible {
    outline: 2px solid var(--ui-focus);
    outline-offset: 2px;
  }
  .composer [data-role="status-bar"] [data-role="options-opener"]:disabled {
    background: transparent;
    color: var(--ui-text-subtle);
    text-decoration: none;
  }
  /* Each value carries a visible host-named prefix. */
  .composer .session-control-group {
    display: inline-flex;
    align-items: center;
    gap: var(--ui-space-xs);
    min-width: 0;
  }
  .composer .session-control-label {
    color: var(--ui-text-subtle);
    font-size: var(--ui-text-xs);
    line-height: var(--ui-leading-tight);
    white-space: nowrap;
  }
  /* Align the label and the picker's value on their text baselines, not their
     box centres: the two text sizes differ in the browser token map. */
  .composer .session-control-group > .session-control-label,
  .composer .session-control-group > .model-picker { align-self: baseline; }
  /* A checkbox has no text baseline to share. */
  .composer .session-control-group:has(> .option-toggle) > .session-control-label { align-self: center; }
  .composer [data-role="options-opener"] > .acp-icon { flex: none; }

  /* The context text is a chip when unknown, plain tnum text when known. */
  .composer [data-role="status-bar"] .status-stats { gap: var(--ui-space-md); }
  .composer [data-role="ctx-footer"] {
    padding: 0;
    color: var(--ui-text-subtle);
    font-size: var(--ui-text-xs);
    font-style: normal;
    font-variant-numeric: tabular-nums;
  }
  .composer [data-role="ctx-footer"][data-state="unavailable"] {
    display: inline-flex;
    align-items: center;
    min-height: 20px;
    padding: 0 var(--ui-space-md);
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius-pill);
    background: var(--ui-surface-widget);
  }
  /* The pending note is a static pill; its sentence stays sr-only. */
  .composer [data-role="status-bar"] .pending-note { font-style: normal; }
  .composer .acp-skeleton {
    display: inline-block;
    width: 96px;
    height: 20px;
    border-radius: var(--ui-radius-pill);
    background: linear-gradient(90deg, var(--ui-surface-widget) 0%, var(--ui-surface-sunken) 50%, var(--ui-surface-widget) 100%);
    background-size: 200% 100%;
    animation: acp-shimmer 1.6s linear infinite;
  }
  /* The meter is four segments; the fill keeps the warn/hot thresholds. */
  .composer .ctx-meter {
    width: 48px;
    height: 6px;
    border-radius: 2px;
    background: var(--ui-surface-sunken);
    /* Four equal segments with 4% gaps: 22 / 26 / 48 / 52 / 74 / 78 / 100. */
    -webkit-mask-image: linear-gradient(90deg, #000 0 22%, transparent 22% 26%, #000 26% 48%, transparent 48% 52%, #000 52% 74%, transparent 74% 78%, #000 78% 100%);
    mask-image: linear-gradient(90deg, #000 0 22%, transparent 22% 26%, #000 26% 48%, transparent 48% 52%, #000 52% 74%, transparent 74% 78%, #000 78% 100%);
  }
  .composer .ctx-meter .ctx-meter-fill { background: var(--ui-success); }
  .composer .ctx-meter.warn .ctx-meter-fill { background: var(--ui-border-warning); }
  .composer .ctx-meter.hot .ctx-meter-fill { background: var(--ui-border-error); }
  /* The key hint sits below the card; touch and narrow panes drop it. */
  .composer-key-hint {
    display: flex;
    align-items: center;
    gap: var(--ui-space-md);
    margin-block-start: calc(var(--ui-space-md) * -1);
    padding-block-end: var(--ui-space-md);
    color: var(--ui-text-subtle);
    font-size: var(--ui-text-xs);
    line-height: var(--ui-leading-tight);
  }
  .composer-key-hint .acp-kbd { min-height: 16px; padding: 0 var(--ui-space-xs); }
  .composer-key-hint[hidden] { display: none; }
  @media (hover: none) {
    .composer-key-hint { display: none; }
  }
  @container (max-width: 480px) {
    .composer-key-hint { display: none; }
  }
  @container (max-width: 280px) {
    /* The shared fold hides the controls; hide their prefixes with them. */
    .composer .status-controls .session-control-group { display: none; }
  }
  /* Narrow panes. The toolbar wraps: attach, queue chip and Send stay on the first row, the
     status bar takes a full row below with the pickers one per line (label, then the control
     filling the row, always showing the current value, in a visible box), and the context
     text wraps whole instead of being cut at the pane edge. The fold that hides the
     pickers below 280px is undone inside the composer: they must stay reachable. */
  @container (max-width: 360px) {
    .composer .composer-actions { flex-wrap: wrap; }
    .composer .composer-actions > [data-role="status-bar"] { order: 4; flex: 1 1 100%; }
    .composer [data-role="status-bar"] .status-controls { flex-direction: column; align-items: stretch; gap: var(--ui-space-xs); }
    .composer .status-controls .session-control-group { display: flex; flex: 1 1 auto; min-width: 0; }
    .composer .status-controls .session-control-group > .option-toggle { display: inline-flex; }
    .composer .status-controls .session-control-group > .model-picker { display: flex; flex: 1 1 auto; min-width: 0; max-width: 100%; }
    .composer [data-role="status-bar"] .status-controls .model-picker-input { width: 100%; max-width: 100%; box-sizing: border-box; }
    .composer [data-role="status-bar"] :is(.model-picker-input, [data-role="options-opener"]) {
      border-color: var(--ui-border-input);
    }
    .composer [data-role="status-bar"] .status-stats { flex-wrap: wrap; row-gap: var(--ui-space-xxs); }
    .composer [data-role="ctx-footer"]:not([data-state="unavailable"]) {
      min-width: 0;
      overflow: visible;
      text-overflow: clip;
      white-space: normal;
    }
    /* The banner's controls start at the left edge and the sub line may wrap. */
    .banner .banner-controls { justify-content: flex-start; }
    .banner .view-menu { inset-inline-start: 0; inset-inline-end: auto; }
    .banner { padding-block-end: var(--ui-space-lg); }
  }
  /* The chat's own elements: the tool row's diff stat and
     chip, the plan card's header and progress bar, the permission card's head and
     settled receipt, the consent card's head, icon, title, warning and facts. */
  .row.tool .tool-target {
    grid-column: 3;
    grid-row: 1;
    min-width: 0;
    /* Only the inline axis clips: chatStyles.ts trims the text box to cap and
       baseline, so vertical clipping would cut the descenders. */
    overflow-x: clip;
    overflow-y: visible;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ui-text);
    font-family: var(--ui-font-mono);
    font-size: var(--ui-text-compact);
  }
  .row.tool .acp-chip {
    grid-column: 5;
    grid-row: 1;
    justify-self: end;
  }
  .row.tool .tool-diffstat {
    display: inline-flex;
    grid-column: 4;
    grid-row: 1;
    gap: var(--ui-space-xs);
    justify-self: end;
    font-family: var(--ui-font-mono);
    font-size: var(--ui-text-xs);
    line-height: var(--ui-leading-tight);
    white-space: nowrap;
  }
  .row.tool .tool-diffstat[hidden] { display: none; }
  .row.tool .diffstat-add { color: var(--ui-success); }
  .row.tool .diffstat-del { color: var(--ui-failed); }
  .plan-head {
    display: flex;
    align-items: baseline;
    gap: var(--ui-space-xs);
    color: var(--ui-text-muted);
    font-size: var(--ui-text-compact);
    font-weight: 500;
  }
  .plan-title { color: var(--ui-text); }
  .plan-count { font-variant-numeric: tabular-nums; }
  .plan-head[hidden],
  .plan-progress[hidden] { display: none; }
  .plan-progress {
    height: 3px;
    margin-block: var(--ui-space-md);
    overflow: hidden;
    border-radius: var(--ui-radius-pill);
    background: var(--ui-surface-widget);
  }
  .plan-progress-bar {
    width: calc(var(--done, 0) * 100%);
    height: 100%;
    border-radius: inherit;
    background: var(--ui-accent);
    transition: width var(--ui-duration-medium) var(--ui-ease);
  }
  .permission-card .permission-head {
    display: flex;
    align-items: center;
    gap: var(--ui-space-md);
    margin-block-end: var(--ui-space-md);
  }
  .permission-card .permission-head > .acp-icon {
    flex: none;
    color: var(--ui-text-muted);
  }
  .permission-card .permission-head .mono {
    min-width: 0;
    color: var(--ui-text);
    overflow-wrap: anywhere;
  }
  .permission-card.frozen .permission-receipt {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    gap: var(--ui-space-md);
    min-width: 0;
    color: var(--ui-text);
    font-weight: 500;
  }
  .permission-card.frozen .permission-receipt > .acp-icon { flex: none; }
  .permission-card.frozen .permission-receipt-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .permission-card.frozen .permission-detail {
    color: var(--ui-text-muted);
    font-size: var(--ui-text-xs);
  }
  .permission-card.frozen .permission-detail > summary {
    min-height: 24px;
    line-height: 24px;
    cursor: pointer;
  }
  .permission-card.frozen .permission-detail[open] { flex: 1 1 100%; }
  .permission-card.frozen .permission-detail .loc { min-height: 24px; margin-inline-end: var(--ui-space-md); }
  .permission-card.frozen .permission-detail .raw { overflow-wrap: anywhere; }
  .consent .consent-head {
    display: flex;
    align-items: flex-start;
    gap: var(--ui-space-lg);
    min-width: 0;
  }
  .consent .consent-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    flex: none;
    border-radius: var(--ui-radius-pill);
    background: var(--ui-surface-warning);
    color: var(--ui-warning);
  }
  .consent .consent-title {
    margin: 0;
    color: var(--ui-text);
    font-size: var(--ui-text-xl);
    font-weight: 600;
    line-height: var(--ui-leading-tight);
    overflow-wrap: anywhere;
  }
  .consent .consent-warning {
    margin: var(--ui-space-lg) 0 0;
    color: var(--ui-warning);
    font-size: var(--ui-text-base);
    line-height: var(--ui-leading-body);
  }
  .consent .consent-facts {
    display: grid;
    gap: var(--ui-space-xs);
    min-width: 0;
    margin-block-start: var(--ui-space-lg);
    padding: var(--ui-space-lg);
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius-control);
    background: var(--ui-surface-widget);
  }
  .consent .consent-argv-chevron {
    display: inline-flex;
    flex: none;
    color: var(--ui-text-muted);
    transition: transform var(--ui-duration-fast) var(--ui-ease);
  }
  .consent .consent-argv[open] .consent-argv-chevron { transform: rotate(90deg); }
  @media (prefers-reduced-motion: reduce) {
    .composer .acp-skeleton { animation: none; }
    .plan-progress-bar { transition: none; }
    .consent .consent-argv-chevron { transition: none; }
  }
  /* 50-04 (UI-SPEC §5): the one forced colors block — pressed star, panel and
     list borders and the message-bar severities stay legible. */
  @media (forced-colors: active) {
    .model-picker-star[aria-pressed="true"] { color: Highlight; forced-color-adjust: auto; }
    .model-picker-list, [data-role='options-panel'] { border-color: CanvasText; }
    .view-menu { border-color: CanvasText; forced-color-adjust: auto; }
    .view-menu-item[aria-checked="true"] { border-color: Highlight; forced-color-adjust: auto; }
    .chat-mount > .mbar { border-color: CanvasText; forced-color-adjust: auto; }
    .mbar-list, .mbar-tabs, .mbar-entry { border-color: CanvasText; }
    .mbar-count[data-severity], .mbar-glyph[data-severity], .mbar-marker[data-severity] { color: CanvasText; forced-color-adjust: auto; }
    .row.tool .diffstat-add,
    .row.tool-run .tool-run-content .diffstat-add,
    .row.tool .diffstat-del,
    .row.tool-run .tool-run-content .diffstat-del { color: CanvasText; }
    .plan-progress-bar { background: Highlight; }
    .composer .acp-skeleton {
      background: Canvas;
      border: 1px solid CanvasText;
      animation: none;
      forced-color-adjust: auto;
    }
  }
  ${COMPONENT_RULES}${EMPTY_STATE_RULES}${CHAT_TRANSCRIPT_RULES}${CHAT_COMPOSER_RULES}
`;

/** The VS Code stylesheet: the `--ui-*` token block (VSCODE_UI_TOKENS), then the rules. */
export const PANEL_STYLES = `${vscodeUiTokenBlock()}${PANEL_RULES}`;
