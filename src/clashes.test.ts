import { expect, test } from "bun:test";
import { flattenBundle } from "./flatten";

/** The flattened code of some modules, with no header. */
function flat(modules: Record<string, string>): string {
  const bodies = Object.entries(modules).map(([name, body]) => `["${name}"] = function(...) \n${body}\n end,`);
  const code = `-- header\n\nlocal ____modules = {}\n____modules = {\n${bodies.join("\n")}\n}\nreturn require("main", ...)\n`;

  return flattenBundle(code, []).replace("-- header\n\n", "");
}

const SPANS = `local ____exports = {}
function ____exports.span(low, high)
    return {low, high}
end
return ____exports`;

const MAIN = `local ____exports = {}
local ____spans = require("spans")
local span = ____spans.span
print(span(1, 2).span, {span = span})
return ____exports`;

test("a module's own local doesn't stand in for another module's export", () => {
  const code = flat({
    spans: SPANS,
    settings: `local ____exports = {}
local MOST, span
function ____exports.read(text)
    return span(text) and {span = text.span}
end
MOST = 5
span = function(value)
    return value < MOST
end
return ____exports`,
    main: MAIN,
  });

  expect(code).toBe(`local function span(low, high)
    return {low, high}
end

local MOST, span_1
local function read(text)
    return span_1(text) and {span = text.span}
end
MOST = 5
span_1 = function(value)
    return value < MOST
end

print(span(1, 2).span, {span = span})
`);
});

test("two exports of one name each reach the modules that import them", () => {
  const code = flat({
    spans: SPANS,
    grid: `local ____exports = {}
____exports.span = 3
return ____exports`,
    pad: `local ____exports = {}
local ____grid = require("grid")
local span = ____grid.span
print(span)
return ____exports`,
    slide: `local ____exports = {}
local ____grid = require("grid")
local reach = ____grid.span
print(reach)
return ____exports`,
    main: MAIN,
  });

  expect(code).toContain("local span_1 = 3\n\nprint(span_1)\n\nlocal reach = span_1\nprint(reach)\n");
  expect(code).toEndWith("print(span(1, 2).span, {span = span})\n");
});

test("an import under another name is told apart too, and so is one passed on", () => {
  const between = `local function span()
end
span()`;

  expect(
    flat({
      spans: SPANS,
      between,
      main: `local ____spans = require("spans")
local range = ____spans.span
print(range)`,
    }),
  ).toContain("local function span_1()\nend\nspan_1()\n\nlocal range = span\n");
  expect(
    flat({
      spans: SPANS,
      index: `local ____exports = {}
do
    local ____spans = require("spans")
    ____exports.span = ____spans.span
end
return ____exports`,
      between,
      main: MAIN.replace('"spans"', '"index"'),
    }),
  ).toContain("local function span_1()");
});

test("names that nothing below mistakes are left alone", () => {
  const code = flat({
    spans: SPANS,
    main: MAIN,
    after: `local span = 4
print(span)`,
  });

  expect(code).not.toContain("span_1");
});

test("a parameter or an inner local of the name is left alone", () => {
  const code = flat({
    spans: SPANS,
    between: `local span = 1
local function read(span)
    return span
end
local function own()
    local span = span
    return span
end`,
    main: MAIN,
  });

  expect(code).toContain(`local span_1 = 1
local function read(span)
    return span
end
local function own()
    local span = span_1
    return span
end`);
});

test("a name it can't follow is refused rather than guessed at", () => {
  const between = "local span = 1\nprint(`{span}`)";

  expect(() => flat({ spans: SPANS, between, main: MAIN })).toThrow('"span" in "between"');
});
