---
'@credo-ts/core': minor
'@credo-ts/openid4vc': minor
---

Add the `trustedIssuers` agent config option, to trust did, jwk and x509 issuers for every verification without a callback. It is used when the `getTrustedIssuersForVerification` callback is not set or returns `undefined`. Change it at runtime with `agent.config.setTrustedIssuers` and `agent.config.addTrustedIssuer`. Certificates passed as strings are parsed once, when the trusted issuers are set.

```ts
const agent = new Agent({
  config: {
    trustedIssuers: [
      { method: 'did', issuance: 'did:web:issuer.example.com' },
      { method: 'x509', issuance: [issuerCertificate] },
    ],
  },
  // ...
})
```

The `trustedCertificates` option of the X.509 module is removed, together with `trustedCertificates`, `setTrustedCertificates` and `addTrustedCertificate` on the `X509ModuleConfig`. Use `x509` entries in `trustedIssuers` and `agent.config.addTrustedIssuer` instead.

The `trustedCertificates` option of `agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest`, `getOid4vcCallbacks` and `getOid4vcJwtVerifyCallback` is replaced by `trustedIssuers`, which takes did, jwk and x509 trusted issuers. When set, they are used instead of the `getTrustedIssuersForVerification` callback and the agent config `trustedIssuers`.

The `trustedCertificates` option of `Mdoc.verify`, `MdocDeviceResponse.verify` and `agent.mdoc.verifyDcApiResponse` is replaced by `trustedIssuers`, and the `trustedReaderCertificates` option of `agent.mdoc.resolveDcApiRequest` by `trustedReaders`. Both take `x509` trusted issuers. The deprecated `trustedCertificates` option of SD-JWT VC verification is removed. Use `trustedIssuers` instead. The `X509VerificationTrustedCertificates` type and the `convertLegacyTrustedCertificates` and `legacyTrustedCertificatesToTrustedIssuers` helpers are removed.
