# @gwigz/tstl-bundle-flatten

## 1.4.1

### Patch Changes

- [`16fbf1b`](https://github.com/gwigz/tstl-bundle-flatten/commit/16fbf1b9d9291a109cfbb1f4e26e0db0cd64b728) Thanks [@gwigz](https://github.com/gwigz)! - shaking keeps the parentheses that end an if-expression

- [`16fbf1b`](https://github.com/gwigz/tstl-bundle-flatten/commit/16fbf1b9d9291a109cfbb1f4e26e0db0cd64b728) Thanks [@gwigz](https://github.com/gwigz)! - shaking no longer stalls on deeply nested concatenations: it reads literals across lines and leaves expressions nested past 8 groups unshaken
