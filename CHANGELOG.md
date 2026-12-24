# @gwigz/tstl-bundle-flatten

## 1.5.0

### Minor Changes

- [#15](https://github.com/gwigz/tstl-bundle-flatten/pull/15) [`103d79f`](https://github.com/gwigz/tstl-bundle-flatten/commit/103d79f263e866374dd4aa76932a062fe63b231e) Thanks [@gwigz](https://github.com/gwigz)! - shake away functions that only call each other

- [#15](https://github.com/gwigz/tstl-bundle-flatten/pull/15) [`103d79f`](https://github.com/gwigz/tstl-bundle-flatten/commit/103d79f263e866374dd4aa76932a062fe63b231e) Thanks [@gwigz](https://github.com/gwigz)! - add `orderFunctions`, which moves hoisted functions below the locals they read so those can be declared in place

### Patch Changes

- [#17](https://github.com/gwigz/tstl-bundle-flatten/pull/17) [`764c747`](https://github.com/gwigz/tstl-bundle-flatten/commit/764c74710877145f8970382ab1e9204a803958da) Thanks [@gwigz](https://github.com/gwigz)! - rename a module's own local that would stand in for another module's export of the same name

## 1.4.5

### Patch Changes

- [#13](https://github.com/gwigz/tstl-bundle-flatten/pull/13) [`38ca426`](https://github.com/gwigz/tstl-bundle-flatten/commit/38ca42653c453427aaf4dd6eab817f3f39bb3e7a) Thanks [@gwigz](https://github.com/gwigz)! - Preserve field reads on escaped Lua names and compiler temporaries when flattening imports.

## 1.4.4

### Patch Changes

- [#11](https://github.com/gwigz/tstl-bundle-flatten/pull/11) [`8eae426`](https://github.com/gwigz/tstl-bundle-flatten/commit/8eae426cb1eb8d1bf0c44a7b8c3f1b6692180b08) Thanks [@gwigz](https://github.com/gwigz)! - Flatten imports and exports named after Lua keywords without leaving references to a removed module table.

## 1.4.3

### Patch Changes

- [#9](https://github.com/gwigz/tstl-bundle-flatten/pull/9) [`ad19a5a`](https://github.com/gwigz/tstl-bundle-flatten/commit/ad19a5a576de00379d791c21faadd19dea6b5077) Thanks [@gwigz](https://github.com/gwigz)! - An export used above its definition is declared ahead of that use, where it used to read a nil global. Comparing an export with `==` no longer turns into a declaration.

## 1.4.2

### Patch Changes

- [#7](https://github.com/gwigz/tstl-bundle-flatten/pull/7) [`df14733`](https://github.com/gwigz/tstl-bundle-flatten/commit/df147330b88edc69ced79a02d456c29c16fc2a7a) Thanks [@gwigz](https://github.com/gwigz)! - shaking removes locals that are only ever assigned, and unused calls to pure functions (`pureFunctions` adds more)

## 1.4.1

### Patch Changes

- [`16fbf1b`](https://github.com/gwigz/tstl-bundle-flatten/commit/16fbf1b9d9291a109cfbb1f4e26e0db0cd64b728) Thanks [@gwigz](https://github.com/gwigz)! - shaking keeps the parentheses that end an if-expression

- [`16fbf1b`](https://github.com/gwigz/tstl-bundle-flatten/commit/16fbf1b9d9291a109cfbb1f4e26e0db0cd64b728) Thanks [@gwigz](https://github.com/gwigz)! - shaking no longer stalls on deeply nested concatenations: it reads literals across lines and leaves expressions nested past 8 groups unshaken
