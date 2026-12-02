---
'@credo-ts/core': minor
---

The status list of an SD-JWT VC, and the status list and identifier list of an mdoc, are now cached in the agent cache once verified, instead of fetched for every verification. A list is cached for its `ttl` claim, or 30 seconds without one, never past its `exp` claim, and up to 5 minutes. In that time a credential that was revoked after the status list was fetched still verifies. Set the maximum with `statusListCacheExpirySeconds` and the time for a list without `ttl` with `statusListWithoutTtlCacheExpirySeconds` in the `TokenStatusListModule` config. Setting either to 0 disables that caching.

An agent that publishes a status list it also verifies can remove the cached list with `removeCachedTokenStatusList` of the `TokenStatusListApi`, and an identifier list with `removeCachedIdentifierList` of the `MdocApi`. Verifications that need the same list at the same time share one download.
