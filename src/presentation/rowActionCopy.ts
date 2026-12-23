// The names and questions of what a message row offers.

export const FORK_COPY = {
  edit: { label: "Edit in new chat (fork)", title: "Edit in new chat (fork)" },
  branch: { label: "Fork from here", title: "Fork from here" },
} as const;
export const REWIND_COPY = {
  label: "Edit here (rewind)",
  title: "Edit here (rewind)",
  running: "Going back…",
  question: "Remove this message and everything after it? This can't be undone. Files changed since then stay as they are.",
  attachments: "Its attachments have to be added again.",
  confirm: "Remove and edit",
  cancel: "Cancel",
} as const;
