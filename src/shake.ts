import { flattenConcatChains } from "./concat";
import {
  BUILTIN_PURE_FUNCTIONS,
  joinLocalLists,
  removeDeadStores,
  restoreIndentation,
  splitLocalLists,
} from "./dead-stores";
import { removeDeadFunctions } from "./dead-functions";
import { codeMask, deepestGrouping } from "./lexer";
import { type Line, inserted, isBlank, render, splitLines } from "./lines";

/**
 * Tree-shakes flattened output by removing unused top-level locals.
 *
 * Flattening turns every module export into a top-level `local`, so dead
 * code elimination becomes a matter of dropping locals nothing references.
 * The heavy lifting is done by darklua (via its wasm build): the
 * `remove_unused_variable` rule removes unused locals and local functions
 * while preserving side effects (`local x = call()` becomes `call()`), and
 * `remove_empty_do` cleans up any scopes left empty by that removal. The
 * passes in `dead-functions.ts` and `dead-stores.ts` run between darklua's
 * rounds for what it leaves: functions only named by one another, locals that
 * are only ever assigned, and calls to pure functions.
 */
interface DarkluaWasm {
  process_code(code: string, config: unknown): string;
}

const DARKLUA_CONFIG = {
  rules: ["remove_unused_variable", "remove_empty_do"],
  generator: "retain_lines",
};

/**
 * The deepest nesting of parenthesised expressions shaking will hand to darklua.
 *
 * darklua-wasm 0.1.0 parses with a full_moon that backtracks on nested groups,
 * so each level roughly triples the parse time. A template literal of
 * ternaries, whose groups flattening has to keep because each one ends an
 * if-expression, takes 0.1 to 0.5 seconds per line at 8 deep, 0.3 to 2 at 9
 * and 1.5 to 5 at 10, depending on machine load. Past this depth the file is
 * left unshaken.
 */
export const MAX_GROUPING_DEPTH = 8;

/**
 * The most rounds of darklua and the dead store passes. Each round only goes
 * one link further down a chain of locals that fed each other, so real code
 * settles in two or three.
 */
const MAX_ROUNDS = 16;

export interface ShakeOptions {
  /** Functions besides Luau's built-in maths whose calls may be dropped when their result goes unused. */
  pureFunctions?: readonly string[];
  warn?: (message: string) => void;
}

const HEADER_COMMENT = /^--\[\[[^\n]*\]\]$/;

let darklua: DarkluaWasm | undefined;

function loadDarklua(): DarkluaWasm {
  if (darklua) return darklua;

  try {
    darklua = require("darklua-wasm") as DarkluaWasm;
  } catch {
    throw new Error(
      "tstl-bundle-flatten: the `shake` option requires darklua-wasm as a peer dependency. " +
        "Install it with: bun add -D darklua-wasm",
    );
  }

  return darklua;
}

/**
 * Shakes the lines, or returns them untouched and passes `warn` the reason if
 * they nest too deep for darklua to parse in reasonable time.
 */
export function shakeLines(lines: Line[], { pureFunctions = [], warn }: ShakeOptions = {}): Line[] {
  // darklua's parser is exponential in parenthesis nesting, and TSTL nests one level per value in
  // a template literal, so a long enough interpolated string never finishes parsing.
  const input = flattenConcatChains(lines);
  const code = render(input);
  const deepest = deepestGrouping(code, codeMask(code));

  if (deepest.depth > MAX_GROUPING_DEPTH) {
    warn?.(tooDeep(code, deepest));

    return lines;
  }

  const pure = new Set([...BUILTIN_PURE_FUNCTIONS, ...pureFunctions]);
  let current = code;
  let shaken = code;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const split = splitLocalLists(current);
    const processed = loadDarklua().process_code(split, DARKLUA_CONFIG).split("\n");

    shaken = joinLocalLists(restoreIndentation(split.split("\n"), processed).join("\n"));

    const next = removeDeadFunctions(shaken) ?? removeDeadStores(shaken, pure);

    if (next === undefined) break;

    current = next;
  }

  const shakenLines = shaken.split("\n");

  // `retain_lines` keeps the line count identical, blanking out what it
  // removed, so output line N still corresponds to input line N. If a
  // darklua release ever stops holding to that, give up on the mapping
  // entirely rather than point every later line at the wrong TypeScript.
  const aligned = shakenLines.length === input.length;

  const tracked: Line[] = shakenLines.map((text, index) => ({
    text,
    src: aligned ? input[index].src : -1,
  }));

  // A trailing empty element is the file's final newline, not a line.
  const trailingNewline = tracked.length > 0 && tracked[tracked.length - 1].text === "";
  const body = trailingNewline ? tracked.slice(0, -1) : tracked;

  // The retain_lines generator leaves blank lines where code was removed
  // (sometimes mid-statement); strip them all and let formatting rebuild the
  // spacing at natural code boundaries.
  const compact = body.filter((line) => !isBlank(line.text));

  if (trailingNewline) compact.push(inserted(""));

  // Keep the generated-by header visually separated.
  if (compact.length > 1 && HEADER_COMMENT.test(compact[0].text)) {
    compact.splice(1, 0, inserted(""));
  }

  return compact;
}

export function shakeBundle(code: string, options?: ShakeOptions): string {
  return render(shakeLines(splitLines(code), options));
}

function tooDeep(code: string, { depth, index }: { depth: number; index: number }): string {
  const lineStart = code.lastIndexOf("\n", index) + 1;
  const lineEnd = code.indexOf("\n", index);
  const text = code.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim();
  const excerpt = text.length > 80 ? `${text.slice(0, 77)}...` : text;

  return (
    `skipped shaking, because an expression nests ${depth} parentheses deep and darklua-wasm ` +
    `takes too long to parse more than ${MAX_GROUPING_DEPTH}. Split it up to shake this file: ${excerpt}`
  );
}
