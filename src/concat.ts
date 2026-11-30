import { codeMask } from "./lexer";
import { type Line, render } from "./lines";

/**
 * Removes the redundant parentheses TSTL puts around concatenations.
 *
 * A template literal is lowered to one parenthesised concatenation per
 * substitution, so `\`${a},${b},${c}\`` comes out as `((a .. ",") .. b) ..`
 * and so on, nesting one level deeper for every value in the string.
 *
 * darklua's parser is exponential in that nesting, at roughly four times per
 * level: twelve deep takes three seconds and fourteen never finishes. A row
 * built from nineteen values, which is an ordinary thing for a script to log,
 * extrapolates to hours. Dropping the parentheses is the difference between
 * five milliseconds and never, and the result is identical because `..` is
 * associative and both forms evaluate their operands left to right.
 *
 * Both forms are identical for strings and numbers. They differ only if an
 * operand is a table carrying a `__concat` metamethod, because the flattened
 * form is right associative and would call the metamethods in the other
 * order. TSTL emits `..` only where it has established the operands are
 * strings, so that case does not arise in a bundle.
 */
export function flattenConcatChains(lines: Line[]): Line[] {
  if (!lines.some((line) => line.text.includes(".."))) return lines;

  // Long strings and block comments run across lines, so the mask is built over
  // the whole chunk and each line reads its own slice of it.
  const mask = codeMask(render(lines));
  let offset = 0;

  return lines.map((line) => {
    const from = offset;

    offset += line.text.length + 1;

    if (!line.text.includes("..")) return line;

    const text = rewrite(line.text, mask.subarray(from, from + line.text.length));

    return text === line.text ? line : { ...line, text };
  });
}

const IDENTIFIER_END = /[\w\]")]/;

/**
 * What may sit on either side of a group for its parentheses to go: nothing
 * that binds tighter than `..`. Without this, `#(a .. b) .. c` would take the
 * length of `a` alone, and `x .. (a .. b):upper()` would only upper-case `b`.
 */
const LOOSE_BEFORE = /(?:^|\.\.|[=(,{[;<>])$/;
const LOOSE_AFTER = /^(?:$|\.\.|[)},\];=<>~]|(?:and|or|then|do|end|else|elseif)(?:[^\w]|$))/;

/**
 * Operators that bind looser than `..`, so a group holding one is not redundant.
 *
 * That includes a Luau if-expression. Its `else` branch runs as far right as it
 * can, so it binds looser than every binary operator. TSTL lowers
 * `\`a${ok ? x : y}b\`` to `("a" .. if ok then x else y) .. "b"`, where the
 * closing parenthesis is all that ends the `else` branch. Without it, `.. "b"`
 * joins that branch and is only printed when `ok` is false.
 */
const LOOSER = /(?:^|[^\w])(?:or|and|not|if)(?:[^\w]|$)|[<>~=]=|[<>]/;

function rewrite(text: string, mask: Uint8Array): string {
  const opens: number[] = [];
  const drop = new Set<number>();

  for (let index = 0; index < text.length; index++) {
    if (!mask[index]) continue;

    if (text[index] === "(") {
      opens.push(index);

      continue;
    }

    if (text[index] !== ")") continue;

    const open = opens.pop();

    if (open === undefined) continue;

    const before = text.slice(0, open).trimEnd();
    const after = text.slice(index + 1).trimStart();

    // A call's argument list looks the same from here. Dropping those parentheses
    // would turn `print(a .. b)` into `print a .. b`.
    if (IDENTIFIER_END.test(before.slice(-1))) continue;

    if (!before.endsWith("..") && !after.startsWith("..")) continue;

    if (!LOOSE_BEFORE.test(before) || !LOOSE_AFTER.test(after)) continue;

    const inner = insideConcatOnly(text, mask, open + 1, index);

    if (inner) {
      drop.add(open);
      drop.add(index);
    }
  }

  return drop.size === 0 ? text : [...text].filter((_character, index) => !drop.has(index)).join("");
}

/** Whether a group's own operators are all `..`, so its parentheses say nothing. */
function insideConcatOnly(text: string, mask: Uint8Array, from: number, to: number): boolean {
  let depth = 0;
  let concatenates = false;
  let own = "";

  for (let index = from; index < to; index++) {
    if (!mask[index]) {
      own += " ";

      continue;
    }

    const character = text[index];

    if (character === "(" || character === "[" || character === "{") depth++;
    else if (character === ")" || character === "]" || character === "}") depth--;

    if (depth > 0) {
      own += " ";

      continue;
    }

    own += character;

    if (character === "." && text[index + 1] === "." && text[index - 1] !== ".") concatenates = true;
  }

  return concatenates && !LOOSER.test(own);
}
