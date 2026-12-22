import { codeMask } from "./lexer";

/**
 * A Lua token, enough of one for the shake's passes to tell names, literals
 * and punctuation apart. Comments are dropped.
 */
export interface Token {
  kind: "name" | "number" | "string" | "punct";
  text: string;
  start: number;
  end: number;
  /** For a string, whether it is a Luau backtick string, whose `{...}` holds code. */
  backtick?: boolean;
}

export const KEYWORDS = new Set([
  "and",
  "break",
  "continue",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
]);

const PUNCTUATION = [
  "...",
  "..=",
  "//=",
  "..",
  "==",
  "~=",
  "<=",
  ">=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "^=",
  "//",
  "::",
  "->",
];

const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const NUMBER = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)/y;

/** Whether a name token is a reserved word rather than an identifier. */
export function isKeyword(token: Token | undefined): boolean {
  return token?.kind === "name" && KEYWORDS.has(token.text);
}

/** Whether a token is the identifier `text`, or any identifier when `text` is omitted. */
export function isIdentifier(token: Token | undefined, text?: string): boolean {
  return token?.kind === "name" && !KEYWORDS.has(token.text) && (text === undefined || token.text === text);
}

export function isPunct(token: Token | undefined, text: string): boolean {
  return token?.kind === "punct" && token.text === text;
}

export function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === "name" && token.text === text;
}

/** Whether an expression can end with this token. */
export function endsExpression(token: Token | undefined): boolean {
  if (token === undefined) return false;
  if (token.kind === "number" || token.kind === "string") return true;
  if (token.kind === "name") return !isKeyword(token) || ["end", "true", "false", "nil"].includes(token.text);

  return [")", "]", "}", "..."].includes(token.text);
}

/**
 * Splits a chunk into tokens. Literals and comments are found by `codeMask`,
 * so a string reads as one token whatever it holds.
 */
export function tokenize(text: string): Token[] {
  const mask = codeMask(text);
  const tokens: Token[] = [];
  let index = 0;

  while (index < text.length) {
    if (!mask[index]) {
      const start = index;

      while (index < text.length && !mask[index]) index++;

      if (!text.startsWith("--", start)) {
        tokens.push({
          kind: "string",
          text: text.slice(start, index),
          start,
          end: index,
          backtick: text[start] === "`",
        });
      }

      continue;
    }

    if (/\s/.test(text[index])) {
      index++;

      continue;
    }

    NUMBER.lastIndex = index;
    NAME.lastIndex = index;

    const number = /[\d.]/.test(text[index]) ? NUMBER.exec(text) : null;
    const name = number ? null : NAME.exec(text);
    const match = number?.[0] ?? name?.[0] ?? PUNCTUATION.find((punct) => text.startsWith(punct, index)) ?? text[index];
    const kind = number ? "number" : name ? "name" : "punct";

    tokens.push({ kind, text: match, start: index, end: index + match.length });
    index += match.length;
  }

  return tokens;
}
