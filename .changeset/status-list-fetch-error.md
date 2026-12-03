---
'@credo-ts/core': patch
---

When a status list or identifier list can't be fetched, the error now names its uri and the underlying reason, such as `getaddrinfo ENOTFOUND`, instead of only `fetch failed`.
