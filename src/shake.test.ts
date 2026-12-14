import { describe, expect, test } from "bun:test";
import plugin from "./index";
import { MAX_GROUPING_DEPTH, shakeBundle } from "./shake";

/** `n` parenthesised groups around a call's argument, each wrapped as `wrap` says. */
function nested(n: number, wrap: (inner: string) => string, inner = '"a"') {
  let code = inner;

  for (let level = 0; level < n; level++) code = wrap(code);

  return code;
}

function timed<T>(run: () => T): { result: T; ms: number } {
  const start = performance.now();
  const result = run();

  return { result, ms: performance.now() - start };
}

describe("shaking deeply nested expressions", () => {
  test("a template literal with seven values shakes in well under a second", () => {
    // How TSTL lowers `DUMP {"phase":${tostring(a)},...}` with seven values: fourteen
    // groups inside a call. Before flattening, this line took 43 s to build with shaking on.
    const code = `local unused = 1
ll:OwnerSay(((((((((((((("DUMP {\\"phase\\":" .. tostring(_G, game.phase)) .. ",\\"score\\":") .. tostring(_G, game.score)) .. ",\\"left\\":") .. tostring(_G, game.left)) .. ",\\"loop\\":\\"") .. tostring(game.loop)) .. "\\",\\"name\\":\\"") .. tostring(game.name)) .. "\\",\\"mode\\":\\"") .. tostring(game.mode)) .. "\\",\\"bonuses\\":") .. tostring(_G, game.bonuses)) .. "}")
`;

    const { result, ms } = timed(() => shakeBundle(code));

    expect(ms).toBeLessThan(1000);
    expect(result).toBe(
      `ll:OwnerSay("DUMP {\\"phase\\":" .. tostring(_G, game.phase) .. ",\\"score\\":" .. tostring(_G, game.score) .. ",\\"left\\":" .. tostring(_G, game.left) .. ",\\"loop\\":\\"" .. tostring(game.loop) .. "\\",\\"name\\":\\"" .. tostring(game.name) .. "\\",\\"mode\\":\\"" .. tostring(game.mode) .. "\\",\\"bonuses\\":" .. tostring(_G, game.bonuses) .. "}")\n`,
    );
  });

  test("forty values shake as fast as one", () => {
    const code = `local unused = 1\nprint(${nested(40, (inner) => `(${inner} .. tostring(x))`)})\n`;
    const warnings: string[] = [];
    const { result, ms } = timed(() => shakeBundle(code, { warn: (message) => warnings.push(message) }));

    expect(ms).toBeLessThan(1000);
    expect(warnings).toEqual([]);
    expect(result).toBe(`print(("a"${" .. tostring(x)".repeat(40)}))\n`);
  });

  test("leaves a file unshaken, with a warning, when groups that must stay nest too deep", () => {
    // Groups that end an if-expression cannot be flattened, so these stay 12 deep.
    const code = `local unused = 1\nprint(${nested(12, (inner) => `(${inner} .. if ok then "y" else "n")`, "s")})\n`;
    const warnings: string[] = [];
    const { result, ms } = timed(() => shakeBundle(code, { warn: (message) => warnings.push(message) }));

    expect(ms).toBeLessThan(1000);
    expect(result).toBe(code);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("nests 12 parentheses deep");
  });

  test("still shakes at the depth limit", () => {
    const deepest = nested(MAX_GROUPING_DEPTH, (inner) => `(${inner})`, "s");
    const code = `local unused = 1\nprint(${deepest})\n`;
    const warnings: string[] = [];

    expect(shakeBundle(code, { warn: (message) => warnings.push(message) })).toBe(`print(${deepest})\n`);
    expect(warnings).toEqual([]);
  });

  test("the plugin reports the skipped file as a TypeScript warning", () => {
    const code = `local unused = 1\nprint(${nested(12, (inner) => `(${inner} + x)`, "x")})\n`;
    const file = { outputPath: "out/bundle.lua", code };
    const options = { luaPlugins: [{ name: "@gwigz/tstl-bundle-flatten", shake: true, format: false }] };

    const diagnostics = plugin.afterEmit(undefined, options, { writeFile: () => {} }, [file]);

    expect(file.code).toBe(code);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].category).toBe(0);
    expect(diagnostics[0].messageText).toStartWith("@gwigz/tstl-bundle-flatten: out/bundle.lua: skipped shaking");
  });
});
