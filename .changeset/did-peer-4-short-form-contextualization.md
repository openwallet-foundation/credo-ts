---
'@credo-ts/core': minor
'@credo-ts/didcomm': minor
---

A short form did:peer:4 now resolves to a document contextualized for the short form, as the [did:peer method](https://identity.foundation/peer-did-method-spec/#resolving-a-didpeer4) requires: `id` and the default `controller` of its verification methods are the short form, and the long form is added to the `alsoKnownAs` of the input document. Before, it resolved to the document of the long form. Resolving it still needs a stored long form. The long form adds the short form to `alsoKnownAs`, now also for a DID URL with a `:` in its query or fragment. Before, the resolver replaced the `alsoKnownAs` of the input document, and creating a did:peer:4 dropped it from the encoded document; both keep it now. The resolver no longer accepts a document whose `id` is not the resolved DID, for any method.

Code that reads `didDocument.id` of a resolved short form to get the long form must use the new `getLongFormDidPeer4`, which reads it from `alsoKnownAs`. `getShortFormDidPeer4` gives the short form of either form of a did:peer:4. It replaces `getDidPeer4ShortFormForEquivalence` and `getAlternativeDidsForNumAlgo4Did` of the 0.8.0 alpha releases.

The did:peer resolver now reports why a DID does not resolve: `invalidDid` for a malformed DID or a did:peer:4 whose hash does not match its document, `invalidDidDocument` for a did:peer:4 whose encoded document is not valid, `notFound` for a DID that needs a stored record that is not there, and `internalError` otherwise. Before, it always reported `notFound`. A `notFound` is now logged at debug level and an invalid DID at warn level. The encoded document of a did:peer:4 must follow the rules of the method: a DID whose document has an `id`, an absolute identifier or an `alsoKnownAs` that is not a list of strings, or that is not a valid did document, no longer resolves. Creating a did:peer:4 from such a document now throws, rather than creating a DID that does not resolve.

`DidsApi.resolveCreatedDidDocumentWithKeys` now returns the document of the DID it is asked for, so a short form DID URL of an own did:peer:4 can be dereferenced.

`DidsApi.import` now rejects a short form did:peer:4, as it can only be checked against its long form, so import the long form instead. It also rejects a did that only matches an existing created did by one of its alternative forms, which an `overwrite` would have mixed up with the did of that record.

A did document stored on a created did record is now only used instead of resolving the did when the resolver of the method sets `allowsLocalDidRecord`, or when no resolver supports the method. This applies to `DidsApi.resolveCreatedDidDocumentWithKeys` and to the created did lookups of DIDComm. For a method whose resolver does not allow it, `DidsApi.import` now stores the resolved document, also when a document is supplied, so the record and its recipient key tags match the did. The supplied document is only used when the did does not resolve without its record, like a did:peer numalgo 1. A did:key, did:jwk or did:peer document is now always resolved from the did.
