// "Worktrees" in the terminal: make one for this chat, tell the agent to work
// in one that is there, and remove those that are done.

import { hasMessages } from "../presentation/chatMarkdown.js";
import { withEllipsis } from "../presentation/commandCopy.js";
import { removeQuestion, worktreeAbout, worktreeInstructions, WORKTREES_COPY, worktreesNote, worktreeTitle, worktreeWarning } from "../presentation/worktrees.js";
import type { MenuHost, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { createQuestions, words } from "./questions.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";

type Tree = { readonly name: string; readonly path: string };

/** Reads the worktrees when it is opened. */
export function worktreesPage(client: TuiClient, theme: Theme, host: MenuHost): MenuPage {
  const { worktrees, feed } = client;
  const { answer, askFor } = createQuestions(theme, host.close);
  const chatId = feed.model.session.currentChatId;
  void worktrees.load();

  function begin(tree: Tree): void {
    // The user may have gone to another chat, whose message box is not meant.
    if (feed.surface() !== "chat" || feed.model.session.currentChatId !== chatId) return;
    // A chat with a history keeps its name.
    if (!hasMessages(feed.transcript.items())) client.projectCommand({ command: "overview/rename", chatId, title: worktreeTitle(tree) });
    if (!host.append(worktreeInstructions(tree))) host.tell(WORKTREES_COPY.full);
  }

  /** The menu is closed by now, so a problem is told below the chat. */
  function tellProblem(): boolean {
    const now = worktrees.answer();
    if (now?.problem === undefined) return false;
    host.tell(cleanLine(worktreesNote(now)));
    return true;
  }

  async function create(name: string): Promise<void> {
    if (name.trim() === "") return;
    host.tell(WORKTREES_COPY.working);
    const made = await worktrees.create(name);
    if (tellProblem()) return;
    host.tell("");
    if (made !== undefined) {
      begin(made);
      if (made.warning !== undefined) host.tell(cleanLine(worktreeWarning(made.warning)));
    }
  }

  async function remove(tree: Tree): Promise<void> {
    host.tell(WORKTREES_COPY.working);
    await worktrees.remove(tree.path);
    if (!tellProblem()) host.tell("");
  }

  const treePage = (tree: Tree): MenuPage => ({
    title: cleanLine(worktreeTitle(tree)),
    note: () => cleanLine(tree.path),
    entries: () => [
      { id: "use", label: WORKTREES_COPY.use, run: () => { host.close(); begin(tree); } },
      {
        id: "remove", label: withEllipsis(WORKTREES_COPY.remove),
        ask: () => () => ({
          key: "remove-worktree", title: cleanLine(removeQuestion(tree)),
          rows: [words(WORKTREES_COPY.removeAbout), answer(WORKTREES_COPY.cancel), answer(WORKTREES_COPY.remove, () => { void remove(tree); })],
        }),
      },
    ],
  });

  return {
    title: WORKTREES_COPY.title,
    note: () => {
      const now = worktrees.answer();
      return [
        worktrees.busy() ? WORKTREES_COPY.loading : now === undefined ? "" : cleanLine(worktreesNote(now)),
        WORKTREES_COPY.about,
      ].filter(text => text !== "").join(" ");
    },
    entries: () => [
      {
        id: "\u001fcreate", label: withEllipsis(WORKTREES_COPY.create),
        ask: () => askFor("worktree", WORKTREES_COPY.create, WORKTREES_COPY.branch, "", WORKTREES_COPY.create, name => { void create(name); }, [WORKTREES_COPY.next]),
      },
      ...(worktrees.answer()?.worktrees ?? []).map(tree => ({
        id: tree.path, label: cleanLine(tree.name), detail: `${cleanLine(tree.path)} · ${worktreeAbout(tree)}`, open: () => treePage(tree),
      })),
    ],
  };
}
