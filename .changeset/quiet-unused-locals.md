---
"@gwigz/tstl-bundle-flatten": patch
---

shaking removes locals that are only ever assigned, and unused calls to pure functions (`pureFunctions` adds more)
