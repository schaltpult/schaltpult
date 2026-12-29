// The composer's host-neutral copy: help text, notes and action labels shared
// by the mounted composer (and available to other clients). Pure string data.

export const COMPOSER_HELP_ESCAPE = "Esc stops the running agent turn.";
export const COMPOSER_HELP_TEXT = `Enter to send; Shift+Enter for a new line; While the agent works, Alt+Enter does the opposite of Enter: send now or queue. Type / for commands and @ for files. ${COMPOSER_HELP_ESCAPE}`;
export const NOT_READY_NOTE = "Files were not attached because the composer is not ready.";
export const TOO_LONG_HINT = "Shorten it to send it. Only the beginning is saved as a draft.";
export const STOP_HINT = "Stop agent turn (Esc)";
export const SEND_NOW_LABEL = "Send now";
export const QUEUE_LABEL = "Queue";
export const ADD_TO_QUEUE_LABEL = "Add to queue";
export const IMAGE_UNSUPPORTED_NOTE = "This agent does not support image attachments — remove the image to send your message.";
export const ATTACH_UNSUPPORTED_NOTE = "This agent does not support file attachments.";
export const NOT_CONNECTED_TO_SERVER = "Not connected to the server.";
