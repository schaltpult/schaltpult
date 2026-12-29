// Per-command allowed keys for the overview validator (beyond the
// always-allowed `command`). Kept beside the validator for readability.
// Exhaustive over the command union: a new command cannot compile unlisted.
import type { OverviewIntentCommand } from "./contract.js";

export const OVERVIEW_ALLOWED_KEYS: Record<OverviewIntentCommand, readonly string[]> = {
  "overview/ready": [],
  "overview/local-ui": ["open"],
  "overview/activate": ["chatId"],
  "overview/find": [],
  "overview/start": ["chatId"],
  "overview/next-input": ["chatId"],
  "overview/rename": ["chatId", "title"],
  "overview/pin": ["chatId", "pinned"],
  "overview/mark-unread": ["chatId"],
  "overview/mark-all-read": [],
  "overview/cancel-turn": ["chatId"],
  "overview/restart-request": ["chatId"],
  "overview/close-request": ["chatId"],
  "overview/close-confirm": ["chatId"],
  "overview/close-cancel": ["chatId"],
  "overview/select-child": ["chatId", "childId"],
  "overview/toggle-expand": ["chatId", "childId"],
  "overview/toggle-idle-group": ["chatId", "childId"],
  "overview/child-cancel": ["chatId", "childId"],
};
