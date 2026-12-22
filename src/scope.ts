import { type Token, endsExpression, isIdentifier, isKeyword, isPunct, isWord } from "./tokens";

/**
 * Resolves each name in a chunk to the local it means, enough for the shake
 * to tell a local's reads from its writes when other locals share its name.
 *
 * It is a token walk, not a parser: it tracks blocks (telling a statement `if`
 * from a Luau if-expression), brackets and which locals are in scope. Where it
 * cannot be sure, it marks the result `uncertain` and callers leave that local
 * alone.
 */
export interface Binding {
  name: string;
  /** The token that declares it. */
  token: number;
  /** Declared by `local` with no values, so in scope from the next token and holding nil. */
  valueless: boolean;
  /** Its `local` statement's token. */
  local: number;
  /** Something about it is not certain enough to remove it. */
  uncertain: boolean;
}

export interface Resolution {
  bindings: Binding[];
  /** For each token, the binding the name refers to, or -1 for a global or no name. */
  refers: Int32Array;
  /** For each token, whether it is the name in a declaration. */
  declares: Uint8Array;
  /** For each token, whether it sits at the top of a block rather than inside a bracket. */
  topOfBlock: Uint8Array;
  /** For each token, how many blocks and brackets it sits inside, or -1 for one read ahead as part of a declaration. */
  depth: Int32Array;
  /** For each token, whether a `local`'s values may still be running, so its names aren't in scope. */
  pending: Uint8Array;
  /**
   * Whether every bracket and block closed the one it should and the chunk
   * ended with none open. When not, the walk lost track somewhere and none of
   * the above can be trusted.
   */
  balanced: boolean;
}

type Frame =
  | { kind: "block"; opener: "function" | "do" | "if" | "repeat" | "chunk"; names: Map<string, number> }
  | { kind: "expressionIf" }
  | { kind: "bracket"; text: string };

const BINARY = new Set([
  "+",
  "-",
  "*",
  "/",
  "//",
  "%",
  "^",
  "..",
  "==",
  "~=",
  "<",
  "<=",
  ">",
  ">=",
  "and",
  "or",
  ".",
  ":",
  "::",
  "[",
  "(",
  "{",
  ",",
]);

/** Tokens after which an expression is wanted, so an `if` there is an if-expression. */
const BEFORE_EXPRESSION = new Set([
  ...[...BINARY].filter((text) => text !== "." && text !== ":" && text !== "::"),
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "//=",
  "%=",
  "^=",
  "..=",
  "return",
  "not",
  "in",
  "until",
  "while",
  "elseif",
  "if",
  "#",
]);

export function resolve(tokens: Token[]): Resolution {
  const bindings: Binding[] = [];
  const refers = new Int32Array(tokens.length).fill(-1);
  const declares = new Uint8Array(tokens.length);
  const topOfBlock = new Uint8Array(tokens.length);
  const pendingAt = new Uint8Array(tokens.length);
  const depth = new Int32Array(tokens.length).fill(-1);
  const stack: Frame[] = [{ kind: "block", opener: "chunk", names: new Map() }];
  /** Whether each `then`, `elseif` and `else` belongs to an if-expression. */
  const inExpression = new Uint8Array(tokens.length);

  /**
   * Names declared by a `local` with values or a `for`, waiting for their statement to end. One
   * value can be a function holding more of them, so the innermost is last.
   */
  const waiting: { names: number[]; depth: number; untilToken?: string }[] = [];
  /** Names a function's parameter list declares once its body opens. */
  let parameters: number[] | undefined;
  let repeatDepth = 0;

  /** Whether the innermost block belongs to a value or a `for` header still being read. */
  const inValue = (): boolean => {
    const pending = waiting[waiting.length - 1];

    return pending !== undefined && stack.findLastIndex(({ kind }) => kind === "block") < pending.depth;
  };

  const block = () => {
    for (let at = stack.length - 1; at >= 0; at--) {
      const frame = stack[at];

      if (frame.kind === "block") return frame;
    }

    return stack[0] as Extract<Frame, { kind: "block" }>;
  };

  const declare = (index: number, local: number, valueless: boolean) => {
    const binding: Binding = {
      name: tokens[index].text,
      token: index,
      valueless,
      local,
      uncertain: repeatDepth > 0,
    };

    bindings.push(binding);
    declares[index] = 1;
    refers[index] = bindings.length - 1;

    return bindings.length - 1;
  };

  const bring = (ids: number[]) => {
    const names = block().names;

    for (const id of ids) names.set(bindings[id].name, id);
  };

  const lookup = (name: string): number => {
    for (let at = stack.length - 1; at >= 0; at--) {
      const frame = stack[at];

      if (frame.kind === "block" && frame.names.has(name)) return frame.names.get(name)!;
    }

    return -1;
  };

  /** The innermost `if` still waiting on a `then`, `elseif` or `else`, statement or expression. */
  const innermostIf = (): number => {
    for (let at = stack.length - 1; at >= 0; at--) {
      const frame = stack[at];

      if (frame.kind === "expressionIf" || (frame.kind === "block" && frame.opener === "if")) return at;
    }

    return -1;
  };

  let balanced = true;

  const pop = (kind: Frame["kind"]) => {
    if (stack.length < 2 || stack[stack.length - 1].kind !== kind) balanced = false;

    for (let at = stack.length - 1; at > 0; at--) {
      if (stack[at].kind === kind) {
        stack.length = at;

        return;
      }
    }
  };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const previous = tokens[index - 1];

    const pending = waiting[waiting.length - 1];

    // A `local`'s names come into scope once its values end: back at its depth, after something
    // that ends an expression, at something that can't carry one on.
    if (pending && pending.untilToken === undefined && stack.length === pending.depth && endsExpression(previous)) {
      const carriesOn =
        (token.kind === "punct" && BINARY.has(token.text)) ||
        token.kind === "string" ||
        isWord(token, "and") ||
        isWord(token, "or") ||
        ((isWord(token, "then") || isWord(token, "else") || isWord(token, "elseif")) && innermostIf() >= pending.depth);

      if (!carriesOn) {
        bring(pending.names);
        waiting.pop();
      }
    }

    const top = stack[stack.length - 1];

    topOfBlock[index] = top.kind === "block" ? 1 : 0;
    pendingAt[index] = inValue() ? 1 : 0;
    depth[index] = stack.length - 1;

    if (token.kind === "punct") {
      if (token.text === "(" || token.text === "[" || token.text === "{") {
        stack.push({ kind: "bracket", text: token.text });
      } else if (token.text === ")" || token.text === "]" || token.text === "}") {
        pop("bracket");

        // A function's parameters, closed by this `)`, are in scope in its body.
        if (parameters && token.text === ")") {
          bring(parameters);
          parameters = undefined;
        }
      }

      continue;
    }

    if (token.kind === "string" && token.backtick) {
      // The code in a backtick string's `{...}` is masked as text, so read every name it holds.
      for (const [name] of token.text.matchAll(/[A-Za-z_]\w*/g)) {
        const id = lookup(name);

        if (id !== -1) bindings[id].uncertain = true;
      }

      continue;
    }

    if (token.kind !== "name" || declares[index]) continue;

    switch (isKeyword(token) ? token.text : "") {
      case "local": {
        if (isWord(tokens[index + 1], "function") && isIdentifier(tokens[index + 2])) {
          bring([declare(index + 2, index, false)]);
          index += 2;
          stack.push({ kind: "block", opener: "function", names: new Map() });
          parameters = [];
          index = skipToParameters(index);

          break;
        }

        const names: number[] = [];
        let at = index + 1;

        while (isIdentifier(tokens[at])) {
          names.push(at);

          if (!isPunct(tokens[at + 1], ",")) break;

          at += 2;
        }

        if (names.length === 0) break;

        const valued = isPunct(tokens[at + 1], "=");
        const ids = names.map((name) => declare(name, index, !valued));

        if (!isPunct(tokens[at + 1], "=") && (isPunct(tokens[at + 1], ":") || isPunct(tokens[at + 1], "<"))) {
          // A type or an attribute: not something this walk follows.
          for (const id of ids) bindings[id].uncertain = true;
        }

        if (valued) {
          waiting.push({ names: ids, depth: stack.length });
          index = at + 1;
        } else {
          bring(ids);
          index = at;
        }

        break;
      }

      case "function": {
        stack.push({ kind: "block", opener: "function", names: new Map() });
        parameters = [];

        // `function a.b:c(...)` also takes `self`.
        let at = index + 1;
        let method = false;

        while (at < tokens.length && !isPunct(tokens[at], "(")) {
          if (isPunct(tokens[at], ":")) method = true;
          if (isIdentifier(tokens[at]) && !isPunct(tokens[at - 1], ".") && !isPunct(tokens[at - 1], ":")) {
            // The function's own name, a reference in the enclosing block.
            refers[at] = lookupBelow(at);
            topOfBlock[at] = topOfBlock[index];
            pendingAt[at] = pendingAt[index];
          }

          at++;
        }

        if (method) parameters.push(declareSelf(at));

        for (let parameter = at + 1; !isPunct(tokens[parameter], ")") && parameter < tokens.length; parameter++) {
          if (isIdentifier(tokens[parameter])) parameters.push(declare(parameter, index, false));
        }

        index = at - 1;

        break;
      }

      case "for": {
        const names: number[] = [];
        let at = index + 1;

        while (isIdentifier(tokens[at])) {
          names.push(declare(at, index, false));

          if (!isPunct(tokens[at + 1], ",")) break;

          at += 2;
        }

        waiting.push({ names, depth: stack.length, untilToken: "do" });
        index = at;

        break;
      }

      case "do": {
        const header = waiting[waiting.length - 1];
        const opensLoop = header?.untilToken === "do" && header.depth === stack.length;

        stack.push({ kind: "block", opener: "do", names: new Map() });

        if (opensLoop) bring(waiting.pop()!.names);

        break;
      }

      case "repeat":
        stack.push({ kind: "block", opener: "repeat", names: new Map() });
        repeatDepth++;

        break;

      case "until":
        pop("block");
        repeatDepth--;

        break;

      case "if": {
        const expression =
          (previous !== undefined && previous.kind !== "string" && BEFORE_EXPRESSION.has(previous.text)) ||
          ((isWord(previous, "then") || isWord(previous, "else")) && inExpression[index - 1] === 1);

        stack.push(expression ? { kind: "expressionIf" } : { kind: "block", opener: "if", names: new Map() });

        break;
      }

      case "then":
      case "elseif":
      case "else": {
        const at = innermostIf();

        if (at === -1) break;

        const frame = stack[at];

        if (frame.kind === "expressionIf") {
          inExpression[index] = 1;

          if (token.text === "else") stack.length = at;
        } else if (token.text !== "then") {
          // A statement `if`'s branches each start a scope of their own.
          stack.length = at + 1;
          (frame as Extract<Frame, { kind: "block" }>).names = new Map();
        }

        break;
      }

      case "end":
        pop("block");

        break;

      case "":
        // A field, `a.name` or `a:name`, or a key in a table constructor, `{ name = value }`.
        if (isPunct(previous, ".") || isPunct(previous, ":")) break;
        if (top.kind === "bracket" && top.text === "{" && isPunct(tokens[index + 1], "=")) break;

        refers[index] = lookup(token.text);

        break;
    }
  }

  if (stack.length !== 1 || waiting.some(({ untilToken }) => untilToken !== undefined) || parameters !== undefined)
    balanced = false;

  return { bindings, refers, declares, topOfBlock, depth, pending: pendingAt, balanced };

  /** Resolves a name as the block enclosing the function being opened sees it. */
  function lookupBelow(index: number): number {
    const saved = stack.pop()!;
    const id = lookup(tokens[index].text);

    stack.push(saved);

    return id;
  }

  function declareSelf(at: number): number {
    const binding: Binding = { name: "self", token: at, valueless: false, local: at, uncertain: true };

    bindings.push(binding);

    return bindings.length - 1;
  }

  function skipToParameters(at: number): number {
    let paren = at + 1;

    while (paren < tokens.length && !isPunct(tokens[paren], "(")) paren++;

    for (let parameter = paren + 1; !isPunct(tokens[parameter], ")") && parameter < tokens.length; parameter++) {
      if (isIdentifier(tokens[parameter])) parameters!.push(declare(parameter, at, false));
    }

    return paren - 1;
  }
}
