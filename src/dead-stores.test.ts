import { describe, expect, test } from "bun:test";
import { removeDeadStores } from "./dead-stores";
import plugin from "./index";
import { shakeBundle } from "./shake";

/** Every name a chunk assigns at the start of a statement, to check none of them became a global. */
function assignedNames(code: string): string[] {
  return [...code.matchAll(/^\s*([A-Za-z_]\w*)\s*=[^=]/gm)].map((match) => match[1]);
}

describe("shaking locals nothing reads", () => {
  test("drops a forward-declared local and its later assignment, leaving no global", () => {
    // How TSTL declares the locals a hoisted function uses ahead of it, then assigns them.
    const code = `local cached, label
local function describe()
    print(label, cached)
end
cached = false
label = "name"
print(1)
`;

    expect(shakeBundle(code)).toBe("print(1)\n");
  });

  test("keeps the names of a forward declaration that are still read", () => {
    const code = `local unused, counter
local function bump()
    unused = true
end
counter = 0
print(counter)
`;

    const result = shakeBundle(code);

    expect(result).toBe(`local counter
counter = 0
print(counter)
`);
  });

  test("drops an unused local whose value is a literal", () => {
    expect(shakeBundle(`local unused = false\nlocal name = "label"\nprint(1)\n`)).toBe("print(1)\n");
  });

  test("drops an unused local whose value is a table or a vector", () => {
    const code = `local empty
local pair
local size = vector.create(0.5, 2, 8)
empty = {}
pair = {1, {key = "value"}, vector.create(1, 0, 0)}
print(1)
`;

    expect(shakeBundle(code)).toBe("print(1)\n");
  });

  test("keeps a call that might have effects as a call, never as a global", () => {
    const code = `local first, second
first = compute()
second = vector.create(compute(), 0, 0)
local third = compute()
print(1)
`;

    const result = shakeBundle(code);

    expect(result).toBe(`compute()
vector.create(compute(), 0, 0)
compute()
print(1)
`);
    expect(assignedNames(result)).toEqual([]);
  });

  test("drops calls to the functions the plugin is told are pure", () => {
    const code = `local turn
turn = rotation.fromAxes(vector.create(1, 0, 0), vector.create(0, 1, 0))
local other = rotation.other(1)
print(1)
`;

    expect(shakeBundle(code, { pureFunctions: ["rotation.fromAxes"] })).toBe(`rotation.other(1)
print(1)
`);
  });

  test("never treats a built-in as pure once a local of that name hides it", () => {
    const code = `local vector = make()
local unused = vector.create(1, 2, 3)
print(1)
`;

    expect(shakeBundle(code)).toBe(`local vector = make()
vector.create(1, 2, 3)
print(1)
`);
  });

  test("leaves a used local untouched", () => {
    const code = `local total, step
local function advance()
    total = total + step
end
total = 0
step = vector.create(1, 0, 0)
advance()
print(total)
`;

    expect(shakeBundle(code)).toBe(code);
  });

  test("tells a local from another of the same name", () => {
    const code = `local value
value = 1
local function show()
    local value = 2
    print(value)
end
local function shadow(value)
    print(value)
end
show()
shadow(3)
`;

    expect(shakeBundle(code)).toBe(`local function show()
    local value = 2
    print(value)
end
local function shadow(value)
    print(value)
end
show()
shadow(3)
`);
  });

  test("keeps a local read where a local of its name is still being declared", () => {
    const code = `local value
value = 1
local function copy()
    local value = value
    print(value)
end
copy()
`;

    expect(shakeBundle(code)).toBe(code);
  });

  test("keeps a local read in an if-expression or a string interpolation", () => {
    const expression = `local flag\nflag = 1\nlocal pick = if ready then flag else 2\nprint(pick)\n`;
    const interpolation = `local flag\nflag = 1\nprint(\`{flag}\`)\n`;

    expect(shakeBundle(expression)).toBe(expression);
    expect(shakeBundle(interpolation)).toBe(interpolation);
  });

  test("drops a write inside a function a call is given, but not a table's field", () => {
    const code = `local flag
flag = 1
run(function()
    flag = 2
end)
local options = {flag = 3}
print(options)
`;

    expect(shakeBundle(code)).toBe(`run(function()
end)
local options = {flag = 3}
print(options)
`);
  });

  test("follows an if-expression after a compound assignment", () => {
    const code = `local ready
local function count(ready)
    local total = 0
    total += if ready then 1 else 2
    return total
end
local function start()
    ready = true
end
start()
print(count(false), ready)
`;

    expect(shakeBundle(code)).toBe(code);
  });

  test("leaves a chunk whose blocks it cannot follow untouched", () => {
    // An \`end\` too many: the walk loses track of the blocks, so the pass does nothing.
    expect(removeDeadStores("local unused\nunused = 1\nend\n", new Set())).toBeUndefined();
    expect(removeDeadStores("local unused\nunused = 1\n", new Set())).toBe("\nlocal unused = 1\n");
  });

  test("drops a forward-declared function nothing calls", () => {
    const code = `local helper
function helper()
    return 1
end
print(2)
`;

    expect(shakeBundle(code)).toBe("print(2)\n");
  });

  test("keeps the indentation of a statement darklua rewrites", () => {
    const code = `do
    local unused, ready
    ready = false
    local later
    print(ready)
end
`;

    expect(shakeBundle(code)).toBe(`do
    local ready
    ready = false
    print(ready)
end
`);
  });

  test("the plugin takes extra pure functions from its options", () => {
    const code = `local unused = rotation.fromAxes(1, 2)\nprint(1)\n`;
    const file = { outputPath: "out/bundle.lua", code };
    const options = {
      luaPlugins: [
        { name: "@gwigz/tstl-bundle-flatten", shake: true, format: false, pureFunctions: ["rotation.fromAxes"] },
      ],
    };

    plugin.afterEmit(undefined, options, { writeFile: () => {} }, [file]);

    expect(file.code).toBe("print(1)\n");
  });
});
