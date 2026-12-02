---
'@credo-ts/core': minor
---

The `issuance` and `status` certificates of `x509` trusted issuers can now be passed as `X509Certificate` instances, next to base64 and PEM strings. An instance is used as it is, so it is not parsed again on every verification.
