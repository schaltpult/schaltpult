// Host-neutral payload ceilings shared by the wire intent rules, the server
// authority and the files helpers. Browser-safe: no imports.

/** Bounded agent/settings name. */
export const MAX_NAME_LENGTH = 256;
/** Bounded interaction/content key ceiling. */
export const MAX_INTERACTION_ID_LENGTH = 256;
/** The chat/anchor anchor bound, shared by both reports. */
export const MAX_ANCHOR_ITEM_ID = 256;
export const MAX_FAILED_CHAT_ID = 256;
export const MAX_CAPTURED_TOKEN = 256;
/** A project-relative wire path (`files/read`, `files/list`, `chat/list-files`). */
export const MAX_FILE_WIRE_PATH = 1_024;
/** The one line ceiling stored locations are also sanitized to. */
export const MAX_FILE_LINE = 10_000_000;
export const MAX_URL_RESULT_REASON = 200;

/** Panel intent caps. */
export const MAX_ID_LENGTH = 256;
export const MAX_PROMPT_TEXT_LENGTH = 100_000;
export const MAX_DRAFT_TEXT_LENGTH = 100_000;
export const MAX_PROMPT_NAME_LENGTH = 1_000;
export const MAX_OPTION_VALUE_LENGTH = 1_000;
export const MAX_MIME_LENGTH = 64;
export const MAX_FILE_NAME_LENGTH = 256;
export const MAX_URI_LENGTH = 4_096;
export const MAX_CWD_DIR_LENGTH = 4_096;
export const MAX_TOOL_CWD_LENGTH = 4_096;
export const MAX_START_ID_LENGTH = 128;

/** Elicitation content bounds. */
export const MAX_CONTENT_FIELDS = 64;
export const MAX_CONTENT_KEY_LENGTH = 256;
export const MAX_CONTENT_VALUE_LENGTH = 20_000;
export const MAX_CONTENT_ARRAY_ITEMS = 100;

/** Token/id shape lengths (base64url alphabet). */
export const TAB_TOKEN_BYTES = 16;
export const RESUME_TOKEN_LENGTH = 22;
export const MAX_TAB_ID_LENGTH = 64;
export const MAX_ACTION_ID_LENGTH = 128;
export const MAX_CLONE_TICKET_LENGTH = 128;
export const MAX_FAILED_ID_LENGTH = 128;
