---
'@credo-ts/core': minor
'@credo-ts/openid4vc': minor
---

`JwsService.verifyJws` only verifies the signature, with the key of the leaf certificate for an `x5c` signer. It no longer checks the `x5c` chain against trusted certificates. Its `trustedCertificates` option is removed and `allowedJwsSignerMethods` is now required. Check the signer with `TrustedIssuerContext.ensureTrustedSigner`.

As with a `jwk` header, an `x5c` header in OpenID4VCI proof, DPoP and client attestation PoP JWTs is no longer checked against trusted certificates.
