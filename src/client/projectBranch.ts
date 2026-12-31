// The git branch of the open project.

import { fieldsOf } from "../util/guards.js";
import { createProjectPoll, type ProjectPollContext } from "./projectPoll.js";

type ProjectBranch = {
  /** Undefined: not known, or the project is not in a git repository. */
  text(): string | undefined;
  /** Ask now, for the project that is open now. */
  refresh(): void;
  dispose(): void;
};

export function createProjectBranch(ctx: ProjectPollContext): ProjectBranch {
  const poll = createProjectPoll<{ readonly text: string | undefined }>(ctx, {
    route: "branch", timeoutMs: 5_000,
    decode(body) {
      const { branch, detached } = fieldsOf(body);
      return { text: typeof branch !== "string" || branch === "" ? undefined : detached === true ? `detached at ${branch}` : branch };
    },
    same: (before, now) => before?.text === now.text,
  });
  return { text: () => poll.value()?.text, refresh: poll.refresh, dispose: poll.dispose };
}
