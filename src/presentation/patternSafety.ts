// Static safety check for agent-supplied regular-expression patterns.
// Pure module: no DOM, vscode or node imports.

/** Host-side pattern checks are bounded: above this length the pattern is
 * treated as unconstrained so no regex can run unbounded against a long
 * answer. Type and length constraints still apply. */
export const PATTERN_CHECK_MAX_INPUT_CHARS = 10_000;

const QUANTIFIER_BRACES = /^\{\d+(,\d*)?\}/;

function isQuantifierAt(pattern: string, i: number): boolean {
  const c = pattern[i];
  if (c === "*" || c === "+" || c === "?") return true;
  return c === "{" && QUANTIFIER_BRACES.test(pattern.slice(i));
}

type QuantifiedAtom = { kind: "literal"; char: string } | { kind: "any" };

function quantifierLength(pattern: string, i: number): number {
  const c = pattern[i];
  if (c === "*" || c === "+" || c === "?") return 1;
  if (c === "{") {
    const match = QUANTIFIER_BRACES.exec(pattern.slice(i));
    return match === null ? 0 : match[0].length;
  }
  return 0;
}

function atomsOverlap(a: QuantifiedAtom, b: QuantifiedAtom): boolean {
  return a.kind === "any" || b.kind === "any" || a.char === b.char;
}

/** Adjacent quantified atoms that can match the same characters backtrack
 * polynomially (e.g. `a*a*a*a*`); conservatively treat classes, `.` and
 * broad escapes as matching anything. */
function hasAdjacentQuantifiedOverlap(pattern: string): boolean {
  let i = 0;
  const scan = (inGroup: boolean): boolean => {
    let previous: QuantifiedAtom | undefined;
    while (i < pattern.length) {
      const c = pattern[i]!;
      if (c === ")") {
        if (!inGroup) { i++; continue; }
        i++;
        return false;
      }
      if (c === "|") { previous = undefined; i++; continue; }
      if (c === "^" || c === "$") { i++; continue; }
      if (c === "*" || c === "+" || c === "?") { i++; continue; }
      if (c === "{") {
        const len = quantifierLength(pattern, i);
        i += len > 0 ? len : 1;
        continue;
      }
      let atom: QuantifiedAtom = { kind: "any" };
      let consumes = true;
      if (c === "(") {
        i++;
        if (pattern[i] === "?") {
          i++;
          const modifier = pattern[i];
          if (modifier === ":") {
            i++;
          } else if (modifier === "=" || modifier === "!") {
            i++;
            consumes = false;
          } else if (modifier === "<") {
            i++;
            if (pattern[i] === "=" || pattern[i] === "!") {
              i++;
              consumes = false;
            } else {
              while (i < pattern.length && /\w/.test(pattern[i]!)) i++;
              if (pattern[i] === ">") i++;
            }
          } else if (modifier === "*") {
            i++;
          }
        }
        if (scan(true)) return true;
        atom = { kind: "any" };
      } else if (c === "[") {
        i++;
        while (i < pattern.length && pattern[i] !== "]") {
          if (pattern[i] === "\\") i++;
          i++;
        }
        if (pattern[i] === "]") i++;
        atom = { kind: "any" };
      } else if (c === "\\") {
        const next = pattern[i + 1];
        if (next === undefined) return false;
        i += 2;
        if (next === "d" || next === "D" || next === "w" || next === "W" || next === "s" || next === "S" || next === "p" || next === "P") {
          if ((next === "p" || next === "P") && pattern[i] === "{") {
            while (i < pattern.length && pattern[i] !== "}") i++;
            if (pattern[i] === "}") i++;
          }
          atom = { kind: "any" };
        } else if (next === "b" || next === "B") {
          consumes = false;
        } else if (/[A-Za-z0-9]/.test(next)) {
          atom = { kind: "any" };
        } else {
          atom = { kind: "literal", char: next };
        }
      } else {
        i++;
        atom = { kind: "literal", char: c };
      }
      if (!consumes) { previous = undefined; continue; }
      let quantified = false;
      const qlen = quantifierLength(pattern, i);
      if (qlen > 0) {
        // An exact count `{n}` matches one fixed length and cannot backtrack.
        quantified = !/^\{\d+\}$/.test(pattern.slice(i, i + qlen));
        i += qlen;
        if (pattern[i] === "?") i++;
      }
      if (quantified) {
        if (previous !== undefined && atomsOverlap(previous, atom)) return true;
        previous = atom;
      } else {
        previous = undefined;
      }
    }
    return false;
  };
  return scan(false);
}

/** An agent-supplied pattern is only honored when static analysis says
 * it cannot backtrack catastrophically — quantifier nesting (star height ≥ 2,
 * e.g. `(a+)+`) or a quantified group containing alternation (`(a|a)*`). A
 * length cap cannot bound exponential backtracking, and worker-thread matching
 * is unavailable in the webview, so risky patterns are dropped at parse time
 * and the field degrades to unconstrained text. */
export function isSafePattern(pattern: string): boolean {
  if (hasAdjacentQuantifiedOverlap(pattern)) return false;
  const groups: { risky: boolean }[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") { i++; continue; }
    if (c === "[") { // character class — quantifiers/| inside are literal
      i++;
      while (i < pattern.length && pattern[i] !== "]") { if (pattern[i] === "\\") i++; i++; }
      continue;
    }
    if (c === "(") {
      groups.push({ risky: false });
      // skip group modifiers: (?: (?= (?! (?<= (?<! (?<name> — their leading
      // ? must not be mistaken for a quantifier over the group body
      if (pattern[i + 1] === "?") {
        i += 2; // past ( ?
        if (pattern[i] === "<") {
          i++;
          if (pattern[i] !== "=" && pattern[i] !== "!") while (i < pattern.length && /\w/.test(pattern[i])) i++;
        }
      } else if (pattern[i + 1] === "*") {
        i++; // (*atomic:…)
      }
      continue;
    }
    if (c === ")") {
      const g = groups.pop();
      if (g === undefined) return false; // unbalanced — invalid regex, refuse
      const quantified = isQuantifierAt(pattern, i + 1);
      if (quantified && g.risky) return false;
      // inner riskiness contaminates the parent even when the inner group
      // itself is unquantified: ((a+))* is (a+)+ in disguise
      if (g.risky && groups.length > 0) groups[groups.length - 1].risky = true;
      if (quantified && groups.length > 0) groups[groups.length - 1].risky = true;
      continue;
    }
    if (c === "|" || isQuantifierAt(pattern, i)) {
      if (groups.length > 0) groups[groups.length - 1].risky = true;
      if (c === "{") while (i < pattern.length && pattern[i] !== "}") i++;
      continue;
    }
  }
  return groups.length === 0;
}
