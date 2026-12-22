import { codeMask } from "./lexer";
import { type Resolution, resolve } from "./scope";
import { type Token, endsExpression, isIdentifier, isPunct, isWord, tokenize } from "./tokens";

/** What a top-level statement does, as far as the passes that move or drop whole statements need to know. */
export type StatementKind =
  /** `local a, b`, with no values. */
  | "declaration"
  /** `function a(...)` or `local function a(...)`, where `a` is a top-level local. */
  | "function"
  /** `a = value` or `a, b = value`, where every target is a top-level local. */
  | "assignment"
  | "other";

export interface Statement {
  kind: StatementKind;
  /** Its lines, from the first of the comments above it to the one after its last. */
  firstLine: number;
  endLine: number;
  /** The line its first token is on. */
  codeLine: number;
  /** Its tokens, the end exclusive. */
  from: number;
  to: number;
  /** The top-level locals it declares or sets, for every kind but `other`. */
  targets: number[];
  /** The top-level locals it brings into scope. */
  declares: number[];
  /** The top-level locals it names anywhere else, inside functions too. */
  mentions: Set<number>;
}

export interface Chunk {
  tokens: Token[];
  resolution: Resolution;
  statements: Statement[];
  /** How many lines at the top belong to no statement: a header, or a `--!` directive. */
  headerLines: number;
}

const HEADER = /^--(?:!|\[\[)/;

/** Words that carry on the statement before them, though they follow a finished expression. */
const CARRIES_ON = new Set(["and", "or", "then", "else", "elseif", "in", "until", "end"]);

/**
 * Splits a chunk into its top-level statements, each owning whole lines. A
 * statement that starts partway along a line is counted as part of the one
 * before it. Returns undefined for a chunk the scope walk could not follow.
 */
export function splitStatements(text: string): Chunk | undefined {
  const tokens = tokenize(text);
  const resolution = resolve(tokens);
  const lines = text.split("\n");

  if (!resolution.balanced || tokens.length === 0) return undefined;

  const mask = codeMask(text);
  const starts = lines.map(() => 0);

  for (let line = 1; line < lines.length; line++) starts[line] = starts[line - 1] + lines[line - 1].length + 1;

  const lineOf = lineFinder(starts);
  const statements: Statement[] = [];
  const headerLines = headerLength(lines, lineOf(tokens[0].start));

  let inLoopHeader = false;

  for (let index = 0; index < tokens.length; index++) {
    if (resolution.depth[index] !== 0) continue;

    const token = tokens[index];
    const previous = tokens[index - 1];

    // An attribute, `@native`, belongs to the function after it, which this does not follow.
    if (isPunct(token, "@")) return undefined;

    const loopBody = inLoopHeader && isWord(token, "do");

    if (loopBody) inLoopHeader = false;

    const starting =
      previous === undefined ||
      isPunct(previous, ";") ||
      (endsExpression(previous) && token.kind === "name" && !CARRIES_ON.has(token.text) && !loopBody);

    if (!starting || isPunct(token, ";")) continue;
    if (isWord(token, "while") || isWord(token, "for")) inLoopHeader = true;

    const last = statements[statements.length - 1];
    const line = lineOf(token.start);

    if (last !== undefined) {
      const endLine = lineOf(previous.end - 1) + 1;

      // It shares a line, or a comment that opened on that line runs on past it.
      if (endLine > line || !mask[starts[endLine] - 1]) continue;

      last.to = index;
      last.endLine = endLine;
    }

    statements.push({
      kind: "other",
      firstLine: last?.endLine ?? headerLines,
      endLine: lines.length,
      codeLine: line,
      from: index,
      to: tokens.length,
      targets: [],
      declares: [],
      mentions: new Set(),
    });
  }

  const last = statements[statements.length - 1];

  last.endLine = lineOf(tokens[tokens.length - 1].end - 1) + 1;

  classify(tokens, resolution, statements);

  return { tokens, resolution, statements, headerLines };
}

/** Fills in what each statement is, and the top-level locals it sets and names. */
function classify(tokens: Token[], { bindings, refers, declares, depth }: Resolution, statements: Statement[]): void {
  const topLevel = new Map<string, number[]>();

  for (const statement of statements) {
    const { from } = statement;

    if (!isWord(tokens[from], "local")) continue;

    let at = isWord(tokens[from + 1], "function") ? from + 2 : from + 1;

    while (isIdentifier(tokens[at]) && declares[at]) {
      topLevel.set(tokens[at].text, [...(topLevel.get(tokens[at].text) ?? []), refers[at]]);
      statement.declares.push(refers[at]);

      if (!isPunct(tokens[at + 1], ",")) break;

      at += 2;
    }
  }

  const isTopLevel = new Set([...topLevel.values()].flat());

  for (const statement of statements) {
    const { from, to } = statement;
    let named = from;

    if (isWord(tokens[from], "function") || (isWord(tokens[from], "local") && isWord(tokens[from + 1], "function"))) {
      const name = isWord(tokens[from], "local") ? from + 2 : from + 1;

      // Anything more at the top level is another statement on the function's last line.
      const alone = !depth.subarray(name + 2, to).includes(0);

      if (alone && isPunct(tokens[name + 1], "(") && isTopLevel.has(refers[name])) {
        statement.kind = "function";
        statement.targets = [refers[name]];
        named = name + 1;
      }
    } else {
      const declared = isWord(tokens[from], "local");
      const targets: number[] = [];
      let at = declared ? from + 1 : from;

      while (isIdentifier(tokens[at]) && isTopLevel.has(refers[at])) {
        targets.push(refers[at]);
        at++;

        if (!isPunct(tokens[at], ",")) break;

        at++;
      }

      const ends = at === to || (isPunct(tokens[at], ";") && at + 1 === to);

      if (declared && ends && targets.every((id) => bindings[id].valueless)) {
        statement.kind = "declaration";
        statement.targets = targets;
        named = at;
      } else if (!declared && targets.length > 0 && isPunct(tokens[at], "=")) {
        statement.kind = "assignment";
        statement.targets = targets;
        named = at;
      }
    }

    for (let index = named; index < to; index++) {
      const token = tokens[index];

      if (token.backtick) {
        // The code in a backtick string is one token, so take every name in it for a mention.
        for (const [name] of token.text.matchAll(/[A-Za-z_]\w*/g)) {
          for (const id of topLevel.get(name) ?? []) statement.mentions.add(id);
        }
      } else if (isTopLevel.has(refers[index]) && !declares[index]) {
        statement.mentions.add(refers[index]);
      }
    }
  }
}

/** The lines above the first statement that stay put whatever happens to it. */
function headerLength(lines: string[], firstCodeLine: number): number {
  for (let line = firstCodeLine - 1; line >= 0; line--) {
    if (lines[line].trim() === "" || HEADER.test(lines[line])) return line + 1;
  }

  return 0;
}

function lineFinder(starts: number[]): (offset: number) => number {
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;

    while (low < high) {
      const middle = (low + high + 1) >> 1;

      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }

    return low;
  };
}
