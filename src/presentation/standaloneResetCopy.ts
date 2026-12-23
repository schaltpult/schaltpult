// What a reset of the standalone server does, for each of its clients.

import { buildResetCopy } from "../wire/resetPhrase.js";

export const WEB_RESET_COPY = buildResetCopy({
  title: "Reset Schaltpult settings and state",
  upFront: ["The Schaltpult server restarts at the end. If the restart fails, the server stops and you have to start it again."],
  removes: [
    "Removes Schaltpult settings, agent definitions and stored state for every project on this server.",
    "Browser preferences are cleared in connected tabs only. The project list is kept.",
  ],
  keeps: [],
  endsWith: ["Open chats and unsaved edits in every connected tab are lost and their agents are terminated."],
});
