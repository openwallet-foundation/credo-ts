---
'@credo-ts/core': minor
'@credo-ts/redis-cache': patch
---

`Cache.remove` also takes an array of keys. `RedisCache` removes them with one `DEL` command, which halves the cost of removing two keys on a Redis that is billed per command. This is a breaking change for a custom `Cache`: its `remove` must accept an array of keys, and TypeScript now rejects one that only takes a single key.
