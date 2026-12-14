import { codeMask } from "./lexer";
import { type Resolution, resolve } from "./scope";
import { type Token, isIdentifier, isKeyword, isPunct, isWord, tokenize } from "./tokens";

/**
 * The passes the shake runs around darklua, for what its `remove_unused_variable`
 * rule leaves behind or gets wrong.
 *
 * TSTL declares a local ahead of the functions that use it when those are
 * hoisted above it (`local a, b` at the top, `a = 1` further down). darklua
 * counts that later `a = 1` as a use, so a local nothing reads survives with
 * its value. And where darklua does drop a name from a declaration with fewer
 * values than names, it drops every name without a value too, read or not,
 * which leaves their assignments writing globals.
 */

/**
 * Functions from Luau's standard library whose calls do nothing but return a
 * value, so a call whose result goes unused can be dropped. They can raise an
 * error given the wrong types, which TypeScript has already ruled out.
 */
export const BUILTIN_PURE_FUNCTIONS: readonly string[] = [
  ...[
    "abs",
    "acos",
    "asin",
    "atan",
    "atan2",
    "ceil",
    "clamp",
    "cos",
    "cosh",
    "deg",
    "exp",
    "floor",
    "fmod",
    "frexp",
    "ldexp",
    "lerp",
    "log",
    "log10",
    "max",
    "min",
    "modf",
    "noise",
    "pow",
    "rad",
    "round",
    "sign",
    "sin",
    "sinh",
    "sqrt",
    "tan",
    "tanh",
  ].map((name) => `math.${name}`),
  ...[
    "abs",
    "angle",
    "ceil",
    "clamp",
    "create",
    "cross",
    "dot",
    "floor",
    "magnitude",
    "max",
    "min",
    "normalize",
    "sign",
  ].map((name) => `vector.${name}`),
  ...[
    "arshift",
    "band",
    "bnot",
    "bor",
    "btest",
    "bxor",
    "byteswap",
    "countlz",
    "countrz",
    "extract",
    "lrotate",
    "lshift",
    "replace",
    "rrotate",
    "rshift",
  ].map((name) => `bit32.${name}`),
];

const LOCAL_LIST = /^([ \t]*)local ([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)+)[ \t]*;?[ \t]*$/;
const SPLIT_LIST = /^([ \t]*)local [A-Za-z_]\w*(?:[ \t]*;?[ \t]*local [A-Za-z_]\w*)*[ \t]*;?[ \t]*$/;

/** The offset each line starts at, for checking a line begins in code rather than in a long string. */
function lineStarts(lines: string[]): number[] {
  const starts: number[] = [];
  let offset = 0;

  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  return starts;
}

/** Rewrites each line that is only code and matches `pattern` with `rewrite`, keeping the line count. */
function rewriteCodeLines(text: string, pattern: RegExp, rewrite: (match: RegExpExecArray) => string): string {
  const mask = codeMask(text);
  const lines = text.split("\n");
  const starts = lineStarts(lines);

  return lines
    .map((line, index) => {
      const match = pattern.exec(line);

      if (!match || !mask[starts[index]] || mask.subarray(starts[index], starts[index] + line.length).includes(0)) {
        return line;
      }

      return rewrite(match);
    })
    .join("\n");
}

/**
 * Gives each name of a value-less `local a, b, c` its own statement on the
 * same line, so darklua drops only the names nothing uses.
 */
export function splitLocalLists(text: string): string {
  return rewriteCodeLines(text, LOCAL_LIST, ([, indent, names]) =>
    names
      .split(",")
      .map((name, index) => `${index === 0 ? indent : " "}local ${name.trim()};`)
      .join(""),
  );
}

/** Puts back together what `splitLocalLists` took apart and darklua kept. */
export function joinLocalLists(text: string): string {
  return rewriteCodeLines(text, SPLIT_LIST, ([line, indent]) => {
    const names = [...line.matchAll(/local ([A-Za-z_]\w*)/g)].map((match) => match[1]);

    return `${indent}local ${names.join(", ")}`;
  });
}

/**
 * darklua's `retain_lines` generator writes each statement it rebuilds with
 * no indentation. Gives such a line back the indentation it had going in.
 */
export function restoreIndentation(before: string[], after: string[]): string[] {
  if (before.length !== after.length) return after;

  const mask = codeMask(after.join("\n"));
  const starts = lineStarts(after);

  return after.map((line, index) => {
    const indent = /^[ \t]*/.exec(before[index])![0];

    if (indent === "" || line.trim() === "" || /^[ \t]/.test(line) || !mask[starts[index]]) return line;

    return indent + line;
  });
}

/** Tokens before which a statement may begin, so a name after one starts a statement. */
function endsStatement(token: Token | undefined): boolean {
  if (token === undefined) return true;
  if (token.kind === "number" || (token.kind === "string" && !token.backtick)) return true;
  if (token.kind === "name") {
    return (
      !isKeyword(token) || ["end", "do", "repeat", "break", "continue", "true", "false", "nil"].includes(token.text)
    );
  }

  return [")", "]", "}", "...", ";"].includes(token.text);
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function applyEdits(text: string, edits: Edit[]): string {
  let result = text;

  for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }

  return result;
}

/** The text a removal leaves: only the newlines, so every later line keeps its number. */
function newlinesOf(text: string): string {
  return text.replace(/[^\n]/g, "");
}

/**
 * Locals declared with no value whose every other appearance is an assignment
 * statement: written to, never read. Each such assignment becomes
 * `local name = value`, which darklua then drops (or keeps as a bare call when
 * the value is one), and the name leaves its declaration. Every name is
 * resolved to the local it means first, so a shadowing local of the same name
 * is never touched, and no assignment is left writing a global.
 */
function localiseDeadStores(tokens: Token[], resolution: Resolution): Edit[] {
  const { bindings, refers, declares, topOfBlock, pending } = resolution;
  const references = bindings.map((): number[] => []);

  for (let index = 0; index < tokens.length; index++) {
    if (refers[index] !== -1 && !declares[index]) references[refers[index]].push(index);
  }

  const edits: Edit[] = [];
  const removed = new Set<number>();

  for (const [id, binding] of bindings.entries()) {
    if (!binding.valueless || binding.uncertain) continue;

    const writes: Edit[] = [];
    let read = false;

    for (const index of references[id]) {
      const previous = tokens[index - 1];
      const next = tokens[index + 1];
      const statement = topOfBlock[index] === 1 && !pending[index];

      if (
        statement &&
        isPunct(next, "=") &&
        !isWord(previous, "local") &&
        !isWord(previous, "for") &&
        !isPunct(previous, ",") &&
        !isPunct(previous, "::")
      ) {
        writes.push({ start: tokens[index].start, end: tokens[index].start, text: "local " });
      } else if (
        statement &&
        isWord(previous, "function") &&
        isPunct(next, "(") &&
        !isWord(tokens[index - 2], "local")
      ) {
        writes.push({ start: previous.start, end: previous.start, text: "local " });
      } else {
        read = true;
        break;
      }
    }

    if (read) continue;

    edits.push(...writes);
    removed.add(id);
  }

  const statements = new Map<number, number[]>();

  for (const [id, binding] of bindings.entries()) {
    if (!binding.valueless) continue;

    const list = statements.get(binding.local) ?? [];

    list.push(id);
    statements.set(binding.local, list);
  }

  for (const [local, ids] of statements) {
    if (!ids.some((id) => removed.has(id))) continue;

    const kept = ids.filter((id) => !removed.has(id)).map((id) => bindings[id].name);
    const end = tokens[bindings[ids[ids.length - 1]].token].end;

    edits.push({ start: tokens[local].start, end, text: kept.length > 0 ? `local ${kept.join(", ")}` : "" });
  }

  return edits;
}

/** Whether the names a pure function is called through can be trusted to mean what they say. */
function trustedRoots(tokens: Token[]): (root: string, dotted: boolean) => boolean {
  const untrusted = new Set<string>();

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];

    if (!isIdentifier(token) || isPunct(tokens[index - 1], ".") || isPunct(tokens[index - 1], ":")) continue;

    // A root used other than to reach a field, or a function used other than to call it, could
    // have been declared or replaced here, so it is no longer the one the list means.
    if (!isPunct(tokens[index + 1], ".")) untrusted.add(`${token.text}.`);
    if (!isPunct(tokens[index + 1], "(")) untrusted.add(token.text);
  }

  return (root, dotted) => !untrusted.has(dotted ? `${root}.` : root);
}

/**
 * Drops statements that only call a pure function on literals, locals and
 * other such calls: what darklua leaves of `local unused = pure(...)`. Also
 * drops a `local` nothing reads whose value is pure by that measure but not by
 * darklua's, such as a table holding such a call.
 */
function dropPureCalls(
  tokens: Token[],
  { bindings, refers, declares, topOfBlock, pending }: Resolution,
  text: string,
  pure: ReadonlySet<string>,
): Edit[] {
  const trusted = trustedRoots(tokens);

  /** The index after a pure function's name, if one starts at `index` and is followed by its arguments. */
  function pureCallee(index: number): number {
    if (!isIdentifier(tokens[index]) || isPunct(tokens[index - 1], ".") || isPunct(tokens[index - 1], ":")) return -1;

    let name = tokens[index].text;
    let at = index + 1;

    while (isPunct(tokens[at], ".") && isIdentifier(tokens[at + 1])) {
      name += `.${tokens[at + 1].text}`;
      at += 2;
    }

    return isPunct(tokens[at], "(") && pure.has(name) && trusted(tokens[index].text, at > index + 1) ? at : -1;
  }

  /** The index after a pure expression starting at `index`, or -1. */
  function pureExpression(index: number): number {
    const token = tokens[index];

    if (token === undefined) return -1;
    if (token.kind === "number" || (token.kind === "string" && !token.backtick)) return index + 1;
    if (isWord(token, "true") || isWord(token, "false") || isWord(token, "nil")) return index + 1;
    if (isPunct(token, "-") && tokens[index + 1]?.kind === "number") return index + 2;

    if (isIdentifier(token)) {
      const callee = pureCallee(index);

      if (callee !== -1) return pureArguments(callee);

      const next = tokens[index + 1];
      const continues =
        next !== undefined &&
        (next.kind === "string" || [".", ":", "[", "(", "{"].some((punct) => isPunct(next, punct)));

      return continues ? -1 : index + 1;
    }

    if (isPunct(token, "(")) {
      const end = pureExpression(index + 1);

      return end !== -1 && isPunct(tokens[end], ")") ? end + 1 : -1;
    }

    if (isPunct(token, "{")) {
      let at = index + 1;

      while (!isPunct(tokens[at], "}")) {
        if (isIdentifier(tokens[at]) && isPunct(tokens[at + 1], "=")) at += 2;

        at = pureExpression(at);

        if (at === -1) return -1;
        if (isPunct(tokens[at], ",") || isPunct(tokens[at], ";")) at++;
        else if (!isPunct(tokens[at], "}")) return -1;
      }

      return at + 1;
    }

    return -1;
  }

  /** The index after the argument list opening at `index` if every argument is pure, or -1. */
  function pureArguments(index: number): number {
    let at = index + 1;

    if (isPunct(tokens[at], ")")) return at + 1;

    for (;;) {
      at = pureExpression(at);

      if (at === -1) return -1;
      if (isPunct(tokens[at], ")")) return at + 1;
      if (!isPunct(tokens[at], ",")) return -1;

      at++;
    }
  }

  const read = new Set<number>();

  for (let index = 0; index < tokens.length; index++) {
    if (refers[index] !== -1 && !declares[index]) read.add(refers[index]);
  }

  /** The index after `local name = value` starting at `index`, if nothing reads it and its value is pure. */
  function unusedLocal(index: number): number {
    const id = refers[index + 1];

    if (!isWord(tokens[index], "local") || !isPunct(tokens[index + 2], "=") || id === -1 || !declares[index + 1]) {
      return -1;
    }

    if (read.has(id) || bindings[id].uncertain) return -1;

    const end = pureExpression(index + 3);

    return end !== -1 && !isPunct(tokens[end], ",") ? end : -1;
  }

  const edits: Edit[] = [];

  for (let index = 0; index < tokens.length; index++) {
    if (!topOfBlock[index] || pending[index] || !endsStatement(tokens[index - 1])) continue;

    const callee = pureCallee(index);
    const end = callee === -1 ? unusedLocal(index) : pureArguments(callee);
    const next = tokens[end];

    if (end === -1) continue;

    // Whatever follows has to start the next statement, not carry on this one.
    const statementEnds =
      next === undefined || isPunct(next, ";") || (next.kind === "name" && !isWord(next, "and") && !isWord(next, "or"));

    if (!statementEnds) continue;

    const last = isPunct(next, ";") ? next : tokens[end - 1];
    const start = tokens[index].start;

    edits.push({ start, end: last.end, text: newlinesOf(text.slice(start, last.end)) });
    index = end - 1;
  }

  return edits;
}

/**
 * One round of the dead store passes over darklua's output, or undefined if
 * there was nothing for them to do. The line count never changes.
 */
export function removeDeadStores(text: string, pure: ReadonlySet<string>): string | undefined {
  const tokens = tokenize(text);
  const resolution = resolve(tokens);

  // A chunk the walk could not follow is left as darklua made it.
  if (!resolution.balanced) return undefined;
  const edits = [...localiseDeadStores(tokens, resolution), ...dropPureCalls(tokens, resolution, text, pure)];

  return edits.length > 0 ? applyEdits(text, edits) : undefined;
}
