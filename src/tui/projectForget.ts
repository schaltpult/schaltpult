// Forgetting a saved project in the terminal client: the picker and the
// question before the request. The open project is in use here.

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { FORGET_PROJECT_IN_USE, forgetProjectCopy } from "../presentation/forgetProjectCopy.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Dialog, MenuPage } from "./chatMenu.js";
import { choice, words } from "./questions.js";
import { cleanLine, cleanText } from "./sanitize.js";
import type { Theme } from "./theme.js";

export type ForgetProjectTarget = {
  readonly projectId: string;
  readonly name: string;
  readonly directory: string;
};

export type ForgetProjectAnswer = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export type ForgetProjectsHost = {
  /** The project open in this client; it is in use and cannot be forgotten. */
  readonly currentProjectId: string | undefined;
  forget(projectId: string): Promise<ForgetProjectAnswer>;
  /** Redraw after an answer arrives. */
  changed(): void;
  /** Close the overlay and give the keys back. */
  close(): void;
  /** A sentence on the line above the edge. */
  tell(text: string): void;
};

export function forgetProjectDialog(
  theme: Theme,
  host: ForgetProjectsHost,
  project: ForgetProjectTarget,
  afterForgotten: () => void,
): Dialog {
  let pending = false;
  let problem: string | undefined;
  return () => {
    const copy = forgetProjectCopy(cleanLine(project.name));
    return {
      key: `forget-project:${project.projectId}`,
      title: cleanLine(copy.title),
      rows: [
        ...copy.paragraphs.map(paragraph => words(cleanText(paragraph))),
        ...(problem === undefined ? [] : [words(theme.error(cleanLine(problem)))]),
        choice("Cancel", host.close),
        choice(pending ? "Forgetting…" : cleanLine(copy.confirm), () => {
          if (pending) return;
          pending = true;
          problem = undefined;
          host.changed();
          void host.forget(project.projectId).then(answer => {
            pending = false;
            if (!answer.ok) {
              problem = answer.reason;
              host.changed();
              return;
            }
            host.close();
            afterForgotten();
            host.tell(`${cleanLine(project.name)} was forgotten.`);
          }, (error: unknown) => {
            pending = false;
            problem = cleanLine(errorMessage(error));
            host.changed();
          });
        }),
      ],
    };
  };
}

export function forgetProjectsPage(
  theme: Theme,
  projects: readonly ForgetProjectTarget[],
  host: ForgetProjectsHost,
  afterForgotten: () => void,
): MenuPage {
  return {
    title: COMMAND_COPY["projects.forget"].label,
    empty: "There are no saved projects.",
    entries: () => projects.map(project => {
      const current = project.projectId === host.currentProjectId;
      return {
        id: project.projectId,
        label: cleanLine(project.name),
        detail: cleanLine(current ? FORGET_PROJECT_IN_USE : project.directory),
        ...(current
          ? { mark: theme.warning("in use"), stays: true, run: () => host.tell(FORGET_PROJECT_IN_USE) }
          : { ask: () => forgetProjectDialog(theme, host, project, afterForgotten) }),
      };
    }),
  };
}
