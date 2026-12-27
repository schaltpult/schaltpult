// Bounded matching of agent-supplied regular-expression patterns.
// Pure module: no DOM, vscode or node imports.
//
// A running match cannot be stopped, and worker threads are unavailable in the
// webview. So the work is estimated before: each pattern gets the longest text
// it may be run against, and a longer text counts as unconstrained.

/** No pattern is run against a longer text, however simple it is. */
const MAX_TEXT_CHARS = 10_000;
/** A pattern that is slow on shorter texts than this is not used at all. */
const MIN_TEXT_CHARS = 16;
/** Steps of the matcher that one check may take; well below 100 ms. */
const MAX_STEPS = 2_000_000;

/** The characters one part of a pattern can match, out of the sample. */
type Chars = ReadonlySet<string>;

type Part =
  | { kind: "chars"; chars: Chars }
  | { kind: "reference" }
  | { kind: "wordBoundary" }
  | { kind: "group"; look?: "ahead" | "behind"; branches: Part[][] }
  /** `open`: the text can offer several places where the repeat may end and
   * the match go on, so all of them may be tried. Set by `link`. */
  | { kind: "repeat"; body: Part; min: number; max: number; open: boolean };

/** Latin-1 and a few signs that `\s` and `.` treat specially. */
const SAMPLE = [...Array.from({ length: 256 }, (_, code) => String.fromCharCode(code)), "\u2028", "\u3000", "\ufeff", "\u4e2d"];
const ESCAPE = /\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|c[A-Za-z]|k<[^>]+>|0[0-7]{0,2}|[1-9]\d*|[\s\S])/y;
const UNICODE_ESCAPE = /\\(?:u\{[0-9a-fA-F]+\}|[pP]\{[^}]+\})/y;
const CLASS = /\[(?:\\[\s\S]|[^\]\\])*\]/y;
const GROUP_HEAD = /\((?:\?(?:[:=!]|<[=!]|<[^>]+>))?/y;
const QUANTIFIER = /(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/y;

/** As JSON Schema means it, with Unicode classes such as `\p{L}`; a pattern that
 * is valid only without them is taken as it is. Undefined: invalid. */
function compile(pattern: string): RegExp | undefined {
  for (const flags of ["u", ""]) {
    try { return new RegExp(pattern, flags); } catch { /* the next way, or invalid */ }
  }
  return undefined;
}

/** Two character ranges overlap only if one holds an end of the other, so the
 * ends that the pattern names are enough beside the common characters. */
function sampleFor(pattern: string): Chars {
  const named = [...pattern.matchAll(/\\u([0-9a-fA-F]{4})/g)].map(match => String.fromCharCode(parseInt(match[1]!, 16)));
  const codePoints = [...pattern.matchAll(/\\u\{([0-9a-fA-F]+)\}/g)]
    .map(match => parseInt(match[1]!, 16)).filter(code => code <= 0x10ffff).map(code => String.fromCodePoint(code));
  return new Set([...SAMPLE, ...pattern.split(""), ...pattern, ...named, ...codePoints]);
}

/** The parts of a valid pattern, in the order in which they are matched. */
function parse(pattern: string, unicode: boolean, sample: Chars): Part[][] {
  let i = 0;
  const take = (token: RegExp): RegExpExecArray | null => {
    token.lastIndex = i;
    const match = token.exec(pattern);
    if (match !== null) i += match[0].length;
    return match;
  };
  const charsOf = (source: string): Chars => {
    // The sample does not say which characters two Unicode classes share.
    if (unicode && /\\[pP]\{/.test(source)) return sample;
    const one = new RegExp(`^${source}$`, unicode ? "u" : "");
    const chars = new Set([...sample].filter(char => one.test(char)));
    // None: a character outside the sample, so nothing is known about it.
    return chars.size > 0 ? chars : sample;
  };
  const single = (): Part | undefined => {
    const token = (take(CLASS) ?? (unicode ? take(UNICODE_ESCAPE) : null) ?? take(ESCAPE))?.[0];
    const source = token ?? (unicode ? String.fromCodePoint(pattern.codePointAt(i)!) : pattern[i]!);
    if (token === undefined) i += source.length;
    if (source === "^" || source === "$" || source === "\\B") return undefined;
    if (source === "\\b") return { kind: "wordBoundary" };
    if (/^\\[1-9k]/.test(source)) return { kind: "reference" };
    return { kind: "chars", chars: token !== undefined || source === "." ? charsOf(source) : new Set(source) };
  };
  const branches = (backwards: boolean): Part[][] => {
    const all: Part[][] = [[]];
    while (i < pattern.length && pattern[i] !== ")") {
      if (pattern[i] === "|") { all.push([]); i++; continue; }
      const head = take(GROUP_HEAD)?.[0];
      let part: Part | undefined;
      if (head === undefined) {
        part = single();
      } else {
        const look = !/[=!]$/.test(head) ? undefined : head.includes("<") ? "behind" : "ahead";
        part = { kind: "group", look, branches: branches(look === undefined ? backwards : look === "behind") };
        i++;
      }
      if (part === undefined) continue;
      const quantifier = take(QUANTIFIER);
      if (quantifier !== null) {
        const [, sign, least, comma, most] = quantifier;
        const min = sign === undefined ? Number(least) : sign === "+" ? 1 : 0;
        const max = sign === "?" ? 1 : sign !== undefined ? Infinity : comma === undefined ? min : most === "" ? Infinity : Number(most);
        part = { kind: "repeat", body: part, min, max, open: false };
      }
      all.at(-1)!.push(part);
    }
    // A look-behind is matched from its end to its start.
    if (backwards) for (const branch of all) branch.reverse();
    return all;
  };
  return branches(false);
}

/** A repeat over a repeat (`(a+)+`) or over an alternation (`(a|a)*`) can take
 * exponential time. */
function hasNestedChoice(parts: readonly Part[], repeated = false): boolean {
  return parts.some(part =>
    part.kind === "repeat" ? repeated || hasNestedChoice([part.body], true)
      : part.kind === "group" && ((repeated && part.branches.length > 1) || part.branches.some(branch => hasNestedChoice(branch, repeated))));
}

/** What can stand at a position: the characters there, those of them that
 * belong to a repeat, and whether the pattern can also end there. */
type Next = { chars: Chars; repeated: Chars; end: boolean };
const NONE: Chars = new Set();
const END: Next = { chars: NONE, repeated: NONE, end: true };

const either = (a: Next, b: Next): Next =>
  ({ chars: new Set([...a.chars, ...b.chars]), repeated: new Set([...a.repeated, ...b.repeated]), end: a.end || b.end });
const overlap = (a: Chars, b: Chars): boolean => [...a].some(char => b.has(char));

/** Marks the open repeats and returns what the parts can start with, given
 * what stands after them. Undefined when repeats of the same characters stand
 * next to each other (`a*a*`, `(a*)b?(a*)`): those are refused. */
function link(parts: readonly Part[], after: Next, sample: Chars): Next | undefined {
  let next = after;
  for (const part of [...parts].reverse()) {
    if (part.kind === "chars") {
      next = { chars: part.chars, repeated: NONE, end: false };
    } else if (part.kind === "wordBoundary") {
      next = { ...next, repeated: NONE };
    } else if (part.kind === "reference") {
      next = either({ ...END, chars: sample }, next); // any text, also none
    } else if (part.kind === "group") {
      const { look, branches } = part;
      const starts = branches.map(branch => link(branch, look === undefined ? next : END, sample));
      if (starts.includes(undefined)) return undefined;
      // A look-around takes no text, but it runs wherever a repeat before it
      // may end. A look-behind starts with characters that are already matched.
      if (look === "behind") next = either({ ...END, chars: sample }, next);
      else next = (starts as Next[]).reduce(either, look === undefined ? starts[0]! : next);
    } else {
      const body = link([part.body], END, sample)!;
      const varies = part.max > part.min;
      if (varies && overlap(body.chars, next.repeated)) return undefined;
      // The next part cannot start inside the repeat: only one end is possible.
      part.open = varies && overlap(body.chars, next.chars);
      const own: Next = { ...body, repeated: varies ? body.chars : NONE };
      next = part.min === 0 || body.end ? either(own, next) : own;
    }
  }
  return next;
}

/** The ways to arrive at a part. `ends` counts the places in the text that were
 * chosen for them: k places in order are about length^k / k! ways. */
type Ways = { count: number; ends: number };

/** One more place in the text, or one of `limit` places if those are fewer. */
function choose(ways: Ways, length: number, limit: number): Ways {
  const places = (length + ways.ends + 1) / (ways.ends + 1);
  return limit <= places ? { ...ways, count: ways.count * limit } : { count: ways.count * places, ends: ways.ends + 1 };
}

/** Upper estimate of the steps for a text that does not match. */
function stepsFor(branches: readonly Part[][], anchored: boolean, length: number): number {
  let steps = 0;
  const walk = (parts: readonly Part[], from: Ways): Ways => {
    let ways = from;
    for (const part of parts) {
      if (part.kind === "group") {
        const arrived = part.branches.map(branch => walk(branch, part.look === "behind" ? { ...ways, ends: 0 } : ways));
        // A look-around gives one answer, whatever it tried.
        if (part.look === undefined) ways = { count: arrived.reduce((sum, { count }) => sum + count, 0), ends: Math.min(...arrived.map(({ ends }) => ends)) };
      } else if (part.kind === "repeat") {
        walk([part.body], { ...ways, count: ways.count * Math.max(part.min, Math.min(part.max, length)) });
        if (part.open) ways = choose(ways, length, part.max - part.min + 1);
      } else {
        steps += ways.count * (part.kind === "reference" ? length : 1);
      }
    }
    return ways;
  };
  // Without `^` the match is tried from every place in the text.
  const start: Ways = { count: 1, ends: 0 };
  for (const branch of branches) walk(branch, anchored ? start : choose(start, length, Infinity));
  return steps;
}

/** The longest text the pattern may be run against; 0 for an invalid pattern
 * and for one that must not be run at all. */
export function longestCheckedText(pattern: string): number {
  const compiled = compile(pattern);
  if (compiled === undefined) return 0;
  // Flags inside the pattern (`(?i:a)`) change what its characters mean.
  if (/\(\?[ims-]/.test(pattern)) return 0;
  const sample = sampleFor(pattern);
  const branches = parse(pattern, compiled.unicode, sample);
  if (branches.some(branch => hasNestedChoice(branch) || link(branch, END, sample) === undefined)) return 0;
  const anchored = pattern.startsWith("^") && branches.length === 1;
  let fits = 0;
  let tooLong = MAX_TEXT_CHARS + 1;
  while (tooLong - fits > 1) {
    const length = Math.floor((fits + tooLong) / 2);
    if (stepsFor(branches, anchored, length) <= MAX_STEPS) fits = length;
    else tooLong = length;
  }
  return fits < MIN_TEXT_CHARS ? 0 : fits;
}

/** Whether an agent's pattern is used at all. */
export function isSafePattern(pattern: string): boolean {
  return longestCheckedText(pattern) > 0;
}

/** The only way to run an agent's pattern: false when the text is known not to
 * match. A text too long for the pattern counts as unconstrained. */
export function fitsPattern(pattern: string, text: string): boolean {
  return text.length > longestCheckedText(pattern) || compile(pattern)!.test(text);
}
