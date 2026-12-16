---
"@gwigz/tstl-bundle-flatten": patch
---

An export used above its definition is declared ahead of that use, where it used to read a nil global. Comparing an export with `==` no longer turns into a declaration.
