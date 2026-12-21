// Launch-secret redactor, host-neutral. The web server and the VS Code host both
// build one per connection from the launched agent definition and hand it to the
// chat aggregate, so agent-authored text (stderr, crash output, error detail) never
// shows a launched argument or environment value. Values live only in this closure.

/** The two launch facts a redactor reads (structural: no connection import). */
export type RedactionSource = { args?: readonly string[]; env?: Readonly<Record<string, string>> };

/** Replace every launched argument/env value present in agent output.
 * Longest-first: a shorter secret that is a substring of a longer one must not
 * partially survive. */
export function secretRedactor(agentDefinition: RedactionSource): (text: string) => string {
  const secrets = [...(agentDefinition.args ?? []), ...Object.values(agentDefinition.env ?? {})]
    .filter(secret => secret.length >= 3)
    .sort((a, b) => b.length - a.length);
  if (secrets.length === 0) return text => text;
  return text => secrets.reduce((out, secret) => out.split(secret).join("[redacted]"), text);
}
