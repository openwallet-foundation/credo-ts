---
'@credo-ts/redis-cache': patch
---

Added support for ioredis 6. ioredis 5 stays supported. ioredis 6 uses RESP3 by default and falls back to RESP2 on Redis older than 6.
