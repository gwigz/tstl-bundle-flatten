---
"@gwigz/tstl-bundle-flatten": patch
---

shaking no longer stalls on deeply nested concatenations: it reads literals across lines and leaves expressions nested past 8 groups unshaken
