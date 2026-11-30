---
'@credo-ts/openid4vc': patch
---

The OpenID4VCI token endpoint only accepts a pre-authorized code, authorization code or refresh token for an issuance session of the issuer it was called on. A code of another issuer in the same agent context is rejected with `invalid_grant`.
