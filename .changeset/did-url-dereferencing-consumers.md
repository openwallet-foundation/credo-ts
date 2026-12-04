---
'@credo-ts/core': patch
'@credo-ts/didcomm': patch
'@credo-ts/openid4vc': patch
---

Credo now uses `DidsApi.dereferenceVerificationMethod` in core, DIDComm and OpenID4VC wherever it resolved a DID document only to look up a key, so a key id with a path or query is found there, and a key id with a `versionId` or `versionTime` fails as dereferencing does not support it. DIDComm still writes the key ids it sends and stores as the DID plus a fragment, so DIDComm with a peer whose verification method ids use a path or query, such as `keys/1`, is not supported yet.

In `@credo-ts/didcomm`, `DidCommDocumentService.resolveServicesFromDid` and `getSupportedDidCommVersionsFromDidDoc` now throw when the DID document has two services with the id a DID URL names.

Signing changed:

- Signing VCDM 2.0 JWT and SD-JWT credentials and presentations now also works with verification method ids that use a path or query instead of a fragment, such as `did:example:123/keys/1`.
- A JWT token status list signed with a `did` signer whose verification method id has no fragment was signed with `kid: "#undefined"`. The `kid` is now the full DID URL in that case. A DID URL that is the DID plus a fragment still gets the relative `#fragment` as before.
