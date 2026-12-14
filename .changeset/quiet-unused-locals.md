---
"@gwigz/tstl-bundle-flatten": patch
---

Shake away locals that are only ever assigned, together with their assignments, and drop unused calls to pure functions (Luau's `math`, `vector` and `bit32`, plus any named in the new `pureFunctions` option). A local declared ahead of the functions that use it, then assigned further down, no longer survives the shake when nothing reads it, and a declaration that loses some of its names never leaves the others' assignments writing globals.
