import { type Line, render } from "./lines";
import { resolve } from "./scope";
import { type Token, isIdentifier, isPunct, isWord, tokenize } from "./tokens";

/** A name a module takes from another, before its `require` is dropped. */
export interface Import {
  /** The module it's asked of, as `require` has it. */
  from: string;
  /** What that module exports it as, and what this one calls it. */
  exported: string;
  local: string;
}

export interface FlatModule {
  name: string;
  lines: Line[];
  imports: Import[];
}

// Bodies sit at the first column, so a declaration at the top of one starts its line.
const DECLARATION = /^local (?:function (\w+)|(\w+(?:, *\w+)*))/;

function declaredBy(lines: Line[]): Set<string> {
  const names = new Set<string>();

  for (const { text } of lines) {
    const match = DECLARATION.exec(text);

    for (const name of (match?.[1] ?? match?.[2] ?? "").split(/, */)) if (name !== "") names.add(name);
  }

  return names;
}

/** Writes another name over some of a module's tokens. */
function rename(module: FlatModule, name: string, to: string, chosen: (tokens: Token[]) => (index: number) => boolean) {
  const text = render(module.lines);
  const tokens = tokenize(text);
  const isChosen = chosen(tokens);
  let result = "";
  let end = 0;

  for (const [index, token] of tokens.entries()) {
    if (token.backtick && new RegExp(`\\b${name}\\b`).test(token.text)) refuse(module, name);
    if (!isIdentifier(token, name) || !isChosen(index)) continue;

    result += text.slice(end, token.start) + to;
    end = token.end;
  }

  // A name holds no line break, so the lines are still the same ones.
  const texts = (result + text.slice(end)).split("\n");

  module.lines = module.lines.map((line, index) => ({ ...line, text: texts[index] }));
}

function refuse(module: FlatModule, name: string): never {
  throw new Error(
    `tstl-bundle-flatten: "${name}" in "${module.name}" has the name of another module's export, ` +
      "and can't be told apart from it. Give one of them another name.",
  );
}

/** Whether a token is the module's own top-level local of that name. */
function ownName(module: FlatModule, name: string) {
  return (tokens: Token[]) => {
    const { bindings, refers, depth, balanced } = resolve(tokens);
    const own = new Set<number>();

    for (const [id, binding] of bindings.entries()) {
      if (binding.name !== name || !isWord(tokens[binding.local], "local") || depth[binding.local] !== 0) continue;
      if (binding.uncertain) refuse(module, name);

      own.add(id);
    }

    if (!balanced || own.size === 0) refuse(module, name);

    return (index: number) => own.has(refers[index]);
  };
}

/** Whether a token reads a name the module doesn't declare, rather than a field or a key. */
function freeName(module: FlatModule, name: string) {
  return (tokens: Token[]) => {
    const { refers, balanced } = resolve(tokens);

    if (!balanced) refuse(module, name);

    // `{ name = value }` and `call({ name = value })`, but not the statement `name = value`.
    const braces: boolean[] = [];
    const isKey = tokens.map((token, index) => {
      if (["(", "[", "{"].some((open) => isPunct(token, open))) braces.push(isPunct(token, "{"));
      if ([")", "]", "}"].some((close) => isPunct(token, close))) braces.pop();

      return (
        braces[braces.length - 1] === true &&
        isPunct(tokens[index + 1], "=") &&
        [",", ";", "{"].some((before) => isPunct(tokens[index - 1], before))
      );
    });

    return (index: number) =>
      refers[index] === -1 && !isKey[index] && !isPunct(tokens[index - 1], ".") && !isPunct(tokens[index - 1], ":");
  };
}

/**
 * Renames a module's own local where it would stand between another module's export and an import
 * of it. Every module's locals share one scope once they're flattened, and the last one of a name
 * is the one the code below it sees.
 */
export function separateNames(modules: FlatModule[], code: string): void {
  const byName = new Map(modules.map((module) => [module.name, module]));
  const declared = new Map(modules.map((module) => [module, declaredBy(module.lines)]));
  const renamed = new Map<FlatModule, Map<string, string>>();

  /** The module that declares what an import asks for, through any that only pass it on. */
  const origin = ({ from, exported }: Import, seen = new Set<string>()): FlatModule | undefined => {
    const module = byName.get(from);

    if (module === undefined || seen.has(from)) return undefined;
    if (declared.get(module)!.has(exported)) return module;

    const passed = module.imports.find(({ local }) => local === exported);

    return passed?.exported === exported ? origin(passed, seen.add(from)) : undefined;
  };

  const nextClash = (): [FlatModule, string] | undefined => {
    const latest = new Map<string, FlatModule>();

    for (const module of modules) {
      for (const wanted of module.imports) {
        const source = origin(wanted);
        const seen = latest.get(wanted.exported);

        if (source === undefined || renamed.get(source)?.has(wanted.exported)) continue;
        if (seen !== undefined && seen !== source && modules.indexOf(source) < modules.indexOf(seen)) {
          return [seen, wanted.exported];
        }
      }

      for (const name of declared.get(module)!) if (!renamed.get(module)?.has(name)) latest.set(name, module);
    }

    return undefined;
  };

  for (let clash = nextClash(); clash !== undefined; clash = nextClash()) {
    const [module, name] = clash;
    let suffix = 1;

    while (code.includes(`${name}_${suffix}`)) suffix++;

    const names = renamed.get(module) ?? new Map<string, string>();

    renamed.set(module, names.set(name, `${name}_${suffix}`));
    // The next one of this name is told apart from it too.
    code += ` ${name}_${suffix}`;
  }

  // Which import means which, before any name has changed.
  const reads = modules.flatMap((module) =>
    module.imports.flatMap((wanted) => {
      const source = origin(wanted);
      const to = source && renamed.get(source)?.get(wanted.exported);

      return to === undefined ? [] : [{ module, name: wanted.exported, to }];
    }),
  );

  for (const [module, names] of renamed) {
    for (const [name, to] of names) rename(module, name, to, ownName(module, name));
  }
  for (const { module, name, to } of reads) rename(module, name, to, freeName(module, name));
}
