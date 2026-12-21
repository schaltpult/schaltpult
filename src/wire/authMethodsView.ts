// The auth card's method list, shared by the server card builder and the
// VS Code panel so both hosts project advertised methods identically.

import type { AuthMethodView } from "../connection/initializeTypes.js";
import type { AuthCardMessage } from "./protocol.js";

export function authMethodsView(methods: readonly AuthMethodView[]): AuthCardMessage["methods"] {
  return methods.map((method) => ({
    id: method.id,
    name: method.name,
    type: method.type,
    ...(method.description !== undefined ? { description: method.description } : {}),
  }));
}
