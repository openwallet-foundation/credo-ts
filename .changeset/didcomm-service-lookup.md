---
'@credo-ts/didcomm': patch
---

A DID URL whose fragment names a service with a relative id, such as `did:example:123#inline-0` for a service with id `#inline-0`, now finds that service. This also works for a short-form `did:peer:4`, whose resolved document has the long form as its id. This affects `DidCommDocumentService.resolveServicesFromDid` and `getSupportedDidCommVersionsFromDidDoc`. Before, they returned no services or threw, although Credo creates such ids itself.
