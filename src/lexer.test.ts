import { describe, expect, test } from "bun:test";
import { codeMask, deepestGrouping } from "./lexer";

const depth = (code: string) => deepestGrouping(code, codeMask(code)).depth;

/** The chunk with every character outside code replaced by `_`. */
const code = (text: string) => [...codeMask(text)].map((bit, index) => (bit ? text[index] : "_")).join("");

describe("codeMask", () => {
  test("clears strings and comments, delimiters included", () => {
    expect(code(`a("x(", 'y') -- (z)`)).toBe("a(____, ___) ______");
    expect(code("a = [[(]] .. [==[)]==] .. b")).toBe("a = _____ .. _________ .. b");
    expect(code("--[[ (\n) ]] a")).toBe("___________ a");
    expect(code("a = `x{b .. `y`}z` .. c")).toBe("a = ______________ .. c");
  });
});

describe("deepestGrouping", () => {
  test("counts grouping parentheses, not argument lists", () => {
    expect(depth("f(g(h(x)))")).toBe(0);
    expect(depth("print(((a .. b) .. c))")).toBe(2);
    expect(depth("t[k](a)")).toBe(0);
  });

  test("counts groups on either side of a call", () => {
    expect(depth("local y = ((f(((x)))) + 1)")).toBe(4);
  });

  test("counts a group after a keyword", () => {
    expect(depth("return (a)")).toBe(1);
    expect(depth("if (a) then return x and (y or (z)) end")).toBe(2);
    expect(depth("local y = not (a)")).toBe(1);
  });

  test("ignores parentheses in strings and comments", () => {
    expect(depth(`local s = "((((" .. x -- ((((`)).toBe(0);
    expect(depth("local s = [[\n((((\n]]")).toBe(0);
  });

  test("reports where the deepest group opens", () => {
    const chunk = "local a = (b)\nlocal c = ((d))";

    expect(deepestGrouping(chunk, codeMask(chunk))).toEqual({ depth: 2, index: chunk.indexOf("((") + 1 });
  });
});
