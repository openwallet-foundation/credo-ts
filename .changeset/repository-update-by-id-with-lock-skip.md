---
'@credo-ts/core': patch
---

The `Repository.updateByIdWithLock` callback can now return `false` to skip the write. The method then returns `undefined`.
