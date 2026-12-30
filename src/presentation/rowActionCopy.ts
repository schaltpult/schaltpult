// The names and questions of what a message row offers.

import { COMMAND_COPY } from "./commandCopy.js";

const editFork = COMMAND_COPY["message.editInNewFork"];
const forkHere = COMMAND_COPY["message.forkFromHere"];
const rewind = COMMAND_COPY["message.rewind"];

export const FORK_COPY = {
  edit: { label: editFork.label, title: editFork.label },
  branch: { label: forkHere.label, title: forkHere.label },
} as const;
export const REWIND_COPY = {
  label: rewind.label,
  title: rewind.label,
  running: rewind.progress,
  question: rewind.question,
  attachments: rewind.attachments,
  confirm: rewind.confirm,
  cancel: rewind.cancel,
} as const;
