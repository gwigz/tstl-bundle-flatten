import { describe, expect, test } from "bun:test";
import plugin from "./index";
import { render, splitLines } from "./lines";
import { orderLines } from "./order";
import { decodeMappings, encodeMappings } from "./sourcemap";

const order = (code: string) => render(orderLines(splitLines(code)));

describe("ordering functions", () => {
  test("puts a hoisted function below the locals it reads, and declares both in place", () => {
    const code = `local limit, over
function over(n)
    return n > limit
end
limit = 5
print(over(6))
`;

    expect(order(code)).toBe(`local limit = 5
local function over(n)
    return n > limit
end
print(over(6))
`);
  });

  test("moves a function no further than the last local it reads", () => {
    const code = `local limit, over
function over(n)
    return n > limit
end
limit = 5
print(1)
print(over(6))
`;

    expect(order(code)).toBe(`local limit = 5
local function over(n)
    return n > limit
end
print(1)
print(over(6))
`);
  });

  test("puts a function after the ones it calls", () => {
    const code = `local double
local function quadruple(n)
    return double(double(n))
end
function double(n)
    return n * 2
end
print(quadruple(2))
`;

    expect(order(code)).toBe(`local function double(n)
    return n * 2
end
local function quadruple(n)
    return double(double(n))
end
print(quadruple(2))
`);
  });

  test("keeps one of two functions that call each other declared ahead", () => {
    const code = `local isEven, isOdd, zero
function isEven(n)
    return n == zero or isOdd(n - 1)
end
function isOdd(n)
    return n ~= zero and isEven(n - 1)
end
zero = 0
print(isEven(4))
`;

    expect(order(code)).toBe(`local isOdd
local zero = 0
local function isEven(n)
    return n == zero or isOdd(n - 1)
end
function isOdd(n)
    return n ~= zero and isEven(n - 1)
end
print(isEven(4))
`);
  });

  test("leaves a function above the statement that calls it, though a local it reads is set later", () => {
    const code = `local late, show
function show()
    print(late)
end
show()
late = 1
show()
`;

    expect(order(code)).toBe(`local late
local function show()
    print(late)
end
show()
late = 1
show()
`);
  });

  test("counts a statement that only reaches a function through others", () => {
    const code = `local late, inner, outer
function inner()
    return late
end
function outer()
    return inner()
end
register(outer)
late = 1
run()
`;

    expect(order(code)).toBe(`local late
local function inner()
    return late
end
local function outer()
    return inner()
end
register(outer)
late = 1
run()
`);
  });

  test("leaves alone a value that reads its own local", () => {
    const code = `local retry
retry = function(n)
    return n == 0 or retry(n - 1)
end
print(retry(2))
`;

    expect(order(code)).toBe(code);
  });

  test("declares every target of a shared assignment, or none of them", () => {
    expect(order(`local a, b\na, b = pair()\nprint(a, b)\n`)).toBe(`local a, b = pair()\nprint(a, b)\n`);
    expect(order(`local a, b\nprint(a)\na, b = pair()\n`)).toBe(`local a, b\nprint(a)\na, b = pair()\n`);
    expect(order(`local a, b\na, b = pair(b)\nprint(a)\n`)).toBe(`local a, b\na, b = pair(b)\nprint(a)\n`);
  });

  test("never lets a name mean another local of the same name", () => {
    const code = `local size, area
function area()
    return size * size
end
size = 2
local size = 3
print(area(), size)
`;

    expect(order(code)).toBe(`local size = 2
local function area()
    return size * size
end
local size = 3
print(area(), size)
`);

    const hidden = `local size, area
function area()
    return size * scale
end
size = 2
print(size)
local size = 3
local scale = 4
print(area(), size)
`;

    // Below the second \`size\` it would read that one, and below \`scale\` a local, not the global.
    expect(order(hidden)).toBe(`local size = 2
local function area()
    return size * scale
end
print(size)
local size = 3
local scale = 4
print(area(), size)
`);
  });

  test("follows a local a function value declares inside itself", () => {
    const code = `local send, tell
function tell(text)
    send(text)
end
send = function(text)
    local line = "> " .. text
    print(line)
end
tell("hi")
`;

    expect(order(code)).toBe(`local send = function(text)
    local line = "> " .. text
    print(line)
end
local function tell(text)
    send(text)
end
tell("hi")
`);
  });

  test("takes a name in a backtick string for a use", () => {
    const code = "local limit, show\nfunction show()\n    print(limit)\nend\nprint(`{show()}`)\nlimit = 1\nshow()\n";

    expect(order(code)).toBe(code);
  });

  test("carries a function's comments with it, and leaves the header where it was", () => {
    const code = `--[[ Generated ]]
-- by a tool

local limit, over
--- Whether n is over the limit.
function over(n)
    return n > limit
end

-- The most there can be.
limit = 5
print(over(6))
`;

    expect(order(code)).toBe(`--[[ Generated ]]
-- by a tool


-- The most there can be.
local limit = 5
--- Whether n is over the limit.
local function over(n)
    return n > limit
end
print(over(6))
`);
  });

  test("leaves statements that share a line, and code it can't follow, as they were", () => {
    const shared = `local limit, over\nfunction over(n) return n > limit end limit = 5\nprint(over(limit))\n`;
    const attribute = `local limit, over\n@native\nfunction over(n)\n    return n > limit\nend\nlimit = 5\nprint(over(6))\n`;

    expect(order(shared)).toBe(shared);
    expect(order(attribute)).toBe(attribute);
    expect(order("")).toBe("");
    expect(order("local a = (\n")).toBe("local a = (\n");
  });

  test("changes nothing the second time", () => {
    const code = `local limit, over, under
function over(n)
    return n > limit and not under(n)
end
function under(n)
    return n < limit
end
limit = 5
while limit > 0 do
    limit = limit - 1
end
for i = 1, 3 do
    print(over(i))
end
`;
    const once = order(code);

    expect(once).not.toBe(code);
    expect(order(once)).toBe(once);
  });
});

describe("the orderFunctions option", () => {
  const code = `local limit, over
function over(n)
    return n > limit
end
limit = 5
print(over(6))
`;

  function emit(options: object) {
    const file = {
      outputPath: "out.lua",
      code,
      sourceMap: JSON.stringify({
        version: 3,
        sources: ["index.ts"],
        mappings: encodeMappings(
          code
            .split("\n")
            .map((_, line) => [{ generatedColumn: 0, source: 0, sourceLine: line * 10, sourceColumn: 0 }]),
        ),
      }),
    };

    plugin.afterEmit(
      undefined,
      { sourceMap: true, luaPlugins: [{ name: "@gwigz/tstl-bundle-flatten", format: false, ...options }] },
      { writeFile() {} },
      [file],
    );

    return file;
  }

  test("is off unless asked for", () => {
    expect(emit({}).code).toBe(code);
    expect(emit({ orderFunctions: true }).code).toStartWith("local limit = 5\n");
  });

  test("keeps the source map on the lines that moved", () => {
    const { mappings } = JSON.parse(emit({ orderFunctions: true }).sourceMap);
    const lines = decodeMappings(mappings).map(([segment]) => segment?.sourceLine);

    expect(lines.slice(0, 5)).toEqual([40, 10, 20, 30, 50]);
  });
});
