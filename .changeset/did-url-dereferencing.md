---
'@credo-ts/core': minor
---

Add DID URL dereferencing to the DIDs module, following DID Core 1.0 (https://www.w3.org/TR/did-1.0/#did-url-dereferencing).

- `DidsApi.dereference(didUrl)` returns the verification method or service that the DID document lists under the id the DID URL names, written with a fragment, path or query. Resolving DID documents is unchanged: use `resolve` as before. A bare DID dereferences to its document only because DID Core defines it that way. Errors such as `invalidDidUrl` and `notFound` are returned in `dereferencingMetadata`.
- `DidsApi.dereferenceVerificationMethod(didUrl, { allowedPurposes })` returns the verification method and its DID document, and throws when either cannot be found.
- Both are also on `DidResolverService`, which takes the agent context first.

Looking up an id in a DID document changed:

- Verification methods embedded in a relationship such as `assertionMethod` are now found, also when referenced by id. Before, `eddsa-jcs-2022` could not sign or verify with a method embedded only in `assertionMethod`.
- Relative ids such as `#key-1`, `?key=1` and `keys/1` are resolved against the DID as RFC 3986 describes, and compared as whole strings. An id that only starts like another no longer matches.
- Two definitions of one id with different content now throw on lookup, also when one is a verification method and the other a service. Two services with the same id always throw, as DID Core requires.

Resolution and dereferencing changed:

- A DID URL with a query is no longer read from or written to the cache, or answered from a local DID record, since the query can select another version of the document.
- The DID Core parameters `versionId`, `versionTime`, `service`, `relativeRef` and `hl` are not supported by dereferencing yet and return `featureNotSupported`: selecting a version, building a service endpoint URL and checking a hashlink are left for later. Other query parameters, such as a method's own, are passed to the resolver unchanged and are part of the id that is looked up. Resources that only a DID method knows, such as a path it serves, are not found yet.
