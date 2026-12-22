import { splitStatements } from "./statements";

/**
 * Drops top-level functions that only other dropped functions name.
 *
 * darklua counts any mention as a use, so functions that call each other keep
 * one another alive after the last code that ran them has gone. A function is
 * kept here only if some statement that isn't a function definition can reach
 * it. Returns undefined if there was nothing to drop. Blanks the lines it
 * drops, so the line count never changes.
 */
export function removeDeadFunctions(text: string): string | undefined {
  const chunk = splitStatements(text);

  if (chunk === undefined) return undefined;

  const { bindings } = chunk.resolution;
  const functions = chunk.statements.filter(
    ({ kind, targets }) => kind === "function" && !bindings[targets[0]].uncertain,
  );
  const candidates = new Set(functions);
  const mentions = new Map<number, number[]>();

  for (const { targets, mentions: named } of functions) {
    mentions.set(targets[0], [...(mentions.get(targets[0]) ?? []), ...named]);
  }

  const reached = chunk.statements
    .filter((statement) => statement.kind !== "declaration" && !candidates.has(statement))
    .flatMap((statement) => [...statement.targets, ...statement.mentions]);
  const live = new Set<number>();

  while (reached.length > 0) {
    const id = reached.pop()!;

    if (live.has(id)) continue;

    live.add(id);
    reached.push(...(mentions.get(id) ?? []));
  }

  const dead = functions.filter(({ targets }) => !live.has(targets[0]));

  if (dead.length === 0) return undefined;

  const lines = text.split("\n");

  for (const { firstLine, endLine } of dead) lines.fill("", firstLine, endLine);

  return lines.join("\n");
}
