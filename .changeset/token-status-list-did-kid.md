---
'@credo-ts/core': patch
---

A JWT token status list signed with a `did` signer whose verification method id has no fragment, such as `did:web:example.com/keys/1`, was signed with `kid: "#undefined"`. The `kid` is now the full DID URL in that case. A DID URL that is the DID plus a fragment still gets the relative `#fragment` as before.
