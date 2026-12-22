# `@gwigz/tstl-bundle-flatten`

A [TypeScriptToLua](https://github.com/TypeScriptToLua/TypeScriptToLua) plugin that flattens `luaBundle` output, eliminating the module system entirely.

TSTL's bundler wraps each module in a closure with a `require()` runtime. This plugin rewrites the bundle to emit all module code in dependency order as top-level locals, removing the `____modules` table, `____moduleCache`, `require()` function, module closures, and import/export boilerplate.

## When is this useful?

Some Lua runtimes don't support or benefit from a module system, or are have tight limitations. If you're targeting an environment like this and using `luaBundle`, the generated runtime adds unnecessary overhead. This plugin strips it out and gives you clean, top-level code.

## Install

```sh
bun add -D @gwigz/tstl-bundle-flatten
# or
npm install -D @gwigz/tstl-bundle-flatten
```

## Setup

Add the plugin to your `tsconfig.json`:

```diff
{
  "tstl": {
    "luaBundle": "bundle.lua",
    "luaBundleEntry": "src/index.ts",
    "luaPlugins": [
+     { "name": "@gwigz/tstl-bundle-flatten" }
    ]
  }
}
```

## Options

Options are passed inline in the plugin entry:

```jsonc
{
  "name": "@gwigz/tstl-bundle-flatten",
  // Modules to exclude from flattening (kept in the bundle runtime)
  "skipModules": ["constants"],
  // Insert blank lines at code boundaries for readability (default: true)
  "format": true,
  // Remove unused code after flattening, requires darklua-wasm (default: false)
  "shake": false,
  // Move hoisted functions back below the locals they read (default: false)
  "orderFunctions": false,
  // Functions the shake may drop a call to when its result goes unused (default: [])
  "pureFunctions": ["geometry.rotate"],
}
```

| Option           | Type       | Default | Description                                                                   |
| ---------------- | ---------- | ------- | ----------------------------------------------------------------------------- |
| `skipModules`    | `string[]` | `[]`    | Module names to leave untouched by the flattener                              |
| `format`         | `boolean`  | `true`  | Add whitespace between logical code blocks in the output                      |
| `shake`          | `boolean`  | `false` | Remove unused top-level code after flattening                                 |
| `orderFunctions` | `boolean`  | `false` | Move hoisted functions below the locals they read, and declare those in place |
| `pureFunctions`  | `string[]` | `[]`    | Functions without side effects, besides Luau's `math`, `vector` and `bit32`   |

## Tree shaking

Flattening turns every module export into a top-level `local`, which makes dead code
elimination simple: anything nothing references can be removed. With `"shake": true`,
the plugin runs [darklua](https://darklua.com)'s `remove_unused_variable` and
`remove_empty_do` rules over the flattened output.

This requires the optional [`darklua-wasm`](https://www.npmjs.com/package/darklua-wasm)
peer dependency:

```sh
bun add -D darklua-wasm
# or
npm install -D darklua-wasm
```

What it does:

- Removes unused `local function` definitions and unused locals, including
  functions only referenced by other removed functions, or by each other
- Keeps side effects: an unused `local x = call()` becomes a bare `call()`
- Removes locals that are only ever assigned, with their assignments. TSTL
  declares a local ahead of the functions that use it (`local x` at the top,
  `x = 1` further down), and darklua counts that later assignment as a use
- Drops calls to pure functions whose result goes unused: Luau's `math`,
  `vector` and `bit32` functions, and any listed in `pureFunctions`. A call
  stays when its arguments might do something themselves, and a function is
  never treated as pure once a local of its name could hide it
- Shakes inlined lualib functions too, since they flatten into locals like
  everything else

Unlike TypeScript-level tree shaking, this happens after bundling, so it also
catches unused exports pulled in through re-export chains (barrel files).

darklua-wasm 0.1.0 parses nested parentheses in exponential time, about three
times slower per level. The plugin removes the nesting TSTL gives a template
literal before darklua sees it, but some groups have to stay, such as the ones
that end a ternary. If a file still nests more than 8 groups deep, the plugin
leaves it unshaken and reports a warning naming the line. Splitting that
expression into smaller ones lets the file shake again.

## Ordering functions

JavaScript lets you call a function above its definition, so TSTL lifts such a function to
the top of its module and declares every local it reads ahead of it:

```lua
local LIMIT, isOver
function isOver(n)
  return n > LIMIT
end
LIMIT = 5
print(isOver(6))
```

Lua sees `LIMIT` as a local that changes. Luau won't fold its value into `isOver`, and the
function holds it by reference. With `"orderFunctions": true`, the function goes back below
what it reads, and each local is declared where it's set:

```lua
local LIMIT = 5
local function isOver(n)
  return n > LIMIT
end
print(isOver(6))
```

Only top-level function definitions move, only down, and never past a statement that could
run them, so the code runs in the same order. Functions that call each other still need one
of them declared ahead. If a name would come to mean a different local, the file is left as
it was.

Most scripts compile smaller this way, but a few grow. Luau stores line numbers in a form
that gets longer when a chunk's own statements are far apart, and a function moved between
two of them can push one over the edge. Compare both if every byte counts.

## Source maps

With `"sourceMap": true` in your `compilerOptions`, the plugin rewrites the emitted
`.map` alongside the code, so generated lines still resolve back to the original
TypeScript after flattening, shaking and formatting.

Mapping is line accurate, not column accurate: the transforms rewrite line contents,
so only the line a statement ended up on is meaningful. That is enough to turn a
runtime or compiler error in the flattened output back into a file and line you
recognise.

TSTL writes the map before plugins run, so without this the `.map` on disk would
describe the unflattened bundle and point at the wrong lines.

`inlineSourceMap` is not supported: TSTL appends its comment after the bundle's
entry call, which flattening drops along with the rest of the module runtime.

## Example

Given a bundle with two modules:

```
src/
├── greet.ts → export function greet(name: string) { ... }
└── index.ts → import { greet } from "./greet"
```

TSTL's default `luaBundle` output wraps everything in a module runtime. After `tstl-bundle-flatten`, you get:

```lua
local function greet(name)
  print("Hello, " .. name)
end

greet("world")
```

No `____modules`, no `require`, no closures, just flat Lua.

## Releasing

Every change that should ship gets a changeset: run `bun run changeset`, pick a bump, and write one lowercase line. On `main`, the release workflow keeps a "chore: version packages" pull request open with the next version and changelog. Merging it publishes to npm through trusted publishing, with provenance.
