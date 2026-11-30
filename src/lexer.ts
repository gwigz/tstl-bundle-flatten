/**
 * Marks which characters of a Lua chunk are code, as opposed to a string
 * literal or a comment.
 *
 * The passes that rewrite Lua as text (flattening concatenations, measuring
 * how deep parentheses nest) must never look inside a literal, where `(`,
 * `)` and `..` are only characters. Long strings, block comments and strings
 * continued with a backslash all run across lines, so the scan covers the
 * whole chunk at once and a caller slices out the part it needs.
 *
 * The result holds 1 for code and 0 for anything inside a literal, its
 * delimiters included.
 */
export function codeMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length).fill(1);

  scanCode(text, mask, 0, false);

  return mask;
}

/**
 * Scans code from `from` to the end of the chunk, clearing the mask over every
 * literal it meets. Inside a backtick string's `{...}` it stops instead at the
 * `}` that closes the interpolation, and returns the index after it.
 */
function scanCode(text: string, mask: Uint8Array, from: number, interpolation: boolean): number {
  let braces = 0;

  for (let index = from; index < text.length; index++) {
    const character = text[index];
    let end = -1;

    if (character === "-" && text[index + 1] === "-") {
      const level = longBracketLevel(text, index + 2);

      end = level === -1 ? lineEnd(text, index) : longBracketEnd(text, index + 2, level);
    } else if (character === '"' || character === "'") {
      end = quotedEnd(text, index);
    } else if (character === "`") {
      end = backtickEnd(text, mask, index);
    } else if (character === "[") {
      const level = longBracketLevel(text, index);

      if (level !== -1) end = longBracketEnd(text, index, level);
    } else if (interpolation && character === "{") {
      braces++;
    } else if (interpolation && character === "}") {
      if (braces === 0) return index + 1;

      braces--;
    }

    if (end !== -1) {
      mask.fill(0, index, end);
      index = end - 1;
    }
  }

  return text.length;
}

/** The level of a long bracket opening at `index` (`[[` is 0, `[==[` is 2), or -1 if there is none. */
function longBracketLevel(text: string, index: number): number {
  if (text[index] !== "[") return -1;

  let level = 0;

  while (text[index + 1 + level] === "=") level++;

  return text[index + 1 + level] === "[" ? level : -1;
}

/** The index after the long bracket that closes one opened at `index`, or the end of the chunk. */
function longBracketEnd(text: string, index: number, level: number): number {
  const close = `]${"=".repeat(level)}]`;
  const found = text.indexOf(close, index + level + 2);

  return found === -1 ? text.length : found + close.length;
}

function lineEnd(text: string, index: number): number {
  const found = text.indexOf("\n", index);

  return found === -1 ? text.length : found;
}

/**
 * The index after a quoted string that opens at `index`.
 *
 * A backslash escapes the character after it, a newline included, and `\z`
 * also skips the whitespace that follows, newlines included. An unescaped
 * newline ends the string, as it does for Lua's own lexer (which then reports
 * it as unfinished).
 */
function quotedEnd(text: string, index: number): number {
  const quote = text[index];

  for (let at = index + 1; at < text.length; at++) {
    const character = text[at];

    if (character === "\\") {
      at++;

      if (text[at] === "z") {
        while (at + 1 < text.length && /\s/.test(text[at + 1])) at++;
      }
    } else if (character === quote) {
      return at + 1;
    } else if (character === "\n") {
      return at;
    }
  }

  return text.length;
}

/** The index after a Luau backtick string that opens at `index`, skipping over its `{...}` code. */
function backtickEnd(text: string, mask: Uint8Array, index: number): number {
  for (let at = index + 1; at < text.length; at++) {
    const character = text[at];

    if (character === "\\") {
      at++;
    } else if (character === "{") {
      at = scanCode(text, mask, at + 1, true) - 1;
    } else if (character === "`") {
      return at + 1;
    } else if (character === "\n") {
      return at;
    }
  }

  return text.length;
}

const KEYWORDS_BEFORE_EXPRESSION = new Set([
  "and",
  "do",
  "else",
  "elseif",
  "if",
  "in",
  "not",
  "or",
  "return",
  "then",
  "until",
  "while",
]);

/**
 * Finds the deepest nesting of parenthesised expressions in a chunk.
 *
 * A call's argument list does not count, but parentheses inside one still do:
 * darklua-wasm's parser pays for every grouping parenthesis that encloses an
 * expression, whatever calls or tables sit between them. `index` is where the
 * deepest group opens.
 */
export function deepestGrouping(text: string, mask: Uint8Array): { depth: number; index: number } {
  const groups: boolean[] = [];
  let depth = 0;
  let deepest = { depth: 0, index: -1 };

  for (let index = 0; index < text.length; index++) {
    if (!mask[index]) continue;

    if (text[index] === "(") {
      const grouping = !followsCallee(text, index);

      groups.push(grouping);

      if (grouping && ++depth > deepest.depth) deepest = { depth, index };
    } else if (text[index] === ")" && groups.length > 0 && groups.pop()) {
      depth--;
    }
  }

  return deepest;
}

/** Whether the `(` at `index` opens a call's arguments, because a callee ends just before it. */
function followsCallee(text: string, index: number): boolean {
  let at = index - 1;

  while (at >= 0 && /\s/.test(text[at])) at--;

  if (at < 0) return false;

  if (!/\w/.test(text[at])) return /[)\]}"'`]/.test(text[at]);

  let start = at;

  while (start > 0 && /\w/.test(text[start - 1])) start--;

  return !KEYWORDS_BEFORE_EXPRESSION.has(text.slice(start, at + 1));
}
