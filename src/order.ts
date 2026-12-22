import { type Line, isBlank, render } from "./lines";
import { type Binding } from "./scope";
import { type Chunk, type Statement, splitStatements } from "./statements";

/**
 * Moves each hoisted function down below the locals it reads, as far as the
 * first statement that can run it allows, then declares each local where it
 * first gets its value.
 *
 * JavaScript lets a function be called above its definition, so TSTL lifts one
 * that is to the top of its module and declares every local it reads ahead of
 * it: `local limit` first, the functions, then `limit = 5`. Lua reads such a
 * local as one that changes, so its value is never folded into the code that
 * uses it, and each closure holds it by reference. Put back below the locals
 * it reads, the function is a plain `local function` and the local a plain
 * `local limit = 5`.
 *
 * Only function definitions move, only down, and only past statements that
 * name neither them nor anything that calls them, so nothing can tell when
 * they were made. Every name is then checked to still mean the local it did.
 */
export function orderLines(lines: Line[]): Line[] {
  const text = render(lines);
  const chunk = splitStatements(text);

  if (chunk === undefined) return lines;

  const order = orderStatements(chunk);
  const localised = declareInPlace(chunk, order);
  const ordered: Line[] = lines.slice(0, chunk.headerLines);
  const { bindings } = chunk.resolution;
  const placed = new Set([...localised].flatMap((statement) => statement.targets));

  for (const statement of order) {
    const own = lines.slice(statement.firstLine, statement.endLine);
    const code = statement.codeLine - statement.firstLine;

    if (localised.has(statement)) {
      const start = chunk.tokens[statement.from].start;
      const column = start - text.lastIndexOf("\n", start) - 1;
      const line = own[code];

      own[code] = { ...line, text: `${line.text.slice(0, column)}local ${line.text.slice(column)}` };
    } else if (statement.kind === "declaration" && statement.targets.some((id) => placed.has(id))) {
      const kept = statement.targets.filter((id) => !placed.has(id)).map((id) => bindings[id].name);

      // The names may run over several lines, which one line now replaces.
      own.splice(
        code,
        own.length - code,
        ...(kept.length > 0 ? [{ ...own[code], text: `local ${kept.join(", ")}` }] : []),
      );

      if (kept.length === 0 && own.every((line) => isBlank(line.text))) continue;
    }

    ordered.push(...own);
  }

  ordered.push(...lines.slice(chunk.statements[chunk.statements.length - 1].endLine));

  return sameNames(chunk, order, localised, render(ordered)) ? ordered : lines;
}

/** The statements, with each function that can move put in its new place. */
function orderStatements(chunk: Chunk): Statement[] {
  const { statements } = chunk;
  const { bindings } = chunk.resolution;
  const defines = new Map<number, Statement>();
  const fixed = new Set<number>();
  const hidden = hiddenAt(statements, bindings);

  for (const statement of statements) {
    if (statement.kind !== "function") continue;

    const [id] = statement.targets;

    if (defines.has(id) || bindings[id].uncertain) fixed.add(id);

    defines.set(id, statement);
  }

  const position = new Map(statements.map((statement, index) => [statement, index]));
  const movable = (id: number) => defines.has(id) && !fixed.has(id);

  /** For each function that can move, the statement it has to stay above. */
  let limit: Map<number, number>;

  // A function that has to stay counts as a statement like any other, which can hold more of them
  // in place, so go round until no more do.
  for (;;) {
    limit = new Map();

    for (const [index, statement] of statements.entries()) {
      const moves = statement.kind === "function" && movable(statement.targets[0]);
      const reached: number[] = [];

      // Past here a name means another local, so what sets or reads the one it hides stays above.
      for (const id of hidden.get(index) ?? []) {
        reached.push(id, ...[...defines.keys()].filter((other) => defines.get(other)!.mentions.has(id)));
      }

      if (statement.kind !== "declaration" && !moves) reached.push(...statement.targets, ...statement.mentions);

      while (reached.length > 0) {
        const id = reached.pop()!;

        if (!movable(id) || limit.has(id)) continue;

        limit.set(id, index);
        reached.push(...defines.get(id)!.mentions);
      }
    }

    const stuck = [...defines.keys()].filter(
      (id) => movable(id) && (limit.get(id) ?? -1) <= position.get(defines.get(id)!)!,
    );

    if (stuck.length === 0) break;

    for (const id of stuck) fixed.add(id);
  }

  const after = new Map<number, Statement[]>();

  for (const [definition, index] of places(chunk, defines, limit)) {
    if (index > position.get(definition)!) after.set(index, [...(after.get(index) ?? []), definition]);
  }

  const moved = new Set([...after.values()].flat());

  return statements.flatMap((statement, index) => [
    ...(moved.has(statement) ? [] : [statement]),
    ...(after.get(index) ?? []),
  ]);
}

/**
 * The statement each function goes below: the last one, among those above its
 * limit, that sets a local it reads or defines a function it calls. No further,
 * since a chunk's own line numbers take more bytes the further apart they are.
 */
function places(
  { statements }: Chunk,
  defines: Map<number, Statement>,
  limit: Map<number, number>,
): Map<Statement, number> {
  const setAt = new Map<number, number>();

  for (const [index, { kind, targets, mentions }] of statements.entries()) {
    if (kind === "declaration" || (kind === "function" && limit.has(targets[0]))) continue;

    // Only a local's first assignment can declare it, and only if nothing else came first.
    for (const id of targets) if (!setAt.has(id)) setAt.set(id, index);
    if (kind !== "function") for (const id of mentions) if (!setAt.has(id)) setAt.set(id, -1);
  }

  const placed = new Map<Statement, number>();

  for (const cycle of calleesFirst([...limit.keys()].map((id) => defines.get(id)!))) {
    const highest = limit.get(cycle[0].targets[0])!;
    const needs = cycle.flatMap(({ mentions }) =>
      [...mentions].map((id) => placed.get(defines.get(id)!) ?? setAt.get(id) ?? -1),
    );
    const index = Math.max(-1, ...needs.filter((need) => need < highest));

    for (const definition of cycle) placed.set(definition, Math.max(index, statements.indexOf(definition)));
  }

  return placed;
}

/** For each statement that declares a name the top level already has, the earlier locals it hides. */
function hiddenAt(statements: Statement[], bindings: Binding[]): Map<number, number[]> {
  const declared = new Map<string, number[]>();
  const hidden = new Map<number, number[]>();

  for (const [index, { declares }] of statements.entries()) {
    for (const id of declares) {
      const earlier = declared.get(bindings[id].name) ?? [];

      if (earlier.length > 0) hidden.set(index, [...(hidden.get(index) ?? []), ...earlier]);

      declared.set(bindings[id].name, [...earlier, id]);
    }
  }

  return hidden;
}

/**
 * Sorts functions into groups so each comes after the ones it names, which
 * lets them all be `local function`. Those that name each other share a group,
 * in the order they had, since one may already count on another being above it.
 */
function calleesFirst(functions: Statement[]): Statement[][] {
  const byName = new Map(functions.map((statement) => [statement.targets[0], statement]));
  const entered = new Map<Statement, number>();
  const lowest = new Map<Statement, number>();
  const open: Statement[] = [];
  const groups: Statement[][] = [];
  const inOrder = (some: Statement[]) => some.toSorted((a, b) => a.from - b.from);

  // Tarjan's strongly connected components, which come out callees first.
  const visit = (at: Statement) => {
    entered.set(at, entered.size);
    lowest.set(at, entered.get(at)!);
    open.push(at);

    for (const called of inOrder([...at.mentions].flatMap((id) => byName.get(id) ?? []))) {
      if (!entered.has(called)) visit(called);
      if (open.includes(called)) lowest.set(at, Math.min(lowest.get(at)!, lowest.get(called)!));
    }

    if (lowest.get(at) === entered.get(at)) groups.push(inOrder(open.splice(open.indexOf(at))));
  };

  for (const at of inOrder(functions)) if (!entered.has(at)) visit(at);

  return groups;
}

/** The statements that can declare what they set, since nothing above them in `order` names it. */
function declareInPlace({ statements, tokens, resolution: { bindings } }: Chunk, order: Statement[]): Set<Statement> {
  const ahead = new Set<number>();

  for (const { kind, targets } of statements) {
    if (kind !== "declaration") continue;

    for (const id of targets) if (!bindings[id].uncertain) ahead.add(id);
  }

  const localised = new Set<Statement>();
  const named = new Set<number>();

  for (const statement of order) {
    const { kind, targets, mentions, from } = statement;

    if (kind === "declaration") continue;

    // A function sees its own name in its body once it's `local function`; a value doesn't.
    if (
      (kind === "function" || kind === "assignment") &&
      tokens[from].text !== "local" &&
      new Set(targets).size === targets.length &&
      targets.every((id) => ahead.has(id) && !named.has(id) && (kind === "function" || !mentions.has(id)))
    ) {
      localised.add(statement);
    }

    for (const id of [...targets, ...mentions]) named.add(id);
  }

  return localised;
}

/** Whether every name in the reordered text means the local, or the global, that it meant before. */
function sameNames(
  { tokens, resolution }: Chunk,
  order: Statement[],
  localised: Set<Statement>,
  text: string,
): boolean {
  const ordered = splitStatements(text);
  const before = order.filter(({ kind }) => kind !== "declaration");
  const after = ordered?.statements.filter(({ kind }) => kind !== "declaration") ?? [];

  if (ordered === undefined || before.length !== after.length) return false;

  const nowFor = new Map<number, number>();
  const wasFor = new Map<number, number>();

  return before.every((statement, at) => {
    const from = after[at].from + (localised.has(statement) ? 1 : 0);

    if (after[at].to - from !== statement.to - statement.from) return false;

    for (let index = statement.from; index < statement.to; index++) {
      const other = from + index - statement.from;
      const was = resolution.refers[index];
      const now = ordered.resolution.refers[other];

      if (tokens[index].text !== ordered.tokens[other].text) return false;
      if ((nowFor.get(was) ?? now) !== now || (wasFor.get(now) ?? was) !== was) return false;

      nowFor.set(was, now);
      wasFor.set(now, was);
    }

    return true;
  });
}
