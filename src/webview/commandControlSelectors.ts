// Selector fragments for the command controls rendered by the shared webview
// modules. The shell's connection gate reads these instead of mirroring each
// renderer's class names; each group names the owning module.

/** `composer.ts`: Send/Stop, Attach and the Send-later opener. */
export const COMPOSER_COMMAND_CONTROL_SELECTORS: readonly string[] = [
  "[data-role='composer-btn']",
  "[data-role='composer-attach']",
  "[data-role='composer-later']",
];

/** `interactionForms.ts` / `permissionCardParts.ts` / `optionsView.ts`: the
 * permission, elicitation and consent question controls. The label is listed
 * too: a click on its text switches the box. */
export const INTERACTION_COMMAND_CONTROL_SELECTORS: readonly string[] = [
  "[data-role='interaction-slot'] button",
  "[data-role='interaction-slot'] [role='button']",
  "[data-role='interaction-slot'] input[type='submit']",
  // The pending permission/elicitation cards live in the question timeline,
  // not the interaction slot: both containers are gate-listed.
  ".permission-card button",
  ".auto-approve",
  ".auto-approve input",
  ".auto-continue-choice",
  ".auto-continue input",
  ".elicitation-card button",
  ".consent .btn-row button",
  "[data-role='auth-card'] > button",
];

/** `savedPromptsPanel.ts`: Save and Remove of the saved-prompt panel. */
export const SAVED_PROMPT_COMMAND_CONTROL_SELECTORS: readonly string[] = [
  "[data-role='saved-prompt-save']",
  ".saved-prompt-remove",
];

/** `continueWithPanel.ts`: Continue of the Continue with panel. */
export const CONTINUE_COMMAND_CONTROL_SELECTORS: readonly string[] = [
  "[data-role='continue-with-submit']",
];

/** `overviewCards.ts` / `overviewGroups.ts` / `overviewComponent.ts`: card,
 * child-row, agent group, start, next-input and mark-all-read controls of the running view. */
export const OVERVIEW_COMMAND_CONTROL_SELECTORS: readonly string[] = [
  ".overview-next-input",
  ".overview-mark-read",
  ".card-menu",
  ".card-menu-item",
  ".card:not(.other-card) .card-main", // the others have their own state
  ".child-row:not([data-other-child-id]) .child-row-main",
  ".agent-group-open .agent-group-new",
  ".overview-start",
];

/** Every renderer-owned command control the shell gate marks. */
export const RENDERER_COMMAND_CONTROL_SELECTORS: readonly string[] = [
  ...COMPOSER_COMMAND_CONTROL_SELECTORS,
  ...INTERACTION_COMMAND_CONTROL_SELECTORS,
  ...SAVED_PROMPT_COMMAND_CONTROL_SELECTORS,
  ...CONTINUE_COMMAND_CONTROL_SELECTORS,
  ...OVERVIEW_COMMAND_CONTROL_SELECTORS,
];
