import { describe, expect, test } from "bun:test";
import { shakeBundle } from "./shake";

describe("shaking functions only other dead functions name", () => {
  test("drops two that call each other, and what only they used", () => {
    const code = `local ping, pong, count
function ping(n)
    count = n
    return pong(n)
end
function pong(n)
    return ping(n)
end
count = 0
print(1)
`;

    expect(shakeBundle(code)).toBe("print(1)\n");
  });

  test("drops one that only calls itself", () => {
    expect(shakeBundle(`local function down(n)\n    return n == 0 or down(n - 1)\nend\nprint(1)\n`)).toBe("print(1)\n");
  });

  test("keeps them when a statement reaches either", () => {
    const code = `local ping, pong
function ping(n)
    return pong(n)
end
function pong(n)
    return n == 0 or ping(n - 1)
end
print(pong(2))
`;

    expect(shakeBundle(code)).toBe(code);
  });

  test("keeps one a table, a value or a backtick string holds", () => {
    const table = `local function handler()\n    return handler\nend\nregister({handler})\n`;
    const text = "local function name()\n    return name\nend\nprint(`{name()}`)\n";

    expect(shakeBundle(table)).toBe(table);
    expect(shakeBundle(text)).toBe(text);
  });

  test("keeps what follows a dead function on its line", () => {
    expect(shakeBundle(`local function down(n) return down(n) end print(1)\n`)).toContain("print(1)");
  });

  test("keeps a live function that shares a dead one's name", () => {
    const code = `local function step(n)
    return n == 0 or step(n - 1)
end
local function step(n)
    return n + 1
end
print(step(1))
`;

    expect(shakeBundle(code)).toBe(`local function step(n)
    return n + 1
end
print(step(1))
`);
  });
});
