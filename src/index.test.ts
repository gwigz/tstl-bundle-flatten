import { describe, expect, test } from "bun:test";
import { flattenBundle } from "./flatten";
import { formatLua } from "./format";
import { shakeBundle } from "./shake";

/**
 * Builds a realistic TSTL luaBundle string matching the actual
 * TypeScriptToLua output format (see: examples/sim-wide-relay in ts-slua).
 */
function tstlBundle(modules: [name: string, body: string][], entry: string) {
  const header = `--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]`;

  const runtime = `local ____modules = {}
local ____moduleCache = {}
local ____originalRequire = require
local function require(file, ...)
    if ____moduleCache[file] then
        return ____moduleCache[file].value
    end
    if ____modules[file] then
        local module = ____modules[file]
        local value = nil
        if (select("#", ...) > 0) then value = module(...) else value = module(file) end
        ____moduleCache[file] = { value = value }
        return value
    else
        if ____originalRequire then
            return ____originalRequire(file)
        else
            error("module '" .. file .. "' not found")
        end
    end
end`;

  const entries = modules.map(([name, body]) => `["${name}"] = function(...) \n${body}\n end,`).join("\n");

  const footer = `local ____entry = require("${entry}", ...)\nreturn ____entry`;

  return `${header}\n\n${runtime}\n____modules = {\n${entries}\n}\n${footer}\n`;
}

/** Runs the full plugin pipeline: flatten then format. */
function transform(code: string, skipModules: string[] = []) {
  return formatLua(flattenBundle(code, skipModules));
}

function transformShaken(code: string, skipModules: string[] = []) {
  return formatLua(shakeBundle(flattenBundle(code, skipModules)));
}

describe("flattenBundle", () => {
  test("passes through non-bundle code unchanged", () => {
    const code = `--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]
print("hello world")
`;
    expect(flattenBundle(code, [])).toBe(code);
  });

  test("flattens a single-module bundle with value exports", () => {
    const code = tstlBundle(
      [
        [
          "src/constants",
          `local ____exports = {}
____exports.CHANNEL = -1731704569
____exports.TIMEOUT = 30
return ____exports`,
        ],
      ],
      "src/constants",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local CHANNEL = -1731704569
local TIMEOUT = 30
"
`);
  });

  test("keeps fields of escaped Lua names and generated temporaries", () => {
    const code = tstlBundle(
      [
        [
          "src/main",
          `local ____local = read()
local x = ____local.x
local ____temp = point()
local height = ____temp.y
print(x, height)`,
        ],
      ],
      "src/main",
    );

    const flattened = flattenBundle(code, []);
    expect(flattened).toContain("local x = ____local.x");
    expect(flattened).toContain("local height = ____temp.y");
  });

  test("hoists a renaming re-export out of the scope its require was in", () => {
    const code = tstlBundle(
      [
        [
          "src/first",
          `local ____exports = {}
function ____exports.value()
    return "a"
end
return ____exports`,
        ],
        [
          "src/mid",
          `local ____exports = {}
do
    local ____first = require("src/first")
    ____exports.alias = ____first.value
end
return ____exports`,
        ],
        [
          "src/entry",
          `local ____exports = {}
local ____mid = require("src/mid")
local alias = ____mid.alias
print(alias())
return ____exports`,
        ],
      ],
      "src/entry",
    );

    const flattened = flattenBundle(code, []);

    expect(flattened).toContain("\nlocal alias = value\n");
    expect(flattened).not.toContain("do");
  });

  test("a re-export reads the required module even when both export the same name", () => {
    const code = tstlBundle(
      [
        [
          "first",
          `local ____exports = {}
____exports.value = 1
return ____exports`,
        ],
        [
          "second",
          `local ____exports = {}
____exports.value = 2
do
    local ____first = require("first")
    ____exports.original = ____first.value
end
return ____exports`,
        ],
        [
          "entry",
          `local ____second = require("second")
local value = ____second.value
local original = ____second.original
print(value, original)`,
        ],
      ],
      "entry",
    );

    const flat = flattenBundle(code, []);
    for (const out of [flat, transformShaken(code)]) {
      const first = out.match(/^local (\w+) = 1$/m)![1];
      const second = out.match(/^local (\w+) = 2$/m)![1];
      expect(first).not.toBe(second);
      expect(out).toContain(`local original = ${first}\n`);
      expect(out).toContain(`local value = ${second}\n`);
      expect(out).toContain("print(value, original)");
    }
  });

  test("ordinary imports and recursive calls keep their own module's function", () => {
    const code = tstlBundle(
      [
        [
          "a",
          `local ____exports = {}
function ____exports.step(n)
    if n == 0 then return 0 end
    return ____exports.step(n - 1)
end
return ____exports`,
        ],
        [
          "b",
          `local ____exports = {}
function ____exports.step(n)
    return n
end
return ____exports`,
        ],
        [
          "entry",
          `local ____b = require("b")
local step = ____b.step
local ____a = require("a")
local other = ____a.step
print(step(2), other(2))`,
        ],
      ],
      "entry",
    );
    const out = flattenBundle(code, []);
    const [first, second] = [...out.matchAll(/local function (\w+)\(n\)/g)].map((match) => match[1]);
    expect(first).not.toBe(second);
    expect(out).toContain(`return ${first}(n - 1)`);
    expect(out).toContain(`local step = ${second}\n`);
    expect(out).toContain(`local other = ${first}\n`);
  });

  test("an unchanged re-export shares its source binding through a barrel", () => {
    const code = tstlBundle(
      [
        [
          "a",
          `local ____exports = {}
local ____export1_value = 0
local function read()
    return ____exports.value
end
____exports.value = 1
print(read(), ____export1_value)
return ____exports`,
        ],
        [
          "barrel",
          `local ____exports = {}
do
    local ____a = require("a")
    ____exports.value = ____a.value
end
return ____exports`,
        ],
        [
          "b",
          `local ____exports = {}
____exports.value = 2
return ____exports`,
        ],
        [
          "entry",
          `local ____barrel = require("barrel")
local first = ____barrel.value
print(first)`,
        ],
      ],
      "entry",
    );
    const out = flattenBundle(code, []);
    const name = out.match(/^(\w+) = 1$/m)![1];
    expect(name).not.toBe("____export1_value");
    expect(out).toContain(`local ${name}\n`);
    expect(out).toContain(`return ${name}\n`);
    expect(out).toContain(`local first = ${name}\n`);
    expect(out).not.toContain(`local ${name} = ${name}`);
    expect(flattenBundle(code, ["b"])).toContain("local first = value");
  });

  test("refuses a namespace import, which has no object left to name", () => {
    const code = tstlBundle(
      [
        [
          "src/first",
          `local ____exports = {}
function ____exports.value()
    return "a"
end
return ____exports`,
        ],
        [
          "src/entry",
          `local ____exports = {}
local all = require("src/first")
print(all.value())
return ____exports`,
        ],
      ],
      "src/entry",
    );

    expect(() => flattenBundle(code, [])).toThrow('cannot flatten a namespace import of "src/first"');
  });

  test("flattens multi-module bundle preserving dependency order", () => {
    const code = tstlBundle(
      [
        [
          "src/math",
          `local ____exports = {}
function ____exports.add(a, b)
    return a + b
end
function ____exports.multiply(a, b)
    return a * b
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____math = require("src/math")
local add = ____math.add
local multiply = ____math.multiply
print(add(1, multiply(2, 3)))`,
        ],
      ],
      "src/main",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local function add(a, b)
    return a + b
end
local function multiply(a, b)
    return a * b
end

print(add(1, multiply(2, 3)))
"
`);
  });

  test("aliases renamed imports instead of removing them", () => {
    const code = tstlBundle(
      [
        [
          "src/utils",
          `local ____exports = {}
function ____exports.create()
    return {}
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____utils = require("src/utils")
local makeNew = ____utils.create
makeNew()`,
        ],
      ],
      "src/main",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local function create()
    return {}
end

local makeNew = create
makeNew()
"
`);
  });

  test("skips modules listed in skipModules", () => {
    const code = tstlBundle(
      [
        [
          "lualib_bundle",
          `local ____exports = {}
function ____exports.__TS__ArrayPush(arr, ...)
    local items = {...}
    for ____, item in ipairs(items) do
        arr[#arr + 1] = item
    end
    return #arr
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____lualib = require("lualib_bundle")
local __TS__ArrayPush = ____lualib.__TS__ArrayPush
local list = {}
__TS__ArrayPush(list, "hello")`,
        ],
      ],
      "src/main",
    );

    expect(flattenBundle(code, ["lualib_bundle"])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local list = {}
__TS__ArrayPush(list, "hello")
"
`);
  });

  test("handles ____exports internal references", () => {
    const code = tstlBundle(
      [
        [
          "src/config",
          `local ____exports = {}
____exports.DEFAULT_TIMEOUT = 30
____exports.MAX_RETRIES = 3
function ____exports.getConfig()
    return {timeout = ____exports.DEFAULT_TIMEOUT, retries = ____exports.MAX_RETRIES}
end
return ____exports`,
        ],
      ],
      "src/config",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local DEFAULT_TIMEOUT = 30
local MAX_RETRIES = 3
local function getConfig()
    return {timeout = DEFAULT_TIMEOUT, retries = MAX_RETRIES}
end
"
`);
  });

  test("declares an export ahead of a function that uses it early", () => {
    const code = tstlBundle(
      [
        [
          "src/show",
          `local ____exports = {}
local function finish()
    ____exports.stage(____exports.SPEED)
end
function ____exports.run()
    finish()
end
____exports.SPEED = 2
function ____exports.stage(speed)
    print(speed)
end
return ____exports`,
        ],
      ],
      "src/show",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
      "--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

      local stage, SPEED
      local function finish()
          stage(SPEED)
      end
      local function run()
          finish()
      end
      SPEED = 2
      function stage(speed)
          print(speed)
      end
      "
    `);
  });

  test("assigns an early export in place each time it's set", () => {
    const code = tstlBundle(
      [
        [
          "src/count",
          `local ____exports = {}
local function read()
    return ____exports.count
end
____exports.count = 0
function ____exports.add()
    ____exports.count = ____exports.count + 1
    return read()
end
return ____exports`,
        ],
      ],
      "src/count",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
      "--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

      local count
      local function read()
          return count
      end
      count = 0
      local function add()
          count = count + 1
          return read()
      end
      "
    `);
  });

  test("leaves a comparison with an export alone", () => {
    const code = tstlBundle(
      [
        [
          "src/limit",
          `local ____exports = {}
____exports.LIMIT = 3
function ____exports.full(count)
    return ____exports.LIMIT == count
end
return ____exports`,
        ],
      ],
      "src/limit",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
      "--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

      local LIMIT = 3
      local function full(count)
          return LIMIT == count
      end
      "
    `);
  });

  test("strips return with table constructor", () => {
    const code = tstlBundle(
      [
        [
          "src/types",
          `local ____exports = {}
____exports.VERSION = "1.0.0"
return {VERSION = ____exports.VERSION}`,
        ],
      ],
      "src/types",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local VERSION = "1.0.0"
"
`);
  });

  test("strips imports the return left as the body's last line", () => {
    // `return ____exports` goes before the imports do, so a re-export module
    // can end up with a require or destructure as its final line. The regexes
    // this replaced were anchored on a trailing newline and left those behind,
    // still referring to a `____mod` that had just been deleted.
    const code = tstlBundle(
      [
        [
          "src/utils",
          `local ____exports = {}
function ____exports.create()
    return {}
end
return ____exports`,
        ],
        [
          "src/index",
          `local ____exports = {}
local ____utils = require("src/utils")
local create = ____utils.create
local makeNew = ____utils.create
return ____exports`,
        ],
        ["src/main", `local ____index = require("src/index")\nmakeNew()`],
      ],
      "src/main",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
      "--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

      local function create()
          return {}
      end

      local makeNew = create

      makeNew()
      "
    `);
  });

  test("strips do/end scopes that only wrapped a require + destructure", () => {
    // TSTL wraps side-effect-only or hoisted imports in a `do ... end` scope.
    // After flatten strips the require line and the same-name destructure,
    // the block body is empty and the scope should collapse away.
    const code = tstlBundle(
      [
        [
          "src/shared",
          `local ____exports = {}
function ____exports.helper()
    return 1
end
return ____exports`,
        ],
        [
          "src/main",
          `do
    local ____shared = require("src/shared")
    local helper = ____shared.helper
end
print("hi")`,
        ],
      ],
      "src/main",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local function helper()
    return 1
end

print("hi")
"
`);
  });

  test("leaves non-empty do/end scopes untouched", () => {
    const code = tstlBundle(
      [
        [
          "src/main",
          `do
    local x = 1
    print(x)
end`,
        ],
      ],
      "src/main",
    );

    expect(flattenBundle(code, [])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

do
    local x = 1
    print(x)
end
"
`);
  });
});

describe("full pipeline (flatten + format)", () => {
  test("transforms a realistic multi-module bundle", () => {
    const code = tstlBundle(
      [
        [
          "src/shared",
          `local ____exports = {}
____exports.PRIVATE_CHANNEL = -1731704569
____exports.TIMEOUT = 30
function ____exports.sign(payload)
    local bucket = ll.GetUnixTime() // 2
    return string.sub(ll.MD5String(tostring(bucket) .. "|" .. payload, -1977872753), 1, 8) .. "|" .. payload
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____shared = require("src/shared")
local PRIVATE_CHANNEL = ____shared.PRIVATE_CHANNEL
local sign = ____shared.sign
local owner = ll.GetOwner()
local function onListen(channel, _name, id, text)
    if channel ~= PRIVATE_CHANNEL then
        return
    end
    if ll.GetOwnerKey(id) ~= owner then
        return
    end
    ll.OwnerSay(text)
end
LLEvents:on("listen", onListen)
ll.Listen(PRIVATE_CHANNEL, "", uuid.create(""), "")`,
        ],
      ],
      "src/main",
    );

    expect(transform(code)).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local PRIVATE_CHANNEL = -1731704569
local TIMEOUT = 30

local function sign(payload)
    local bucket = ll.GetUnixTime() // 2

    return string.sub(ll.MD5String(tostring(bucket) .. "|" .. payload, -1977872753), 1, 8) .. "|" .. payload
end

local owner = ll.GetOwner()

local function onListen(channel, _name, id, text)
    if channel ~= PRIVATE_CHANNEL then
        return
    end

    if ll.GetOwnerKey(id) ~= owner then
        return
    end

    ll.OwnerSay(text)
end

LLEvents:on("listen", onListen)
ll.Listen(PRIVATE_CHANNEL, "", uuid.create(""), "")
"
`);
  });

  test("transforms bundle with three modules in dependency chain", () => {
    const code = tstlBundle(
      [
        [
          "src/constants",
          `local ____exports = {}
____exports.MAX_AGENTS = 100
____exports.SCAN_INTERVAL = 5.0
return ____exports`,
        ],
        [
          "src/scanner",
          `local ____exports = {}
local ____constants = require("src/constants")
local MAX_AGENTS = ____constants.MAX_AGENTS
local SCAN_INTERVAL = ____constants.SCAN_INTERVAL
function ____exports.scan()
    local agents = ll.GetAgentList(AGENT_LIST_REGION, {})
    if #agents > MAX_AGENTS then
        return
    end
    for ____, agent in ipairs(agents) do
        ll.RegionSayTo(agent, 0, "ping")
    end
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____scanner = require("src/scanner")
local scan = ____scanner.scan
local ____constants = require("src/constants")
local SCAN_INTERVAL = ____constants.SCAN_INTERVAL
ll.SetTimerEvent(SCAN_INTERVAL)
LLEvents:on("timer", scan)`,
        ],
      ],
      "src/main",
    );

    expect(transform(code)).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local MAX_AGENTS = 100
local SCAN_INTERVAL = 5.0

local function scan()
    local agents = ll.GetAgentList(AGENT_LIST_REGION, {})

    if #agents > MAX_AGENTS then
        return
    end

    for ____, agent in ipairs(agents) do
        ll.RegionSayTo(agent, 0, "ping")
    end
end

ll.SetTimerEvent(SCAN_INTERVAL)
LLEvents:on("timer", scan)
"
`);
  });

  test("transforms bundle with skipModules excluding lualib", () => {
    const code = tstlBundle(
      [
        [
          "lualib_bundle",
          `local ____exports = {}
function ____exports.__TS__StringIncludes(self, searchString, position)
    if position == nil then position = 1 end
    return string.find(self, searchString, position, true) ~= nil
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____lualib = require("lualib_bundle")
local __TS__StringIncludes = ____lualib.__TS__StringIncludes
local message = "hello world"
if __TS__StringIncludes(message, "hello") then
    print("found")
end`,
        ],
      ],
      "src/main",
    );

    expect(transform(code, ["lualib_bundle"])).toMatchInlineSnapshot(`
"--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

local message = "hello world"

if __TS__StringIncludes(message, "hello") then
    print("found")
end

"
`);
  });
});

describe("shakeBundle", () => {
  test("removes unused local functions, keeping the live chain", () => {
    const code = `local function used()
    return 1
end
local function unused()
    return 2
end
local function alsoUnused()
    return unused()
end
print(used())
`;

    expect(shakeBundle(code)).toMatchInlineSnapshot(`
      "local function used()
          return 1
      end
      print(used())
      "
    `);
  });

  test("preserves side effects when removing an unused local", () => {
    const code = `local handle = ll.Listen(0, "", "", "")
print("listening")
`;

    expect(shakeBundle(code)).toMatchInlineSnapshot(`
      "ll.Listen(0, "", "", "")
      print("listening")
      "
    `);
  });

  test("keeps aliased functions used through the alias", () => {
    const code = `local function yieldFetch(url)
    return url
end
local fetch = yieldFetch
print(fetch("https://example.com"))
`;

    expect(shakeBundle(code)).toMatchInlineSnapshot(`
      "local function yieldFetch(url)
          return url
      end
      local fetch = yieldFetch
      print(fetch("https://example.com"))
      "
    `);
  });

  test("keeps the parentheses around an if-expression operand", () => {
    // An if-expression's `else` branch runs as far right as it can, so it binds looser than
    // every binary operator. These parentheses must survive darklua's parse and print.
    const code = `local ok = n > 0
print((if ok then "A" else "B") .. " tail")
print(s .. (if ok then "A" else "B") .. " tail")
print((if ok then 1 else 2) + n, n - (if ok then 1 else 2) * 3)
print((if ok then 1 else 2) ^ n, -(if ok then 1 else 2))
print((if ok then 1 else 2) < n, (if ok then 1 else 2) == n)
print((if ok then s else nil) or "B", (if ok then n else nil) and n > 1)
print(not (if ok then n else nil))
print((if ok then (if n > 1 then "big" else "one") else "none") .. "!")
print((if ok then 1 else if n > 1 then 2 else 3) + n)
print((if ok then f else g)("z"), (if ok then t else u).field)
`;

    expect(shakeBundle(code)).toBe(code);
  });
});

describe("full pipeline (flatten + shake + format)", () => {
  test("drops vendored exports the entry never uses", () => {
    // Mirrors the vendored-modules case: utilities exports three helpers
    // through a barrel, the entry imports only one. The unused function
    // bodies must not survive.
    const code = tstlBundle(
      [
        [
          "src/modules/utilities",
          `local ____exports = {}
function ____exports.cooldown(fn, seconds)
    local ready = true
    return function(...)
        if ready then
            ready = false
            fn(...)
        end
    end
end
function ____exports.debounce(fn, seconds)
    return function(...)
        fn(...)
    end
end
function ____exports.throttle(fn, seconds)
    return function(...)
        fn(...)
    end
end
return ____exports`,
        ],
        [
          "src/main",
          `local ____utilities = require("src/modules/utilities")
local cooldown = ____utilities.cooldown
local greet = cooldown(function(id)
    ll.Say(0, "hello " .. id)
end, 5)
LLEvents:on("touch_start", greet)`,
        ],
      ],
      "src/main",
    );

    const output = transformShaken(code);

    expect(output).toContain("cooldown");
    expect(output).not.toContain("debounce");
    expect(output).not.toContain("throttle");
    expect(output).toMatchInlineSnapshot(`
      "--[[ Generated with https://github.com/TypeScriptToLua/TypeScriptToLua ]]

      local function cooldown(fn, seconds)
          local ready = true

          return function(...)
              if ready then
                  ready = false
                  fn(...)
              end
          end
      end

      local greet = cooldown(function(id)
          ll.Say(0, "hello " .. id)
      end, 5)
      LLEvents:on("touch_start", greet)
      "
    `);
  });

  test("keeps the parentheses that end an if-expression in a template literal", () => {
    // TypeScriptToLua 1.37.1's Luau output for:
    //   print(`Result: ${ok ? "PASS" : "FAIL"}; n=${n}`);
    //   print(`x${ok ? `${n}!` : "none"}y`);
    //   print(`a${ok ? "x" : n > 1 ? "y" : "z"}b${n}`);
    // The group a template literal nests into is what ends each if-expression.
    const code = tstlBundle(
      [
        [
          "src/main",
          `local ____exports = {}
local n = ll.GetUnixTime() % 3
local ok = n > 0
print((("Result: " .. if ok then "PASS" else "FAIL") .. "; n=") .. tostring(n))
print(("x" .. if ok then tostring(n) .. "!" else "none") .. "y")
print((("a" .. if ok then "x" else if n > 1 then "y" else "z") .. "b") .. tostring(n))
return ____exports`,
        ],
      ],
      "src/main",
    );

    const prints = transformShaken(code)
      .split("\n")
      .filter((line) => line.startsWith("print"));

    expect(prints).toEqual([
      `print(("Result: " .. if ok then "PASS" else "FAIL") .. "; n=" .. tostring(n))`,
      `print(("x" .. if ok then tostring(n) .. "!" else "none") .. "y")`,
      `print(("a" .. if ok then "x" else if n > 1 then "y" else "z") .. "b" .. tostring(n))`,
    ]);
  });
});

test("flattens a keyword export, early read and renamed import without touching literals", () => {
  const code = tstlBundle(
    [
      [
        "a",
        `local ____exports = {}
local ____export_end = 1
local function call()
    return ____exports["end"]()
end
____exports["end"] = function()
    return ____export_end
end
return ____exports`,
      ],
      [
        "b",
        `local ____a = require("a")
local finish = ____a["end"]
print(finish(), '____exports["end"]')`,
      ],
    ],
    "b",
  );
  const out = flattenBundle(code, []);
  expect(out).toContain("local ____export_end_1\n");
  expect(out).toContain("return ____export_end_1()");
  expect(out).toContain("function ____export_end_1()");
  expect(out).toContain("local finish = ____export_end_1");
  expect(out).toContain(`print(finish(), '____exports["end"]')`);
});

test("keyword functions can call themselves", () => {
  const out = flattenBundle(
    tstlBundle(
      [
        [
          "a",
          `local ____exports = {}
____exports["repeat"] = function(n)
    return n > 0 and ____exports["repeat"](n - 1)
end
return ____exports`,
        ],
      ],
      "a",
    ),
    [],
  );
  expect(out).toContain("local function ____export_repeat(n)");
  expect(out).toContain("and ____export_repeat(n - 1)");
});
