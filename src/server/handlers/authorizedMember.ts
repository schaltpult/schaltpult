// 8E4: shared family typing for the handler modules and their registry.
// `Extract<AuthorizedCommand, { command: C }>` drops a member whose command
// property is a union that also names commands outside the family; this helper
// keeps such a member because it only requires one family name to be in the
// member's command union.

import type { AuthorizedCommand } from "../authority/types.js";

/** The AuthorizedCommand member(s) whose command union contains a family name. */
export type AuthorizedMemberFor<C extends string> = AuthorizedCommand extends infer Member
  ? Member extends { command: infer K extends string }
    ? C extends K ? Member : never
    : never
  : never;
