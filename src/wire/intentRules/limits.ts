// Per-intent size bounds shared by the intent rules (and the host composer clamp).
// The shared ceilings live in the host-neutral domain leaf; this module keeps
// the intent-local names and the composer bounds.

export {
  MAX_DRAFT_TEXT_LENGTH,
  MAX_ID_LENGTH,
  MAX_MIME_LENGTH,
  MAX_OPTION_VALUE_LENGTH,
  MAX_PROMPT_NAME_LENGTH,
  MAX_PROMPT_TEXT_LENGTH,
} from "../../domain/wireLimits.js";

export const MAX_ATTACHMENT_ID_LENGTH = 128;
/** Composer height clamp bounds — one source for both the
 * host mirror and the validator. */
export const COMPOSER_MIN_PX = 90;
export const COMPOSER_MAX_PX = 400;
