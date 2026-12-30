import { type FlatModule, type Import, separateNames } from "./clashes";
import { codeMask } from "./lexer";
import { KEYWORDS } from "./tokens";
import { type Line, inserted, isBlank, render, splitLines } from "./lines";

/**
 * Flattens a TSTL bundle by eliminating the module system entirely.
 *
 * TSTL's luaBundle wraps each module in a closure with a require() runtime.
 * This rewrites the bundle to emit all module code in dependency order as
 * top-level locals, removing the ____modules table, ____moduleCache,
 * require() function, module closures, and import/export boilerplate.
 *
 * Everything happens over `Line[]` rather than raw text so each surviving line
 * remembers where it came from, which is what lets the source map survive.
 */

// `d` gives us the body's exact offset, which is how we find its first line.
const MODULE = /\["([^"]+)"\] = function\([^)]*\)\s*\n([\s\S]*?)\n end,/dg;

const EXPORTS_TABLE = "local ____exports = {}";
const REQUIRE_LINE = /^[ \t]*(?:local (____\w+) = )?require\("([^"]+)"\)$/;
const IMPORT_LINE = /^([ \t]*)local (\w+) = (____\w+)\.(\w+)$/;
const NAMESPACE_REQUIRE = /^[ \t]*local \w+ = require\("([^"]+)"\)$/;
const INDENT = /^ {4}/;
const EXPORT_DEFINITION = /function ____exports\.(\w+)\s*\(|____exports\.(\w+)\s*=(?!=)/g;
const EXPORT_MENTION = /____exports\.(\w+)/g;
const RETURN_EXPORTS = /(?:^|\n)return (?:____exports|\{[^}]*\})$/;

// TSTL uses brackets for Lua keywords. Give those fields a legal local name before
// the ordinary passes collect forward references and resolve imports.
function keywordFields(lines: Line[], names: Map<string, string>, bundle: string): Line[] {
  if (!lines.some((line) => line.text.includes('["'))) return lines;
  const requires = new Set(
    lines.flatMap(({ text }) => {
      const binding = /^\s*local (____\w+) = require\(/.exec(text);
      return binding ? [binding[1]] : [];
    }),
  );
  const mask = codeMask(render(lines));
  let start = 0;
  return lines.map((line) => {
    const offset = start;
    start += line.text.length + 1;
    const text = line.text.replace(
      /\b____exports\["(\w+)"\]|^([ \t]*local \w+ = )(____\w+)\["(\w+)"\]$/g,
      (match, field, prefix, from, imported, index) => {
        const key = field ?? imported;
        if (!mask[offset + index] || !KEYWORDS.has(key) || (from && !requires.has(from))) return match;
        let name = names.get(key);
        if (!name) {
          const base = "____export_" + key;
          name = base;
          let suffix = 0;
          while (bundle.includes(name)) name = base + "_" + ++suffix;
          names.set(key, name);
        }
        return (prefix ?? "") + (from ?? "____exports") + "." + name;
      },
    );
    if (text === line.text) return line;
    // A recursive function must see its own local inside the body.
    return { ...line, text: text.replace(/^____exports\.(\w+) = function\(/, "function ____exports.$1(") };
  });
}

// A renaming re-export loses its temporary scope when imports are stripped.
function reexportEnd(lines: Line[], index: number): number {
  if (lines[index].text !== "do") return -1;
  const close = lines.findIndex((line, at) => at > index && line.text === "end");
  return close !== -1 && lines.slice(index + 1, close).some((line) => REQUIRE_LINE.test(line.text)) ? close : -1;
}

/**
 * Exports that need a shared declaration, in the order they are mentioned.
 *
 * A read of `____exports.x` looks the name up when it runs, so it can stand above the line that
 * fills it in. A local can't be seen above its own declaration: the same read would reach for a
 * global instead, which is nil.
 */
function earlyExports(lines: Line[]): Set<string> {
  const table = lines.find(({ text }) => text.endsWith(EXPORTS_TABLE));
  const base = table ? table.text.length - EXPORTS_TABLE.length : 0;
  const mentioned = new Set<string>();
  const early = new Set<string>();

  let unwrappedThrough = -1;
  for (const [i, { text }] of lines.entries()) {
    if (text === "do") unwrappedThrough = reexportEnd(lines, i);
    const definitions = new Set([...text.matchAll(EXPORT_DEFINITION)].map((match) => match[1] ?? match[2]));

    for (const name of definitions) {
      // A repeated definition is an assignment, even when the first write
      // sits inside a function before the module-level initialiser.
      // A function can also provide the only write. A declaration inside
      // that function would hide the value from every other reader.
      if (mentioned.has(name) || (i > unwrappedThrough && /^\s/.test(text.slice(base)))) early.add(name);
    }

    for (const [, name] of text.matchAll(EXPORT_MENTION)) mentioned.add(name);
  }

  return new Set([...mentioned].filter((name) => early.has(name)));
}

/** Rewrites the ____exports table away, one line at a time. */
function stripExports(lines: Line[]): Line[] {
  const early = earlyExports(lines);
  const local = (name: string) => (early.has(name) ? "" : "local ");

  const rewritten = lines.map((line) => ({
    ...line,
    text: line.text
      .replace(/function ____exports\.(\w+)\s*\(/g, (_, name) => `${local(name)}function ${name}(`)
      .replace(/____exports\.(\w+)\s*=(?!=)/g, (_, name) => `${local(name)}${name} =`)
      .replace(/____exports\./g, ""),
  }));

  // Only the first declaration goes, matching the original single replace.
  const index = rewritten.findIndex((line) => line.text.endsWith(EXPORTS_TABLE));

  if (index === -1) return rewritten;

  const prefix = rewritten[index].text.slice(0, -EXPORTS_TABLE.length);
  const rest = rewritten.slice(index + 1);

  // An indented declaration leaves its indent behind on the following line.
  if (prefix !== "" && rest.length > 0) {
    rest[0] = { ...rest[0], text: prefix + rest[0].text };
  }

  // Declared where the table was, so every function below shares the one local.
  const declarations = early.size > 0 ? [inserted(`local ${[...early].join(", ")}`)] : [];

  return [...rewritten.slice(0, index), ...declarations, ...rest];
}

/** Drops a trailing `return ____exports` or `return { ... }`. */
function stripReturn(lines: Line[]): Line[] {
  const body = render(lines);
  const stripped = body.replace(RETURN_EXPORTS, "");

  if (stripped === body) return lines;

  // The match is always a suffix, so the difference is whole trailing lines.
  // An empty result is zero lines, not the one that splitting "" would give.
  return lines.slice(0, stripped === "" ? 0 : stripped.split("\n").length);
}

/** Drops require() calls and resolves the destructuring that follows them, noting each in `imports`. */
function stripImports(lines: Line[], imports: Import[]): Line[] {
  // TSTL also prefixes escaped Lua keywords and temporaries with four underscores.
  // Only a binding introduced by require can supply a named import.
  const modules = new Map<string, string>();
  const result: Line[] = [];

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];

    const close = reexportEnd(lines, index);
    if (close !== -1) {
      for (const unwrapped of stripImports(lines.slice(index + 1, close), imports)) {
        result.push({ ...unwrapped, text: unwrapped.text.replace(INDENT, "") });
      }
      index = close;
      continue;
    }

    const binding = REQUIRE_LINE.exec(line.text);
    if (binding) {
      if (binding[1]) modules.set(binding[1], binding[2]);
      continue;
    }

    const match = IMPORT_LINE.exec(line.text);

    if (!match || !modules.has(match[3])) {
      result.push(line);

      continue;
    }

    const [, indent, localName, from, exportName] = match;

    imports.push({ from: modules.get(from)!, exported: exportName, local: localName });

    // Same name means the earlier module already put it in scope.
    if (localName === exportName) continue;

    result.push({ ...line, text: `${indent}local ${localName} = ${exportName}` });
  }

  return result;
}

/**
 * Drops `do ... end` scopes left empty once their requires disappeared.
 *
 * TSTL wraps side-effect imports and some hoisted references in a `do` block;
 * with every statement gone the block is just dead whitespace.
 */
function stripEmptyScopes(lines: Line[]): Line[] {
  const result: Line[] = [];

  for (let index = 0; index < lines.length; index++) {
    if (lines[index].text !== "do") {
      result.push(lines[index]);

      continue;
    }

    let end = index + 1;

    while (end < lines.length && isBlank(lines[end].text)) end++;

    if (end < lines.length && lines[end].text.trimStart() === "end") {
      index = end;

      continue;
    }

    result.push(lines[index]);
  }

  return result;
}

/** The line-array equivalent of `String.prototype.trim` on the body. */
function trimLines(lines: Line[]): Line[] {
  let start = 0;
  let end = lines.length;

  while (start < end && isBlank(lines[start].text)) start++;
  while (end > start && isBlank(lines[end - 1].text)) end--;

  if (start >= end) return [];

  const trimmed = lines.slice(start, end);

  trimmed[0] = { ...trimmed[0], text: trimmed[0].text.trimStart() };
  trimmed[trimmed.length - 1] = {
    ...trimmed[trimmed.length - 1],
    text: trimmed[trimmed.length - 1].text.trimEnd(),
  };

  return trimmed;
}

export function flattenLines(lines: Line[], skipModules: string[]): Line[] {
  const code = render(lines);
  const runtimeStart = code.indexOf("\nlocal ____modules = {}\n");

  if (runtimeStart < 0) return lines;

  // Everything before the module table is kept verbatim.
  const header = code.slice(0, runtimeStart + 1);
  const headerLineCount = header.split("\n").length - 1;
  const bodies: FlatModule[] = [];
  const names = new Map<string, string>();

  MODULE.lastIndex = 0;

  let match: RegExpExecArray | null;

  while ((match = MODULE.exec(code)) !== null) {
    if (skipModules.includes(match[1])) continue;

    const bodyStart = match.indices![2]![0];
    const firstLine = code.slice(0, bodyStart).split("\n").length - 1;
    const bodyLines = lines.slice(firstLine, firstLine + match[2].split("\n").length);
    const imports: Import[] = [];
    const body = trimLines(
      stripEmptyScopes(stripImports(stripReturn(stripExports(keywordFields(bodyLines, names, code))), imports)),
    );

    // An emptied-out module still contributes its separator, as it did when
    // this worked on strings and pushed "" into the joined list.
    bodies.push({ name: match[1], lines: body.length > 0 ? body : [inserted("")], imports });
  }

  separateNames(bodies, code);

  const result = lines.slice(0, headerLineCount);

  // With every module skipped the output is just the header plus a blank
  // line, which is what joining an empty list of bodies used to produce.
  if (bodies.length === 0) result.push(inserted(""));

  for (const [index, { lines: body }] of bodies.entries()) {
    // Bodies are separated by a blank line, which nothing in the bundle owns.
    if (index > 0) result.push(inserted(""));

    result.push(...body);
  }

  // A namespace import binds a module under a name of its own choosing rather than the `____`
  // prefix TSTL gives an import it destructures, and it is the one import that asks for the module
  // as an object. Flattening spends that object to make top-level locals, so the require would
  // survive into output with no runtime left to answer it and fail on load instead of here.
  for (const line of result) {
    const namespace = NAMESPACE_REQUIRE.exec(line.text);

    if (namespace !== null) {
      throw new Error(
        `tstl-bundle-flatten: cannot flatten a namespace import of "${namespace[1]}". ` +
          "Import the names themselves.",
      );
    }
  }

  return result;
}

export function flattenBundle(code: string, skipModules: string[]): string {
  const lines = splitLines(code);
  const flattened = flattenLines(lines, skipModules);

  if (flattened === lines) return code;

  return `${render(flattened)}\n`;
}
