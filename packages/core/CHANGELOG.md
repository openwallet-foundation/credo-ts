# Changelog

## 0.8.0

### Minor Changes

- 798c401: Remove deprecated AnonCreds Data Integrity compatibility aliases. Use the canonical AnonCreds W3C credential APIs and `DidCommDataIntegrityCredentialFormatService` from `@credo-ts/didcomm` instead.
- b77a2c3: Remove `sov` from the default `publicDidMethods` of the DIDs module config. `DidRecord` no longer sets the `legacyUnqualifiedDid` tag. Existing records keep the tag in storage, but Credo does not use it. The `_internal/legacyDid` metadata that storage migrations write is unchanged.
- de1c035: Update `dcql` to `^4.0.0`. In the `output` of a DCQL query result, an array element that is not selected is now `DcqlNotDisclosed` instead of `null`, so a claim with a literal `null` value is kept and matched. Code that reads the output must check for `DcqlNotDisclosed`, which is exported from `@credo-ts/core`:
  
  ```ts
  import { DcqlNotDisclosed } from '@credo-ts/core'
  
  const disclosed = output.list.filter((element) => element !== DcqlNotDisclosed)
  ```
  
  Also updates `@sd-jwt/*` to `^0.23.0`, `@owf/cose` and `@owf/token-status-list` to `^0.5.0` and `@owf/mdoc` to `^0.8.3`.
- 14e84ce: Upgrade `did-resolver` to 6.0.0 and `web-did-resolver` to 3.2.0. DID URLs are now parsed strictly according to DID Core v1.0: `parseDid` and `tryParseDid` reject legacy matrix parameters (`;key=value`), unencoded characters outside the RFC 3986 sets in path, query and fragment, and invalid percent escapes, and resolution of such DIDs returns `invalidDid`. `ParsedDid` no longer has a `params` property. `did:web` resolution now validates the host, returns no document when its `id` does not match the DID, and reports `resolutionError` for network, HTTP and JSON failures (`notFound` only for HTTP 404 and `id` mismatches). Requests use the agent's injected fetch with Credo's timeout helper; `web-did-resolver` requires Node.js 22 or later.
- 526a989: Drop support for Node.js 20, which reached end-of-life. The minimum supported Node.js version is now 22.
- b2ac66a: Reject `did:jwk` identifiers containing private key material, restrict DID URL fragments to `#0`, and generate verification relationships according to the JWK `use` value.
- 4fc9f29: Records now store KMS keys as a `KmsKeyReference` (`{ keyId, kmsBackend }`), so key operations no longer search every backend. Older records still work. Storing a key without its backend logs a warning. Create keys you pass to Credo with `PublicJwk.fromKmsKey(await agent.kms.createKey(...))` to keep the backend. The did:key, did:jwk and did:peer registrars accept a `backend` in `createKey`, and the chained authorization server takes `dpop.kmsBackend`.
  
  Breaking changes:
  
  - `JwsService` and `DidCommV2Signer` take `key` instead of `keyId`, and `JweService` takes `recipientKey` instead of `recipientKeyId`. With a `PublicJwk` the KMS checks that it matches the signing key, so a JWT signed with a DID whose record points at another key now fails.
  - `MdocVerificationSessionRecord.sessionKeyId` is now `sessionKey`.
  - `agent.sdJwtVc.store` and `agent.mdoc.store` throw for a jwk-bound SD-JWT VC or an mdoc without `kmsKeyId` on its credential instances. To keep using the legacy key id, set it as `kmsKeyId`.
  - `createIssuer` and `rotateAccessTokenSigningKey` take `accessTokenSigner` (a `PublicJwk`, a `KmsKeyReference` or `{ createKey }`) instead of `accessTokenSignerKeyType` and `accessTokenSignerKmsBackend`. The issuer stores it in `accessTokenKey`. Older issuers move to it when the key is rotated.
  - Wallet attestations take their key as `walletAttestationKey`, and key attestation bindings require the attested keys as `keys`.
  - Credo no longer sends KMS key ids as `kid` in JWT `jwk` headers, mdoc and DC API structures. Encryption keys in issuer, holder and verifier metadata use the JWK thumbprint as `kid`. Responses to existing verification sessions still decrypt.
- fb968ea: KMS `decrypt` renames its public key fields to say which key they hold. For `ECDH-ES` and `ECDH-ES+KW` the sender's ephemeral key moves from `externalPublicJwk` to `ephemeralPublicJwk`. For `ECDH-HSALSA20` the sender key moves from `externalPublicJwk` to `senderPublicJwk`. `KmsEncryptedKey` no longer has `iv` and `tag`, and `KmsKeyAgreementEcdhEs` is replaced by `KmsKeyAgreementEncryptEcdhEs` and `KmsKeyAgreementDecryptEcdhEs`.
  
  If you wrote your own KMS backend, its `encrypt` now has to:
  
  - call `encryption.aad({ ephemeralPublicJwk })` once when it is a function, and use the result as the AAD
  - generate the ECDH ephemeral key itself
  - return `ephemeralPublicJwk`, and `encryptedKeys` for the key wrapping algorithms
  
  `ECDH-ES` and `ECDH-ES+KW` options that reach a backend through `KeyManagementApi` never carry a `keyId`.
- fb968ea: The KMS now creates the ECDH ephemeral key itself and never stores it. `encrypt` returns its public key as `ephemeralPublicJwk`. `ECDH-ES` and `ECDH-ES+KW` no longer take a `keyId`, and passing one now fails validation. In `encrypt`, a `keyId` in `keyAgreement` now always means the sender's key.
  
  `encryption.aad` can now be a callback that gets the `ephemeralPublicJwk` and returns the AAD, so you can put the `epk` in a JWE protected header. This is only allowed with `ECDH-ES`, `ECDH-ES+KW` and `ECDH-1PU+A256KW`. These now only allow authenticated content encryption in both `encrypt` and `decrypt`, and `encrypt` no longer takes an `iv` for them.
  
  Askar no longer reports `ECDH-ES` with `A256CBC-HS512` as supported, as its key derivation can't produce the 64 byte key. Agents that also register the Node backend now encrypt it with Node.
  
  ```ts
  // before
  const ephemeralKey = await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
  const header = JsonEncoder.toBase64Url({ alg: 'ECDH-ES', enc: 'A256GCM', epk: ephemeralKey.publicJwk })
  const { encrypted, iv, tag } = await agent.kms.encrypt({
    key: { keyAgreement: { algorithm: 'ECDH-ES', keyId: ephemeralKey.keyId, externalPublicJwk: recipientJwk } },
    encryption: { algorithm: 'A256GCM', aad: TypedArrayEncoder.fromUtf8String(header) },
    data,
  })
  await agent.kms.deleteKey({ keyId: ephemeralKey.keyId })
  
  // after
  let header: string | undefined
  const { encrypted, iv, tag } = await agent.kms.encrypt({
    key: { keyAgreement: { algorithm: 'ECDH-ES', externalPublicJwk: recipientJwk } },
    encryption: {
      algorithm: 'A256GCM',
      aad: ({ ephemeralPublicJwk }) => {
        header = JsonEncoder.toBase64Url({ alg: 'ECDH-ES', enc: 'A256GCM', epk: ephemeralPublicJwk })
        return TypedArrayEncoder.fromUtf8String(header)
      },
    },
    data,
  })
  ```
- fb968ea: KMS `encrypt` can now wrap the content key for more than one recipient. `ECDH-ES+A128KW`, `ECDH-ES+A192KW`, `ECDH-ES+A256KW` and the new `ECDH-1PU+A256KW` take a `recipients` array instead of `externalPublicJwk`, and return `encryptedKeys` in the same order. All recipients must use the same key type and curve, since they share one ephemeral key. The single `encryptedKey` is removed from the result.
  
  The Askar and Node backends support `ECDH-1PU+A256KW`, which needs an `A*CBC-HS*` content encryption algorithm in both `encrypt` and `decrypt`. `supportedBackendsForOperation` returns no backends for content encryption that `encrypt` or `decrypt` rejects.
  
  ```ts
  const { encrypted, iv, tag, ephemeralPublicJwk, encryptedKeys } = await agent.kms.encrypt({
    key: {
      keyAgreement: {
        algorithm: 'ECDH-1PU+A256KW',
        keyId: senderKeyId,
        recipients: [{ externalPublicJwk: aliceJwk }, { externalPublicJwk: bobJwk }],
      },
    },
    encryption: { algorithm: 'A256CBC-HS512' },
    data,
  })
  ```
- 820d809: `KeyManagementApi.getPublicKey` now returns the backend that holds the key with the public key. This is a breaking change, the public key was returned directly before. Pass the backend to the operations that follow on the same key to skip looking up its backend.
  
  ```ts
  const { publicKey, backend } = await agent.kms.getPublicKey({ keyId })
  await agent.kms.sign({ keyId, backend, algorithm: 'ES256', data })
  ```
- 0a8066d: `createKey`, `createKeyForSignatureAlgorithm`, `importKey`, `sign`, `verify`, `encrypt` and `decrypt` of `KeyManagementApi` now also return the `backend` that ran the operation, like `getPublicKey`. Pass it to the next operation on the same key, so its backend isn't looked up again.
- 0a8066d: `KeyManagementApi.sign` requires a new `expectedPublicJwk` option and only returns the signature if the key and algorithm match it. Pass `null` for symmetric keys or when the public key isn't known. This breaks direct `sign` callers. Credo passes the key where the signer has it: a JWS with an `x5c` or `jwk` header, COSE Sign1, linked data proofs, Data Integrity, SD-JWT, DIDComm signature decorators, and the cheqd, Indy VDR, Hedera and webvh DID signers. An mdoc or CWT status list signed with a key that doesn't match its certificate now fails. The key is checked before it signs. If the API already read the key to find its backend, it checks it there. Otherwise it passes `expectedPublicJwk` to the backend, which must check the key before signing and return it as `publicJwk`. `KmsSignOptions` now requires `expectedPublicJwk`, which is `null` when the backend doesn't need to check. Custom backends need to add the check, for example with `assertExpectedSigningKey`. Askar, Node and the secure environment backend do. Askar no longer exports the private key when signing.
- 1bbcdc3: Support the request information of ISO/IEC TS 23220-4 (taken up by the second edition of ISO/IEC 18013-5) in the ISO mdoc DC API, by updating `@owf/mdoc` to `^0.9.1`, `@owf/*` to `^0.6.0` and `@sd-jwt/*` to `^0.23.2`.
  
  Verifier:
  
  - `createDcApiVerificationSession` takes `deviceRequestInfo.useCases`, which say which doc requests the response has to answer, and `requestInfo` per doc request with alternative elements, accepted issuers (`issuerIdentifiers`, hex encoded authority key identifiers), `uniqueDocSetRequired` and `maximumResponseSize`. Accepted issuers are matched against the certificate chain each document was verified with.
  - Use cases are only sent when passed, and then set the device request version to `1.1`. Wallets that do not support them ignore them. `treatAmbiguousMultipleDocRequestsAsAlternatives` is ignored when use cases are passed.
  
  ```ts
  await agent.mdoc.createDcApiVerificationSession({
    docRequests: [mdlDocRequest, passportDocRequest, residencePermitDocRequest],
    // an mDL, or a passport and a residence permit
    deviceRequestInfo: { useCases: [{ mandatory: true, documentSets: [[0], [1, 2]] }] },
  })
  ```
  
  - `MdocDeviceResponse.verify` returns per document its `documentIndex`, the verified `mdoc` and the `trustedIssuanceChain` it was verified with, instead of nothing.
  
  Wallet:
  
  - New `agent.mdoc.selectCredentialsForRequest` selects the credentials to answer a resolved request with, like `selectCredentialsForDcqlRequest`: the first matching document set of every mandatory use case (or, without mandatory use cases, of the first use case that can be answered), the first credential per doc request that can be used with `useMode`, and per claim its first option, including the alternative sets and device signed values that takes. Doc requests answered with the same credential share one document. For a resolved DC API request the result can be passed to `createDcApiResponse` as is.
  - The resolved request types drop `DcApi` from their name, as they do not depend on the DC API: `MdocResolvedDocRequest(Success|Failure)`, `MdocValidCredential`, `MdocFailedCredential` and `MdocCredentialMatch`. The `MdocDcApi*` names stay as deprecated aliases. `MdocDcApiResolvedRequest` extends the new `MdocResolvedRequest`.
  - `createDcApiResponse` takes several doc request indexes in `docRequestIndex`, to answer several doc requests of a credential's docType with a single document.
  - `createDcApiResponse` takes `alternatives` per credential, to disclose an alternative set in place of a requested element. The claim `options` in the resolved request list the sets an mdoc can disclose. It throws when the credentials do not answer the use cases of the request.
  
  ```ts
  const resolved = await agent.mdoc.resolveDcApiRequest({ request, origin })
  if (resolved.success) {
    const response = await agent.mdoc.createDcApiResponse(agent.mdoc.selectCredentialsForRequest(resolved))
  }
  ```
  
  Breaking:
  
  - The resolved request of `resolveDcApiRequest` replaces `docRequestsAsAlternatives` with `useCasesSource` and `useCases`, and the `deviceRequestMatch` of `verifyDcApiResponse` changes the same way. For a request without use cases, `useCasesSource` is `'allDocRequests'` (was `docRequestsAsAlternatives: false`), or `'eachDocRequest'` with `treatAmbiguousMultipleDocRequestsAsAlternatives` (was `docRequestsAsAlternatives: true`). For a request with use cases it is `'deviceRequestInfo'`, and a successful request can have doc requests without a valid credential: use `useCases[].matchingDocumentSets` to see which doc requests to answer, or `selectCredentialsForRequest`.
  
  ```ts
  // Before
  if (resolved.success && !resolved.docRequestsAsAlternatives) {
    // every doc request has a valid credential
  }
  
  // After
  if (resolved.success && resolved.useCasesSource === 'allDocRequests') {
    // every doc request has a valid credential
  }
  ```
- 0a8066d: An `Mdoc` no longer takes the key id of its device key from the `kid` in the issuer's mobile security object, because the issuer chooses that value and could make the holder sign with another key. Set `deviceKeyId` on an `Mdoc` before you create a device response with it or store it with `MdocRecord.fromMdoc`. Both now throw without it, instead of falling back to the legacy key id, so an issuer can't bind an mdoc to another key of the holder that is stored under its legacy key id. Mdocs received through the OpenID4VCI holder already have it set, and records stored before `kmsKeyId` existed still use the legacy key id.
- 0aa231d: `@credo-ts/node` now hashes with `node:crypto` instead of the JavaScript implementation. It sets this up when imported. Other platforms can plug in a native hash implementation with `Hasher.setImplementation`, which applies to every agent in the process.
- b9c051d: Replace the hardcoded public DID method list and `publicDidMethods` configuration with sparse per-method `cacheScope` overrides on the DID module. All cache-enabled methods now default to global scope, including custom methods; configure `cacheScope: { web: 'context' }` to isolate a method's cache by agent context. Unspecified methods remain global, and an empty map does not force context scope. Resolvers retain `allowsCaching` but do not declare scope. Web and WebVH retain global caching; Key, JWK, and Peer remain uncached. Reads, writes, and invalidation use the same scope policy.
  
  To migrate an explicit `publicDidMethods` list, set `context` overrides for cache-enabled methods that were excluded from the list. Review custom resolvers for tenant-dependent resolution, as these previously defaulted to context scope.
- b21bba5: HTTP requests now have a response size limit and a timeout, so a malicious server can't exhaust memory or keep a request open. The agent wraps `agentDependencies.fetch` with the new `fetchLimits` agent config, which defaults to 10 MiB and 30 seconds. This also covers requests that libraries make with it, such as OpenID4VC and mdoc requests. A response over the limit is aborted and its request fails.
  
  These options override `maxResponseBytes` for specific requests:
  
  - `maxTypeMetadataBytes` on `SdJwtVcModule` for type metadata.
  - `maxStatusListBytes` on the new `TokenStatusListModule` config for status lists of Token Status Lists, SD-JWT VCs and mdocs.
  - `maxDidDocumentBytes` on `WebDidResolver`.
  - `maxResourceBytes` on `WebVhDidResolver`.
  - `maxResponseBytes` on `DidCommHttpOutboundTransport`.
  - `maxInvitationBytes` on `DidCommModule` for short URL invitations.
  
  The download stops at the limit when the `fetch` in the agent dependencies exposes the response body as a stream. On React Native, recent Expo versions use `expo/fetch` as the global fetch, which supports this. React Native's built-in fetch doesn't: it only returns a response after the whole body is downloaded. A response over the limit then still fails, but it doesn't protect memory. We recommend `expo/fetch`, or another fetch implementation that supports streaming.
  
  When `DidCommWsInboundTransport` creates the server from `port`, it now limits received messages to 5 MiB, the same as `DidCommHttpInboundTransport`. Before, the limit was 100 MiB, the default of `ws`. A larger message now closes the socket. Agents that receive larger messages, for example a mediator receiving `forward` messages with large attachments, can raise the limit with the new `maxPayloadBytes` option. When you pass your own `server`, set `maxPayload` on it yourself.
- 0a8066d: `agent.sdJwtVc.present` only takes a decoded `SdJwtVc`, no longer a compact string. Decode one with `agent.sdJwtVc.fromCompact`. A KB-JWT for a credential bound to a jwk needs the `kmsKeyId` of the holder key on that `SdJwtVc`, and `SdJwtVcRecord.fromSdJwtVc` throws for such a credential without it. Before, Credo fell back to the legacy key id, so an issuer could bind a credential to another key of the holder that is stored under its legacy key id. Credentials received through the OpenID4VCI holder have the `kmsKeyId` set, and records stored before `kmsKeyId` existed still use the legacy key id.
- d865973: The `x5c` of the `issuer` of a decoded SD-JWT VC now holds the encoded certificates from the header, instead of `X509Certificate` instances. Decoding no longer parses the certificates, so an invalid certificate is reported when the SD-JWT VC is verified. Parse them with `agent.x509.parseCertificate` when needed. The trusted issuer callbacks also get the parsed chain as `signer.certificateChain`.
  
  `SdJwtVcService.applyDisclosuresForPayload` and `SdJwtVcService.applyDisclosuresForPaths` are removed.
- d865973: The `compactSdJwtVc` option of `agent.sdJwtVc.verify` is renamed to `sdJwtVc`. Like `agent.sdJwtVc.present`, it takes the compact SD-JWT VC or an SD-JWT VC that was already decoded with `fromCompact`, which is then not decoded again. The OpenID4VP verifier uses this for the presentations it verifies.
- 0b7ba8d: SD-JWT VCs signed with an X.509 certificate no longer require the `iss` claim to be an HTTPS URI that matches a SAN URI or SAN DNS name in the leaf certificate, for both signing and verifying. The SD-JWT VC draft dropped these requirements.
  
  Do not rely on the `iss` value for any means of trust when verifying an SD-JWT VC signed with an X509 certificate.
- 8178149: Validate canonical multibase proof values and strict varint/multihash encodings. SHA-1 multihash encoding is no longer supported.
- 194cf1e: Make published TypeScript declarations resolvable without development dependencies. Move `@types/events` to dependencies in `@credo-ts/core`, and `@types/node` and `@types/ws` to dependencies in `@credo-ts/node`. Replace non-portable and self-referential imports in core, and use `AgentDependencies` for the WebSocket type in `@credo-ts/didcomm` instead of importing from undeclared `ws`.
- ac3b95b: JSON-LD credentials now use the upstream `jsonld`, `jsonld-signatures` and `@digitalbazaar/vc` libraries instead of the `@digitalcredentials` forks. React Native no longer needs `expo-crypto`. `@credo-ts/react-native` adds `crypto.subtle.digest` when it is missing, and the runtime must provide `TextEncoder`. Hermes provides it from React Native 0.74, which is now the minimum supported version.
  
  Some things behave differently:
  
  - Expiration and issuance dates of JSON-LD credentials are now checked with the `validitySkewSeconds` agent config (30 seconds by default). Before, no clock skew was allowed.
  - The `vcJs` validation result no longer contains a `log` property, and its `credentialResults` no longer contain the `credential`.
- cbfe06b: Remove the deprecated `documentLoader` option of the `W3cCredentialsModule`, and the `W3cCredentialsModuleConfig`. The `JsonLdModule` is now a default module. Configure the document loader on it instead:
  
  ```ts
  const agent = new Agent({
    modules: {
      jsonLd: new JsonLdModule({ documentLoader }),
    },
  })
  ```
- 94faeed: Signing a W3C VCDM 2.0 JWT or SD-JWT presentation now picks the signer with the same rules the verifier checks. The signer DID is the `holder`, else the shared `credentialSubject.id`, else the `cnf.kid` DID, and it must be the `holder`, a `credentialSubject.id` of every credential that has one, and the DID of every `cnf.kid`. The key is the `cnf` key, else the single local `authentication` key, and must be a local `authentication` key of that DID. Signing now throws a clear error when these can't all be met, instead of signing a presentation the verifier rejects. The presentation `kid` is now always an absolute DID URL. A credential bound only with `cnf.jwk` now needs a `holder` or `credentialSubject.id` DID to be presented. Verifying a presentation now also requires the DID of a credential's `cnf.kid` to be the DID that signed the presentation.
- dbbef02: W3C v2 JWT and SD-JWT presentations now include `iat` and the `undefined-terms/v2` context. W3C v2 SD-JWT credentials can no longer make `issuer`, `validFrom` or `validUntil` selectively disclosable, so an issuer disclosure frame that does now throws.
- d865973: `X509Service.validateCertificateChain` now parses each certificate once and verifies each signature in the chain once. It used to parse the chain and the trusted certificates about five times, and to verify each signature twice. The `certificateChain` and `trustedCertificates` options also accept `X509Certificate` instances, which are used as they are and returned in the validated chain.
  
  When a certificate can not be parsed because its key type is not supported, the error message is now `Error during parsing of x509 certificate`, as for other parsing errors.
  
  The chain is no longer built by searching for issuers. Every certificate in `certificateChain` must be issued by the next one, and only trusted certificates are used to complete the chain. A chain that breaks this is rejected with `Certificate: '<subject>' is not issued by the next certificate in the chain: '<subject>'`.
  
  The `trustedCertificates` option of `validateCertificateChain` is now required. Without it, a chain that ended in any self-signed root was accepted, also when that root was not trusted. Pass the certificates you trust. A chain is rejected with `No trusted certificate was found while validating the X.509 chain` when none of them is part of it.
  
  The `certificate` option of `validateCertificateChain` is removed. It had to be the first certificate of `certificateChain`, which is the certificate that is validated.
  
  When several trusted certificates can complete the chain, one that is valid on the verification date is now used before an expired one. A trusted root that was renewed with the same name and key no longer fails the chain when the expired root comes first in `trustedCertificates`.
  
  A certificate whose authority key identifier names its issuer by issuer name and serial number, without a key identifier, is now accepted when the issuer has a subject alternative name. Before, chain validation failed with an error.
  
  With `allowNonRootTrustedCertificate: false`, a chain that ends in a trusted self-signed root is now accepted. Before, it was rejected as if the root was a trusted non-root certificate.
- e2be602: Concurrent revocation checks that need the same CRL now share one download and parse.
  
  After 3 failed downloads in a row with the same timeout and size limit, a CRL distribution point is treated as unavailable for 10 seconds, so checks don't each wait for the timeout. After that, one download is tried again. Set the period with `crlUnavailableCacheExpirySeconds`, or 0 to disable it.
- d865973: The X.509 module now keeps parsed certificates in memory and reuses them, so a certificate that is seen on every request (an issuer chain in an `x5c` header, a trusted certificate passed as PEM) is parsed once. This applies to `agent.x509.parseCertificate` and `agent.x509.validateCertificateChain`, which now also accept a certificate as DER bytes. Every call still returns a new instance with its own `publicJwk`. A certificate is only reused for the exact same encoding and parse options.
  
  Every agent has its own cache with the 250 most recently used certificates of up to 12 KB. Change the limit with the `parsedCertificateCacheLimit` option of the X.509 module, where 0 parses every certificate again.
  
  Credo now parses certificates through the service where it has an agent context. `extractX509CertificatesFromJwt` therefore takes the `agentContext` as its first argument. The new `parseX5c` parses the certificates of an `x5c` header the same way.
  
  `X509Certificate` has the new `clone`, `basicConstraints`, `extensions`, `isPossiblyIssuedBy` and `verifySignature` members. The unused `X509Certificate.privateKey` is removed. `X509Certificate.rawCertificate` and the dates in `X509Certificate.data` are now copies.
- d865973: Trusted certificates can now be passed as `X509Certificate` instances everywhere a base64 or PEM string was accepted: the `getTrustedIssuersForVerification` and `getTrustedCertificatesForVerification` callbacks (`issuance` and `status`), and the `trustedCertificates` options of the SD-JWT VC, mdoc, JWS and OpenID4VC APIs. An instance is used as it is, so it is not parsed again on every verification.
  
  `X509ModuleConfig.trustedCertificates` now returns the `X509Certificate` instances instead of PEM strings. Use `certificate.toString('pem')` to get the PEM string.

### Patch Changes

- c2bb4d5: Validate JSON-LD credential signing readiness before accepting a proposal or creating a direct or negotiated offer. The preflight checks that the issuer verification method belongs to a DID created by the agent and is compatible with the requested proof type. This requires a created DID record and a resolvable issuer DID document earlier in the exchange, at offer creation or proposal acceptance, rather than waiting until request acceptance. For example, a `did:web` issuer is now resolved at offer time. Capability failures use the typed `W3cJsonLdCredentialSigningNotSupportedError`, allowing callers to choose a negotiation or rejection flow. Signing-time checks also use this error for the same capability failures. When a created DID or verification method cannot be found, the typed error wraps the original error as its cause.
- 0b9531a: Added Aries RFC 881 (vc+sd-jwt) format handler
  
  `@credo-ts/core` now exports `validateW3cV2SdJwtDisclosureFrame` and `NON_DISCLOSEABLE_FIELDS`, so that
  a disclosure frame can be validated before it is used to sign a credential.
  
  The `didcomm_signed_attachment` binding method is now implemented by a helper shared with the data
  integrity format. As a result the data integrity format also accepts a binding proof whose attachment
  payload is base64url encoded, in addition to base64. Signed attachments are still produced as base64,
  so this only widens what is accepted from other agents.
- c452dfc: `RedisCache` and `SingleContextStorageLruCache` no longer throw when the cache can't be reached. `get` returns `null` and `set` does nothing, and both log a warning. `remove` does nothing and logs an error, as the entry can be served outdated until it expires. This keeps the agent working from storage during a cache outage. Before, deleting a cached record, or updating or deactivating a DID, failed. A custom `Cache` should not throw either, as a cache is optional and must not fail the flow that uses it.
- a75afb3: A cache can implement `shutdown`, which the agent calls when it shuts down. The Redis cache closes the client it created then. A client passed in stays open, as it belongs to the app.
- a75afb3: With `useCachedStorageService`, updating a record now removes it from the cache instead of writing the new version, so two updates that reach the cache out of order can no longer leave the older version in it. Deleting a record now removes it from the cache after deleting it from storage, instead of before.
- 620afe7: With `useCachedStorageService` enabled, `Repository.updateByIdWithLock` now uses the lock of the storage service. It used to fall back to a separate read and update.
- 2c4e3a2: `CachedStorageService` now writes a record to the cache only after the underlying storage has saved or updated it. Before, a save or update that failed in storage (for example with a `RecordDuplicateError`) left the unsaved record in the cache, and a later `getById` returned a record that did not exist in storage.
- 0693029: Cheqd is no longer distributed from this repository. Install `@credo-ts/cheqd` from `credo-ts-ext`.
- ee69f9d: Update `@sd-jwt/*` to `^0.23.1`. SD-JWT VC type metadata that describes a different `vct` than the one it was resolved for is now rejected.
- 8abea64: Update `@sd-jwt/*` to `^0.22.0` and `@owf/*` to `^0.4.2` (`@owf/mdoc` to `^0.8.2`).
  
  - The error of a failed SD-JWT VC verification now carries a `code` (e.g. `JWT_EXPIRED`, `JWT_NOT_YET_VALID`, `INVALID_JWT_SIGNATURE`, `STATUS_INVALID`) and, for time and status checks, `details`. A failed `iat`, `nbf` or `exp` check is reported as a `JwtTimeClaimException`, a subclass of `SDJWTException`, whose `details` include the allowed clock skew.
  - The `typ` header of a status list JWT is now checked by `@sd-jwt/sd-jwt-vc`, so Credo's own check is removed. A status list JWT whose `typ` is not `statuslist+jwt` is still rejected, now with an `SLException` (`The typ header '<typ>' must be equal to 'statuslist+jwt'`) instead of an `SdJwtVcError`.
- 3564660: Several crypto fixes:
  
  - `JwsService` now rejects a JWS with a `crit` or `b64` protected header parameter. It supports neither, and before it ignored them.
  - `CredoWebCrypto.getRandomValues` now fills the array it's given. Before, it returned a new array and left the argument untouched.
  - `KeyManagementApi.getPublicKey` now returns the key from the provided `backend`. Before, it only checked the key existed there and then returned the key from the first backend that had one.
  - `areObjectsEqual` no longer treats an array and an object with the same entries as equal, or arrays of different length as equal.
- 8a6af0b: Validate public-key payload lengths and compressed EC encodings inside fromMulticodec, including direct decoder calls. Existing multicodec prefix fields, valid fingerprints, and general public-key imports remain unchanged.
- 7a1a5c9: Consolidate Ed25519 linked data proof suite contexts to use the bundled JSON-LD context registry and shared VC context URL constants. This removes duplicate suite-local Ed25519 context documents/constants, flattens the Ed25519 signature suite files into the main signature suites folder, and fixes bundled context document loading for URLs with fragments.
- 33d3f53: Added a `customStatusListFetcher` option to the SD-JWT VC module. It replaces the HTTP GET with which the agent fetches the status list JWT that the `status.status_list.uri` claim of a presented SD-JWT VC references, in the same way `customTypeMetadataResolver` replaces the fetch of Type Metadata. The option receives the `uri` and a `defaultFetcher`, so a verifier can apply a network policy to the fetch (HTTPS only, no redirects, an address allowlist, a response size bound) or serve the status list JWT from a cache, and fall back to the default fetch where it wants to.
  
  `@credo-ts/core` now exports `SdJwtVcModuleConfig`, `SdJwtVcModuleConfigOptions`, and the types of the `customStatusListFetcher` and `customTypeMetadataResolver` options.
  
  The agent now also rejects a status list JWT whose JOSE header `typ` is not `statuslist+jwt`, as Token Status List requires of a relying party. This check runs before the signature of the status list JWT is verified, whichever fetcher returned it.
- 6849789: Creating or verifying a Data Integrity proof for a document with a circular reference now fails with a `PROOF_TRANSFORMATION_ERROR`. Before, creating a proof threw a `RangeError` and verifying returned a generic verification error. The JCS input check of `eddsa-jcs-2022` also no longer reports a class instance that is used in two places in a document as a circular reference.
- 93907de: DCQL now only reports cryptographic holder binding for credentials that are bound to a key or to their subject, so presentations of credentials without holder binding are rejected unless the credential query sets `require_cryptographic_holder_binding: false`. Wallets no longer offer such credentials for queries that require holder binding. The Credo OpenID4VP verifier still rejects queries that set `require_cryptographic_holder_binding: false`, so it can't accept credentials without holder binding yet. This only applies to other verifiers and to the wallet side.
- f3d537a: Fix DCQL LDP credential retrieval to filter expanded types using `ldp_vc` queries instead of `jwt_vc_json` queries.
- 2485e36: The agent now logs a warning when it uses the default cache. The default cache will change from the `SingleContextStorageLruCache` to the `InMemoryLruCache` in a future version. To keep using the `SingleContextStorageLruCache`, register the `CacheModule` with it explicitly.
  
  ```ts
  new Agent({
    modules: {
      cache: new CacheModule({ cache: new SingleContextStorageLruCache({ limit: 500 }) }),
    },
  })
  ```
- 51bd389: Default agent modules can now be configured by passing their config options instead of a module instance. Module instances still work. Other modules must still be passed as a module instance.
  
  ```ts
  const agent = new Agent({
    dependencies: agentDependencies,
    modules: {
      dids: { resolvers: [new WebDidResolver()] },
      x509: { trustedCertificates: [certificate] },
      askar: new AskarModule({ askar, store }),
    },
  })
  ```
- 9eadcb8: `DidDocument.getRecipientKeysWithVerificationMethod` and `DidDocument.recipientKeys` now return each key once. Before, a key was returned once per DIDComm service that referenced it, and once per verification method that carried it, so the `recipientKeyFingerprints` tag of a `DidRecord` contained duplicate fingerprints. With `mapX25519ToEd25519`, an X25519 key whose Ed25519 counterpart is also a recipient key is returned once as well.
- 1ee57f6: DID resolution now returns an `invalidDidDocument` error when the id of the resolved DID document does not match the resolved DID.
- 92f08a0: Add the experimental `dc+sd-jwt` credential format for issue-credential v2 (Aries RFC 0884). `DidCommSdJwtVcCredentialFormatService` offers and issues IETF SD-JWT VCs, can bind them to the key that signed the holder's binding proof and stores them as an `SdJwtVcRecord`.
  
  The signed attachment of the `didcomm_signed_attachment` binding method now writes `data.base64` as unpadded base64url, for every format that uses it (RFC 0809, RFC 0881 and RFC 0884). Credo reads both padded and unpadded data.
  
  `SdJwtVcService` now resolves a holder `cnf.kid` in the `authentication` relationship too, when signing and verifying an SD-JWT VC. `SdJwtVcApi.fetchTypeMetadata` also takes a `vct` with an optional `vct#integrity`, to fetch Type Metadata without an SD-JWT VC.
- 3985e5b: Add DIDComm v2 ([DIDComm Messaging v2.1](https://identity.foundation/didcomm-messaging/spec/v2.1/)) next to DIDComm v1. Support for v2 is opt-in: `didcommVersions` defaults to `['v1']`, and an agent without v2 rejects v2 envelopes and keeps its v1 behaviour. An agent with both versions talks v1 and v2 at the same time. The version of a connection is stored on the connection record, so existing v1 connections keep working and new connections use the version of the invitation they come from. The public API has no breaking changes: all v2 additions are new types, members, options or overloads next to the existing ones.
  
  ```ts
  const agent = new Agent({
    modules: {
      didcomm: new DidCommModule({
        didcommVersions: ['v1', 'v2'],
        // optional, these are the defaults
        v2KeyAgreementCurve: 'X25519', // or 'P-256' | 'P-384'
        v2DefaultAuthcryptContentEncryption: 'A256CBC-HS512',
        v2DefaultAnoncryptContentEncryption: 'A256CBC-HS512', // or 'A256GCM' | 'XC20P'
        peerDidNumAlgoForV2OOB: PeerDidNumAlgo.ShortFormAndLongForm, // did:peer:4
        basicMessages: { protocols: ['v1', 'v2'] },
      }),
      connections: new DidCommConnectionsModule({ autoCreateConnectionOnFirstMessage: true }),
      mediationRecipient: new DidCommMediationRecipientModule({ mediationProtocolVersions: ['v1', 'v2'] }),
      mediator: new DidCommMediatorModule({ mediationProtocolVersions: ['v1', 'v2'] }),
    },
  })
  
  const { outOfBandInvitation } = await agent.didcomm.oob.createInvitation({ didCommVersion: 'v2' })
  ```
  
  `@credo-ts/didcomm`:
  
  - Envelopes: `DidCommV2EnvelopeService` packs and unpacks authcrypt (`ECDH-1PU+A256KW` with `A256CBC-HS512`) and anoncrypt (`ECDH-ES+A256KW` with `A256CBC-HS512`, `A256GCM` or `XC20P`) JWEs in general JSON serialization with `apu`/`apv`, for X25519, P-256 and P-384 key agreement, and verifies signed messages (`application/didcomm-signed+json` with EdDSA, ES256 or ES256K), also when they are nested in an encrypted message. The `DidCommEnvelope` interface with `DidCommV1Envelope`, `DidCommV2Envelope` and the `DidCommEnvelopeRegistry` picks the version per message: the version of the inbound session, else the version of the connection, else v1. Outbound messages are always authcrypt, except forwards, which are anoncrypt. Credo's X25519 keys are independent keys and are no longer derived from Ed25519 keys.
  - Message handling: v2 plaintext messages are converted to the v1 shape (`@id`, `@type`, `~thread`, `~attach`, `~timing`, `~transport`) before they reach the handlers, and back when they are sent, so protocol implementations are version-agnostic. Message classes can shape their own v2 headers and body. Inbound v2 messages are matched to a connection by the `to`/`from` DID pair, then by `theirDid`, by keys, or by a `from_prior` issuer or a verified `alsoKnownAs` alias. Replies over a transport session use the version of the inbound message. Problem reports use report-problem/2.0 on v2 connections. Message ids and `pthid` accept 1 to 64 characters including `~`.
  - Connections and out-of-band: out-of-band 2.0 invitations (`DidCommOutOfBandInvitationV2`, `_oob` URL parameter, attachments). `createInvitation` takes `didCommVersion`, `peerDidNumAlgoForV2OOB` and `ourDid`; `receiveImplicitInvitation` takes `didCommVersion` and detects it from the DID document when omitted. v2 connections have no handshake (`DidCommHandshakeProtocol.None`): accepting the invitation creates a completed connection and the first message carries the invitation id as `pthid`. With `autoCreateConnectionOnFirstMessage` a first v2 message opens a connection, bound to the invitation named by `pthid` or to an implicit invitation (one of our public DIDs). Connection reuse works through `pthid` (`reuseForOutOfBandInvitation`). `DidCommConnectionRecord.didcommVersion` (`'v1' | 'v2'`) is also a queryable tag. DID rotation with `from_prior` and hangup (`connections.rotate()`, `connections.hangup()`) work on v2 connections.
  - Protocols over v2: Trust Ping 2.0, Basic Message 2.0 (`basicMessages: { protocols }`), Discover Features 2.0, Routing 2.0 (`forward`), Coordinate Mediation 2.0, Message Pickup 4.0 (`PickUpV4` and `PickUpV4LiveMode` strategies), Report Problem 2.0 and the empty message. Connection request and response (DID Exchange) stay v1. Out of Band 2.0, Message Pickup 4.0 and `empty/1.0` are registered and advertised in discover-features only when v2 is enabled.
  - Mediation: Coordinate Mediation 2.0 on both sides (mediate-request/grant/deny, keylist-update, keylist-query with pagination, `routing_did` in the grant). `mediationProtocolVersions` defaults to `['v1']` on the recipient and mediator modules. The mediator publishes a routing DID (`mediatorRoutingDid`, or a did:peer:2 built from its routing record) and adds an X25519 routing key to its routing record when v2 is enabled. The pickup strategy follows the mediation version (4.0 on CM 2.0, 2.0 on CM 1.0). v1 peers reach a recipient behind a CM 2.0 mediator: a `did-communication` service whose endpoint is a routing DID is expanded to the mediator endpoint and its routing keys. `DidCommRouting` gains the optional `keyAgreementKey` and `routingDid`. `DidCommMediationRecord` gains `routingDid`, `recipientDids` and `protocolVersion`. `notifyKeylistUpdate` has a new overload `(mediationRecord, recipientKeyOrDid, action?)`.
  - `DidCommInboundMessageContext` gains the optional `recipientDid`, `senderKeyAgreementKey` and `recipientKeyAgreementKey`; `senderKey` and `recipientKey` stay Ed25519 keys. `DidCommMessagePickupModule` defaults `protocols` to v1, v2 and v4; v4 is skipped when v2 is not enabled. `DidCommMessageSender` and `DidCommMessageReceiver` take the `DidCommEnvelopeRegistry` in their constructors.
  
  Behaviour changes for agents that do not enable v2: the recipient-key fingerprints of a DID document that advertises a `DIDCommMessaging` service include its `keyAgreement` keys (stored records keep their tags until they are saved again), a v1 forward is also matched by the recipient DID, a `did-communication` service with a DID endpoint is expanded, and HTTP inbound content types are matched case-insensitively and without parameters. When v2 is enabled, `oob.createInvitation()` without v1-only options (`handshakeProtocols`, `messages`, `appendedAttachments`, `routing`) creates a v2 invitation; pass `didCommVersion: 'v1'` to keep v1.
  
  `@credo-ts/core`:
  
  - `DidDocument` gains `didCommV2Services`, `allDidCommRecipientKeys` (the v1 recipient keys plus the `keyAgreement` keys of a document with a v2 service) and `getKeyAgreementRecipientKeysWithVerificationMethod()`. `didCommServices`, `recipientKeys` and `getRecipientKeysWithVerificationMethod()` keep their v1 content.
  - `DidRecord.recipientKeyFingerprints` and the `recipientKeyFingerprints` tag of created DIDs are built from `allDidCommRecipientKeys`, so a DID with a v2 service is also found by its `keyAgreement` keys.
  - `utils.uuidFromName`, `didToNumAlgo2DidDocument`, `didToNumAlgo4DidDocument`, `areEquivalentDidPeer4Forms`, `getDidPeer4ShortFormForEquivalence`, `isShortFormDidPeer4` and `getAlternativeDidsForNumAlgo4Did` are exported. `PublicJwk.is()` accepts up to four types.
  
  `@credo-ts/node`:
  
  - `DidCommHttpInboundTransport` accepts `application/didcomm-encrypted+json` and `application/didcomm-signed+json` when v2 is enabled, and answers with the v2 media type when the reply is a v2 envelope.
  
  Askar and in-memory storage need no migration, all new record fields are optional. Drizzle storage needs the `didcomm` bundle migrations, see the `@credo-ts/drizzle-storage` changelog.
- 77fe670: The drizzle record adapters now map records to columns using the record's `encodingSchema`, instead of a hand-written mapping per record. A column with the name of a record property stores the encoded property, other columns store the tag with that name, and the remaining tags are stored in `customTags`. `getValues` and `toRecord` are no longer abstract in `BaseDrizzleRecordAdapter`, so custom adapters that implement them keep working. Records without an `encodingSchema` still need to implement them. Adapters that use the default mapping are validated when the `DrizzleStorageModule` is created: the record must define an `encodingSchema`, every record property must have a column, and the sqlite and postgres tables must have the same columns. Adapters that implement `getValues` and `toRecord` themselves are not validated. See the README for how to write adapters.
  
  This fixes several issues with records stored using drizzle:
  
  - OpenID4VC issuance sessions with holder binding keys in `transactions` could not be loaded, as the keys were not stored as JWKs. Sessions that were stored this way can be loaded again.
  - The `openId4VciVersion` of issuance sessions and the `openId4VpVersion` of verification sessions were not stored. The new `0009_add_openid4vc_versions` migration of the `openid4vc` bundle adds the columns, and restores the `openId4VpVersion` of existing verification sessions from their tags. Run the migrations after upgrading. Issuance sessions without a version now return a batch credential response in the format of the credential request: the v1 format for a request with `credential_configuration_id`, the draft 11-14 format otherwise.
  - AnonCreds credential definition private, key correctness proof and revocation registry definition records lost their `credentialDefinitionId` when loaded.
  - Custom tags of SD-JWT VC records were not restored when loaded.
  - Clearing an optional property (for example `errorMessage`) was not persisted on update.
  
  `AnonCredsLinkSecretRecord` and `AnonCredsRevocationRegistryDefinitionPrivateRecord` now set `createdAt` when they are created.
  
  `getRecordPropertyNames` is added to `@credo-ts/core`, to get the property names of a record that defines its `encodingSchema` with `createRecordEncodingSchema`. It also works for schemas from a different zod instance.
- 6849789: Added the `ecdsa-jcs-2019` Data Integrity cryptosuite from VC Data Integrity ECDSA Cryptosuites v1.0, for P-256 and P-384 keys. The `W3cDataIntegrityModule` registers it by default next to `eddsa-jcs-2022`, so Data Integrity proofs can now be created and verified with P-256 and P-384 keys. Issuing a VC Data Model 2.0 credential with the DIDComm Data Integrity credential format (RFC 0809) now works with a P-256 or P-384 issuer key, and selects `ecdsa-jcs-2019` when no cryptosuite is given. Ed25519 keys still use `eddsa-jcs-2022`.
- 6849789: The `eddsa-jcs-2022` cryptosuite now shares its proof processing with `ecdsa-jcs-2019`. As a result, `eddsa-jcs-2022`:
  
  - verifies documents whose `@context` contains an inline context object, which it used to reject. The `@context` entries of the document and the proof are now compared by value.
  - fails before calling the KMS, with an error that names the supported key type, for verification methods that are not Ed25519 keys. The KMS rejected these keys before.
  - returns `verified: false` for a signature that is not 64 bytes, without calling the KMS.
- 820d809: Signing a JWS and decrypting an OpenID4VP authorization response each read the key from the key management service one time less. `JwsService` passes the backend that holds the key to `sign`, so the key is not looked up a second time to find its backend, and the OpenID4VC JWE decrypt callback no longer reads the public key back after decrypting.
  
  When a single key management backend supports an operation, `sign`, `verify`, `encrypt` and `decrypt` no longer read the public key first to find the backend of the key. The backend reports a missing key itself.
  
  The operation passed to `isOperationSupported` for `sign`, `verify`, `encrypt` and `decrypt` now has the `keyId` of the key it runs with. A backend that knows the key is not its own can return `false`, which leaves a single backend and skips the lookup.
- c452dfc: `Repository.findSingleByQuery` with a `cacheKey` returned a stale record after the record was updated, until the cache entry expired. It now reads the record through the cached storage service, which updates keep fresh. It also only uses the cache for records that allow caching.
- 5cb5e46: Fix `replaceError` to include the full `error.cause` chain in log output. Previously, `cause` was always dropped because it is non-enumerable on both `CredoError` and the built-in `Error` class. The new implementation walks the cause chain inside the replacer, tracking visited errors in a local `Set` to replace circular references with `'[Circular]'` instead of throwing a `RangeError`.
- 3354c95: `getDomainFromUrl` now parses the URL with `URL` and throws for URLs that contain a username or password. Before, `https://good.example:x@evil.example` returned `good.example`. The domain is used to match an OpenID4VP response URL against the SAN DNS names of an x5c certificate.
- e243cc9: Hedera is no longer distributed from this repository. Install `@credo-ts/hedera` from `credo-ts-ext`.
- a362176: Updated the identity common dependencies: `@openid4vc/*` to 0.9.2, `@owf/cose` and `@owf/token-status-list` to 0.7.0, `@owf/mdoc` to 0.9.3 and `@sd-jwt/*` to 0.24.2.
- 4500aca: Indy-VDR is no longer distributed from this repository. Install `@credo-ts/indy-vdr` from `credo-ts-ext`.
- 165329c: `JweService.decryptJwe` rejects a JWE whose `epk` has a different key type or curve than the recipient public key before calling the KMS. A failed JWE decryption in OpenID4VC is logged as a warning instead of an error, as it is mostly caused by the sender.
- 4c2f93b: Added a `JweService` next to the `JwsService`. It creates compact and general JSON JWEs with `ECDH-ES`, `ECDH-ES+A128KW`/`A192KW`/`A256KW` and `ECDH-1PU+A256KW`, and sets `alg`, `enc`, `apu`, `apv` and `epk` in the protected header from the same values the KMS uses for key derivation. Decryption parses compact or general JSON JWEs, uses the received protected header as AAD and selects the recipient by `kid`.
  
  The OpenID4VC JWE encrypt and decrypt callbacks now use the `JweService`.
- 82a2e7c: Fixed parsing a W3C JWT VC that keeps `issuanceDate`/`expirationDate` in the `vc` body with sub-second precision. The consistency check now compares `nbf`/`exp` with the `vc` dates at whole-second precision on both sides, so millisecond dates (as produced by `Date#toISOString()`) and fractional `nbf`/`exp` (allowed by RFC 7519) are both accepted.
- 1de1ead: `createKey` and `createKeyForSignatureAlgorithm` of the KMS accept `backendOptions` together with `backend`, which are passed to that backend.
  
  The `secureEnvironment` backend now requires `@animo-id/expo-secure-environment` 0.3, and takes its `generateKeypair` options as `backendOptions`.
  
  `SecureEnvironmentKeyManagementService.withUserAuthentication(agentContext, callback, options)`: signatures of that agent context in the callback ask the user to authenticate at most once, for the first key that requires it (iOS). `keyIds` limits it to the given keys, other keys ask for every signature as before.
  
  ```ts
  const secureEnvironment = new SecureEnvironmentKeyManagementService({
    prompt: () => ({ title: t('Sign with your wallet') }),
  })
  // modules: { kms: new KeyManagementModule({ backends: [new AskarKeyManagementService(), secureEnvironment] }) }
  
  await agent.kms.createKey({
    type: { kty: 'EC', crv: 'P-256' },
    backend: 'secureEnvironment',
    backendOptions: {
      userAuthentication: { methods: ['biometric', 'deviceCredential'] },
      minimumKeyStorage: 'trustedEnvironment',
    },
  })
  
  await secureEnvironment.withUserAuthentication(agent.context, () => presentCredentials(), {
    keyIds: credentialKeyIds,
    prompt: { title: t('Share 2 credentials') },
  })
  ```
- 716cb84: `KeyManagementApi` now picks the backend that holds the key for `encrypt`, `decrypt` and `verify` when no `backend` is given, like `sign` already did. Before, these always used the default backend, so a key that lived in another backend was not found.
- 56734e3: The OpenID4VP verifier and the OpenID4VCI issuer now advertise the signature algorithms the agent can verify, not the ones it can sign with. Before, a backend that couldn't sign with an algorithm such as `PS256` removed it from `vp_formats_supported`, `proof_signing_alg_values_supported` and `dpop_signing_alg_values_supported`, even though the agent could still verify it. `supportedJwaSignatureAlgorithms` takes a new `operation` option for this.
- 82a6efd: Update the TypeScript development dependency to TypeScript 7 (`typescript@^7.0.2`, installed as `@typescript/native`) for type checking. The `typescript` package is now an alias of `@typescript/typescript6@^6.0.2`, so tools that use the TypeScript compiler API, such as `tsdown` when generating declaration files, keep working.
  
  This has no effect on runtime behaviour. `getPublicJwkFromDid` in `@credo-ts/openid4vc` now declares its `Promise<PublicJwk>` return type, which is the type it already returned.
- 667c462: Verifying a JSON-LD (`ldp_vc`) credential now fails when the issuer is not a DID, such as an `https` URL. Before, these credentials skipped the trusted issuer check. All other credential formats already required a DID or X.509 issuer.
- 9303c90: Fixed a regression since 0.7.1 where an `ldp_vc` or `ldp_vp` could not be signed with an `Ed25519VerificationKey2020` method. Each Ed25519 suite only accepts its own verification method type, but OpenID4VCI issuance, DCQL and Presentation Exchange still chose the suite by key type and picked `Ed25519Signature2018`. They now choose by verification method type, using the new `SignatureSuiteRegistry.getAllByVerificationMethod`.
  
  `proofType` is now optional when signing a JSON-LD credential. When it is omitted, the first suite that supports the verification method type is used, so callers no longer have to look up the verification method separately before signing. OpenID4VCI `ldp_vc` issuance relies on this, so the issuer method is looked up under `assertionMethod`, as signing does, and issuer keys listed only under `assertionMethod` now work. Failures still throw `W3cJsonLdCredentialSigningNotSupportedError`. The OpenID4VCI holder now also requests an `ldp_vc` with `EdDSA` when the issuer only supports `Ed25519Signature2020`.
- 87e9c1a: Verifying a JSON-LD (`ldp_vp`) presentation now only counts the presentation proofs that verify when it checks that the holder controls the `credentialSubject` of each credential. A proof set passes when one of its proofs verifies, so a second proof that didn't verify could authenticate a subject the presenter doesn't control.
- 87e9c1a: Verifying a JSON-LD (`ldp_vp`) presentation now reads the `credentialSubject` ids from the expanded credential when it checks that the holder controls the subject. Before, only the literal `id` property was read, so a credential whose subject id was rewritten to `@id` or another alias of `@id` was accepted as a bearer credential, presented by anyone.
- d865973: Replaced the unmaintained `lru_map` dependency with `lru-cache`. The new `LruCache` class wraps it, and `InMemoryLruCache` and `SingleContextStorageLruCache` use that class. The `limit` of these caches must now be 0 or a positive integer, where 0 keeps nothing. A limit of `Infinity` was accepted before and now throws.
- 620afe7: Verifying an mdoc DC API response now re-checks the verification session under a record lock before it moves to `ResponseVerified`. Before, two concurrent responses for the same session could both verify. A response for a session that already received one throws the new `MdocVerificationSessionFinishedError` and leaves the session unchanged. This needs storage with record locking, such as Postgres.
- 4c4bcba: Fix `Mdoc.verify` ignoring the agent's `validitySkewSeconds` when checking the mdoc validity. It now uses the configured skew, like `MdocDeviceResponse.verify`, instead of the 30 second default of `@owf/mdoc`.
- cf46149: `Repository.updateByIdWithLock` now stores the record returned by the callback when the storage service has no lock, instead of the record it read. When two mediator instances create the routing record at the same time, the instance that loses now deletes the routing keys it created instead of leaving them in the KMS.
- 56516ee: `CredoError` and its subclasses are now native subclasses of `Error`, and the `make-error` dependency is removed. Engines and test runners now recognise a Credo error as an error (`Error.isError`, `util.types.isNativeError`), and Vitest compares the `message` in `toEqual` and `toThrow` on Node 24 and later. The observable behaviour is unchanged: `name` is the class name, `cause` is a non-enumerable read-only property, and `inspect()` returns the full cause chain.
- 333bfb7: Base64url encoding and decoding use the native `Uint8Array` base64 methods when the runtime has them (Node.js 25+ and recent browsers). This makes it 10-25x faster for payloads of 1KB and larger.
- 4fed115: Fix `SdJwtVcSignOptions.hashingAlgorithm` being ignored when issuing an SD-JWT VC.
  
  `sign()` rejected every value other than `sha-256` and then hardcoded `sha-256` as the hash algorithm of the `@sd-jwt` instance, so the option could only ever hold its documented default. The option is now passed through, meaning an issuer can produce a credential with e.g. `_sd_alg: "sha-512"` and SHA-512 disclosure digests, as allowed by SD-JWT VC. The option type now excludes `sha-1`, matching the W3C VC 2.0 SD-JWT sign options, since `_sd_alg` must name a hash algorithm that is considered secure, and this is now enforced at runtime as well (for both SD-JWT VCs and W3C VC 2.0 credentials/presentations secured with SD-JWT).
- aadabc9: Add `supportedJwaSignatureAlgorithms` to the `KeyManagementApi`, which excludes symmetric (HMAC) algorithms unless `includeSymmetricAlgorithms` is set. OpenID4VC and DIDComm now use it, so symmetric algorithms are no longer advertised in metadata such as `vp_formats_supported`, `proof_signing_alg_values_supported` and `algsSupported`.
- e930e66: Remove repeated work in OpenID4VC flows. The issuer verifies the `c_nonce` of a batch credential request once instead of once per proof. `MdocRecord` decodes its mdoc once instead of on every `firstCredential` and `getTags` call. The holder stores a received mdoc as the issuer sent it, instead of a re-encoded copy.
- ae0fe8e: fix(openid4vc): don't fail encrypted OpenID4VP response verification when the wallet sends a non-UTF-8 (binary) JARM `apu` header. The `apu` bytes are now kept as-is and only interpreted as a UTF-8 `tstr` where they are actually used: the ISO 18013-7 / OpenID4VP draft 18 mdoc session transcript.
- ee69f9d: The `openId4VpCredential` verification passed to `getTrustedIssuersForVerification` now includes `dcql`: the DCQL query and the id of the credential query the credential was presented for. Decide trust on the query, not on the credential's `vct`. A query also matches an SD-JWT VC whose type metadata extends a requested `vct`, and any issuer can publish such type metadata. When the verifier resolved that type metadata, the SD-JWT VC has it as `typeMetadata` and `typeMetadataChain`.
  
  ```ts
  const getTrustedIssuersForVerification: GetTrustedIssuersForVerification<VerificationSigner, OpenId4VcVerificationTypes> =
    async (agentContext, { verification }) => {
      if (verification.type === 'openId4VpCredential' && verification.dcql?.credentialQueryId === 'pid') {
        return { trustedIssuers: [{ method: 'x509', issuance: [pidIssuerCertificate] }] }
      }
  
      return undefined
    }
  ```
- 357a5da: Update `@owf/cose`, `@owf/token-status-list`, `@owf/mdoc` and `@sd-jwt/*` so they share one version of `@owf/cose`. With two versions, `updateTokenStatusList` could not read a CWT status list.
- 0814729: Add P-521 ES512 signature verification to the Askar wrapper using @noble/curves and support P-521 ECDSA verification in CredoWalletWebCrypto.
- 2e13dd1: `DidsApi` no longer imports `parseDid` from `@sphereon/ssi-types` and uses Credo's own `parseDid` instead. Parsing behaviour is unchanged. An invalid DID URL passed to `resolveVerificationMethodFromCreatedDidRecord` now throws a `CredoError` ("Error parsing did '…'") instead of a plain `Error('invalid did')`.
- fb99743: `didToNumAlgo2DidDocument` now creates the services of a `did:peer:2` DID document as instances of their typed service classes (`DidCommV1Service`, `IndyAgentService`, `DidCommV2Service` or `LegacyDidCommV2Service`) instead of the generic `DidDocumentService`. Before, the generic instances had no `priority`, so `DidDocument.didCommServices` sorted the services of a resolved `did:peer:2` on `undefined`, and `instanceof` checks on these services failed. The `priority` of a `did-communication` service now defaults to `0`, as it does for every other DID method.
- d93f2c5: `extractPresentationsWithDescriptorsFromSubmission` now only accepts a submission descriptor whose `path` resolves to one of the presentations. For JWT and JSON-LD presentations, `path_nested.path` must be `$.verifiableCredential[n]` (JSON-LD) or `$.vp.verifiableCredential[n]` (JWT), and the credential is taken from the credentials of the presentation. Other paths now throw an error. `DifPresentationExchangeService.validatePresentation` evaluates a presentation submission that is passed separately as external, so it checks the credential that `path_nested` points at.
- 526a989: feat: support node 26
- 4fc9f29: `PublicJwk.fromUnknown` copies an RSA jwk like it does other key types, so setting `keyId` no longer changes the jwk that was passed in.
- d086b7a: The default JSON-LD document loader now fetches remote documents with the agent's fetch, so the agent's `fetchLimits` and a custom fetch in the agent dependencies also apply to JSON-LD contexts. Set `maxDocumentBytes` on the `JsonLdModule` to override the size limit. The JSON-LD document loader and the SD-JWT VC status list fetcher now only fetch `https` urls, unless `allowInsecureHttpUrls` is enabled. The document loader also rejects a redirect to an url that isn't allowed. Errors for a failed status list fetch no longer include the response body.
  
  `JsonLdModuleConfig` now requires a `documentLoader` when you construct it directly. `JsonLdModule` still defaults to `defaultDocumentLoader`.
- c705815: Add `Repository.deleteByQuery` to delete all records that match a query and return how many were deleted. It uses the new optional `StorageService.deleteByQuery` when the storage service implements it, which Askar does with a single bulk delete. Other storage services fall back to finding the records and deleting them one by one. It emits one `RecordsDeletedByQuery` event with the record type, query and number of deleted records, and no `RecordDeleted` event per record.
  
  Deleting a tenant now deletes its tenant routing records with `deleteByQuery`, without loading them first.
- 620afe7: The `Repository.updateByIdWithLock` callback can now return `false` to skip the write. The method then returns `undefined`.
- 3354c95: Update `@sd-jwt/*` to `^0.24.3` and `@owf/*` to `^0.7.0` (`@owf/mdoc` to `^0.9.3`).
  
  - SD-JWT VC verification now rejects credentials where `iss`, `nbf`, `exp`, `cnf`, `vct`, `vct#integrity` or `status`, or one of their sub-claims, is selectively disclosable. The SD-JWT VC spec forbids this. Signing with a disclosure frame for a sub-claim of these claims now throws.
  - SD-JWT VC verification rejects an issuer-signed JWT or Key Binding JWT with a `crit` header.
  - mdoc verification accepts the fully-specified COSE algorithms of RFC 9864 (`ESP256`, `ESP384`, `ESP512`, `Ed25519` and `Ed448`), and rejects a signature whose key type or curve does not match its algorithm.
- 0523bd0: Fixed the status list signer check for a did issuer of an SD-JWT VC. A status list JWT whose `iss` is the trusted issuer did but whose `kid` is an absolute did url of another did is now rejected, the same way the `kid` of the credential itself is checked. Before, the agent verified the status list JWT with the key of that other did.
- 8a6af0b: Reject invalid public-key lengths and non-compressed EC representations when decoding multicodec fingerprints, including did:key and Multikey inputs. General public-key imports and existing DID Document representations remain unchanged.
- e37b36e: Log levels follow one rule: info is for lifecycle and administrative events, and anything logged per request or per message is debug.
  
  - The `Creating agent with config` log is written at debug for tenant agents. The root agent still logs it at info.
  - The DIDComm `Automatically sending ... with autoAccept` logs are written at debug instead of info.
  - OpenID4VC error responses with a status below 500 are logged at info instead of warn. A presentation that fails verification is logged at debug, since its reason is in the error response log.
  - Deleting a tenant, updating a tenant's storage and shutting down the agent are logged at info.
- 7ba15bc: Fix JSON-LD credential exchanges failing or silently stalling when the issuer's signature suite adds its own `@context` to the credential.
  
  A signature suite must add its `@context` to the document it signs when the document does not already carry a compatible one. The holder compared the received credential to the credential request for exact equality, so this required addition was treated as a mismatch. In practice this affected `Ed25519Signature2020`, whose terms are not defined by the `credentials/v1` context, and it was not limited to a hard failure: the same check backs `shouldAutoRespondToCredential`, so with `AutoAcceptCredential.ContentApproved` the exchange stalled without an error.
  
  The holder now also accepts the requested credential with the agreed proof type's suite context appended. Any other difference is still rejected.
- 0a8066d: Creating and updating a token status list no longer reads the public key from the key management service. A CWT status list takes the key from the `x5c` certificate, and picks COSE Mac0 over Sign1 from the `alg` option instead of the `alg` of the key.
- ae0fe8e: fix(openid4vc): advertise legacy COSE algorithms for the `mso_mdoc` format in the verifier's `vp_formats_supported`. Alongside the RFC 9053 fully-specified algorithms (ESP256 -9, ESP384 -51, Ed25519 -19), the verifier now also advertises their deprecated/legacy polymorphic equivalents (ES256 -7, ES384 -35, EdDSA -8).
- 47691c2: Verifying a Data Integrity proof now rejects it when its `expires` time has passed or its `created` time is in the future, allowing for `validitySkewSeconds`. Before, only the format of `created` and `expires` was checked. This applies to single proofs and to every proof in a proof set or chain. A new `now` verify option sets the time to check against. A `created` or `expires` that is not a string is now also rejected.
- 1ee57f6: Verifying a W3C credential or presentation (JWT, SD-JWT, Data Integrity and JSON-LD) now rejects a signing key whose controller is not the DID of the document it is listed in. Before, a DID document could name another DID as the controller of its keys, and a Data Integrity credential or presentation, or a JWT presentation without `iss`, was then attributed to that DID.
- faaf1e0: The `trustedIssuers` option for verifying W3C credentials and presentations now also accepts a callback that resolves the trusted issuers for each credential. OpenID4VP verification uses it to apply the trust callback's result to that credential only. Before, the trusted issuers of all credentials in a W3C presentation were merged and applied to each credential.
- 56ae9a6: Fixed signing a JSON-LD credential or presentation created with `new W3cCredential()` / `new W3cPresentation()` without an `expirationDate` or `id`. The constructors assigned `undefined` to these optional fields, the keys survived serialization, and JSON-LD signing rejected them. This also affected OpenID4VP `ldp_vp` presentations built by the DCQL service.
- 47691c2: Verifying a W3C VC 2.0 Data Integrity credential now checks `validFrom` and `validUntil`, like the JWT and SD-JWT paths already did. The result is only valid when all validations pass. Before, an expired or not-yet-valid credential was accepted.
  
  A `validFrom` or `validUntil` that is not a parseable date, such as a `:60` leap second, now fails validation in the JWT, SD-JWT and Data Integrity paths. Before, it was ignored.
- 93907de: Verifying a W3C VC 2.0 presentation now checks that every credential bound to a key with `cnf` is presented with that key, and that a KB-JWT on an SD-JWT credential is for that presentation. Before, a credential bound only through `cnf` could be presented by anyone. A KB-JWT is only accepted when a `domain` is given, and `cnf` can no longer be selectively disclosed. A `cnf` DID URL must now point to an `authentication` key, not an `assertionMethod` key. Signing a presentation for a holder with several authentication keys uses the key the credentials are bound to.
- faaf1e0: Verifying a W3C VC 2.0 Data Integrity credential now checks that its issuer is trusted, using `trustedIssuers` or the `getTrustedIssuersForVerification` callback. Verifying a VC 2.0 presentation now also passes `trustedIssuers` to the credentials it contains.
- 47691c2: Verifying a W3C VC 2.0 credential or presentation (JWT, SD-JWT and Data Integrity) now accepts a `now` option, the date to use as the current time. It applies to the JWT time claims, `validFrom` and `validUntil`, the KB-JWT and the Data Integrity proof `created` and `expires`, and to the credentials in a presentation.
- dbafd1e: Expose the ASN.1 parse options added in `@peculiar/x509` 2.1.0 as `X509ParseOptions` (`maxDepth`, `maxNodes`, `maxContentLength`), bounding the work done when parsing untrusted DER. Pass them to the `X509Certificate`, `CertificateSigningRequest` and `X509CertificateRevocationList` parsing factories, to the `X509Service` and revocation methods that parse, or set `parseOptions` on the X509 module.
  
  The limits are enforced whether or not they are provided, so Credo applies its own `defaultX509ParseOptions`, raising the node limit from 10000 to 1500000 to match the 10 MB CRL the revocation checker downloads; the parser default rejects any CRL with more than about 3300 entries. Options are taken as a whole: a per-call value replaces the module's, which replaces `defaultX509ParseOptions`, and limits left unset fall back to the parser's own.
  
  `X509Service.parseCertificateSigningRequest` now takes an `agentContext` as its first argument, matching every other method on it. `X509Api` is unchanged.
- 2151443: `X509Service.validateCertificateChain` now requires the built chain to start with the presented chain. It may continue with trusted certificates that weren't presented, such as the root. Before, the presented chain `[leaf, intermediate]` could build `[leaf, root]`, and the intermediate was never checked. Its authority key identifier could still match DCQL `trusted_authorities`, and out-of-order chains were accepted. This applies to SD-JWT VC `x5c`, mdoc `x5chain` and JWS `x5c`.
- 8ce03d9: Reading an extension of an `X509Certificate`, such as the authority key identifier, no longer fails or returns nothing when a different extension of the certificate can't be decoded. Certificate chain validation no longer fails on such a certificate, and its check for unknown critical extensions always sees every extension of the certificate.
- c05145a: The issuer and subject objects for X.509 certificates, CSRs and CRLs now support `organizationName` (`O`) and `organizationIdentifier` (OID 2.5.4.97). Values are now escaped according to RFC 4514. Before, a comma in a value split it into another attribute. A value can't end with a backslash, because `@peculiar/x509` can't parse it.
  
  ```ts
  await agent.x509.createCertificate({
    authorityKey,
    issuer: {
      commonName: 'Example Root',
      countryName: 'NL',
      organizationName: 'Example Org, Inc.',
      organizationIdentifier: 'NTRNL-12345678',
      organizationalUnit: 'Engineering',
    },
  })
  ```
- ad928f5: Added the `validation.leaf` option to `X509Service.validateCertificateChain`, with `requiredKeyUsages` and `requiredExtendedKeyUsages` to verify the purpose of the leaf certificate. Failed checks are reported in the `keyUsage` and new `extendedKeyUsage` validations of the validation result.
  
  Added the `requireStatusSigningKeyPurpose` option to the `TokenStatusListModule`. When enabled, the x509 signer of the status list of an SD-JWT VC or mdoc, or of the identifier list of an mdoc, must have the `id-kp-oauthStatusSigning` extended key usage (`X509ExtendedKeyUsage.OauthStatusSigning`), and `digitalSignature` if it has a Key Usage extension. A credential issuer that signs the status or identifier list with the same key as the credential is exempt. The option is disabled by default, as the extended key usage is only recommended by the Token Status List draft and optional in ISO/IEC 18013-5.
  
  Added `X509Certificate.hasExtension`.
- 808e873: X.509 certificate chain validation now checks revocation by default (`SoftFail` for the full chain), as documented for the `revocationCheck` option of the X509 module. Set `revocationCheck: { mode: X509RevocationCheckMode.Disabled }` to turn it off. Revocation options passed to `checkCertificateRevocation` or `fetchCertificateRevocationList` now use the module's `revocationCheck` for any option they don't set.
- 81265f5: All records in Credo are now encoded, decoded and validated with a zod schema instead of class-transformer and class-validator. This is the first step of moving Credo away from class-transformer and class-validator. The stored format of records doesn't change, so no storage migration is needed.
  
  A class opts in by defining a static `encodingSchema` (a zod codec). `JsonTransformer` and `MessageValidator` use it when present, and fall back to class-transformer and class-validator otherwise, so custom records and other classes keep working without changes. Records can define their schema with `createRecordEncodingSchema`:
  
  ```ts
  import { BaseRecord, createRecordEncodingSchema, zIsoDate } from '@credo-ts/core'
  import { z } from 'zod'
  
  const myRecordEncodingSchema = createRecordEncodingSchema({
    name: z.string(),
    expiresAt: zIsoDate.optional(),
  })
  
  export class MyRecord extends BaseRecord {
    public static get encodingSchema() {
      return myRecordEncodingSchema
    }
  
    // ...
  }
  ```
  
  Some things behave differently:
  
  - A stored record that fails to decode now throws a `RecordDecodingError` with the `recordType` and `recordId`, caused by a `ZodValidationError`. Before, this was a `ClassValidationError`. `ZodValidationError` and `ClassValidationError` now both extend `CredoValidationError`.
  - Drizzle storage encodes a record before it stores it, so an invalid record is never stored. Askar already did.
  - A subclass of a Credo record inherits the record's `encodingSchema`. Properties the subclass adds with class-transformer decorators are still stored, but no longer transformed (for example a `Date` is decoded as a string). Define an `encodingSchema` on the subclass to transform them.

## 0.7.1

### Patch Changes

- 9f4278b: Add `DidDocument.findVerificationMethodsByPurpose` and
  `DidDocument.findVerificationMethodsByTypeAndPurpose`.
  
  The relationship-aware methods resolve inline and referenced methods and
  return them in requested relationship order while preserving entry order
  within each relationship. The type-filtered method accepts one or more
  verification-method representations and delegates relationship traversal to
  the purpose-only method. DIDComm JSON-LD, JWT credentials, presentation
  selection, DIDComm messaging, AnonCreds data integrity, Cheqd signing, peer
  DID conversion, and did:webvh signing now use the appropriate shared lookup.
  AnonCreds credential signing prefers verification methods authorized for
  `assertionMethod`, with declared `verificationMethod` entries as a fallback.
- f127ff5: Mdoc revocation for issuance and verification
- 5cfcadb: Fail COSE Sign1 and Mac0 signing, and Mac0 verification, when no algorithm is declared instead of falling back to the first supported signature algorithm of the key. The Mac0 authenticate operation now also uses the algorithm provided by the caller. COSE Sign1 verification still falls back to the signature algorithm of the key, as @owf/mdoc does not forward the alg of the deviceAuth Sign1 structure yet.
- 84dfcf4: sd-jwt vc does not require IAT to be required anymore
- e80900a: Fix selective disclosure of SD-JWT array elements when presenting with DCQL. Array elements that are selectively disclosable on their own were not disclosed, even when requested. They are now disclosed by their position in the array.
  
  DCQL claim sets of SD-JWT VC and W3C V2 SD-JWT VC credentials now include `disclosed_paths`: the paths to the claims the presentation discloses, including the claims that are not selectively disclosable. An array element has the position it has in the claims of the credential, where decoy digests don't count. A path stands for the claim and everything below it, so a claim that is disclosed as a whole has a single path. Pass them as the new `disclosedPaths` in `DcqlCredentialsForRequest` (done automatically by `selectCredentialsForRequest`).
  
  Disclosing an SD-JWT VC or W3C V2 SD-JWT VC based on `disclosedPayload` is deprecated, as it selects arrays as a whole. `disclosedPaths` will be required for these formats in the next breaking version.
  
  For the same reason, `applyDisclosuresForPayload` on `SdJwtVcService` and `W3cV2SdJwtCredentialService` is deprecated in favor of the new `applyDisclosuresForPaths`.
  
  `IDisclosureFrame` now also allows array positions in `_sd`, and the `ClaimPath` type is exported.
- 8ded8d2: Fix `Ed25519Signature2018` incorrectly accepting `Ed25519VerificationKey2020` verification methods (previously converted at runtime from multibase to base58), and register `Ed25519Signature2020` with its own required `Ed25519VerificationKey2020` verification method type instead of sharing acceptance with `Ed25519Signature2018`. Each suite now strictly enforces its own verification method type, with error messages identifying both the offending key type and the proof type.
  
  `W3cJsonLdCredentialService#signCredential` and `#signPresentation` now share a single suite-preparation path that resolves and validates the verification method against the suite's required key type before signing, replacing duplicated per-method logic.
  
  Also fixes missing `@type: multibase` typing for `publicKeyMultibase`/`proofValue` and missing `capabilityInvocation`, `capabilityDelegation`, and `keyAgreement` term definitions in the `ed25519-2020` JSON-LD context, which caused JSON-LD framing/expansion failures when dynamically signing and verifying credentials and presentations with `Ed25519Signature2020` DIDs.
- fd5016d: feat: the `Cache` interface `get`, `set` and `remove` methods now accept a `CacheOptions` parameter with a `scope` that is either `'context'` (default) or `'global'`, allowing globally reusable data to be shared across agent contexts. The X.509 CRL summary cache, the Indy VDR pool lookup cache and the AnonCreds registry cache use the global scope, as they only hold publicly anchored data. The DID resolver caches documents of public did methods in the global scope, and documents of other did methods per agent context; the list of public did methods can be configured with the new `publicDidMethods` option of the dids module (default `['web', 'indy', 'sov', 'cheqd', 'hedera', 'webvh']`).
  
  Behavior changes to be aware of:
  
  - `InMemoryLruCache` now namespaces keys by `contextCorrelationId` by default. This fixes potential cross-context sharing of context-scoped entries (e.g. records cached by `CachedStorageService`) in multi-tenant setups. Single-context agents are not affected.
  - `RedisCache` stores global-scope entries under a `global:` key prefix. Existing context-scoped Redis entries for the caches that moved to the global scope become cache misses after upgrading and expire through their TTL, causing a one-time refetch.
- d45aec0: fix(kms): respect the configured `defaultBackend` when no explicit `backend` is provided for a key management operation. Previously the first registered backend that supported the operation was always used and the `defaultBackend` option was silently ignored, which could result in keys being created in a different (e.g. software instead of hardware-backed) backend than configured. If the default backend does not support the requested operation, the first other backend that supports the operation is used and a warning is logged.
- 5cfcadb: Use the `alg` from the JWS header when verifying linked data proofs, and bind signing to the algorithm declared in the JWS header, instead of using the first supported signature algorithm of the key. Also fixes the JWS header validation for linked data proofs, which could previously be bypassed by adding an extra header parameter.
- 097c831: fix(vc): bind the holder to the credentialSubject when verifying JSON-LD (ldp_vp) presentations
  
  `W3cJsonLdCredentialService.verifyPresentation` verified the presentation proof and each embedded
  credential's issuer proof, but never checked that the presentation signer (holder) controls the
  `credentialSubject.id` of the embedded credentials. The underlying `@digitalcredentials/vc` /
  `jsonld-signatures` libraries do not perform this check either. As a result an `ldp_vp` could be used
  to present someone else's credential (a data object, not a secret) wrapped in a presentation signed
  with the attacker's own key. This check is already enforced for `jwt_vp` and SD-JWT presentations;
  the JSON-LD path now enforces it too, surfacing the result per credential under
  `credentials[].credentialSubjectAuthentication` to match the `jwt_vp` result shape.
- 20d6ab1: fix: correctly encode kid in the header of cose signatures, and do not include the kid in oid4vci request to the issuer
- bc4638e: Update `@owf/mdoc`, `@owf/cose` and `@owf/token-status-list`, which add ISO/IEC 18013-5 conformance checks to mdoc verification:
  
  - Device signed elements must be authorized by the `keyAuthorizations` in the MSO (9.1.3.4). When creating a device response, `deviceNameSpaces` values are only disclosed when they are requested and the mdoc authorizes them; other values are left out. `Mdoc.sign` accepts a new `keyAuthorizations` option to authorize namespaces or individual data elements.
  - A CWT status list referenced by an mdoc must have an expiration time (12.3.6.3), and its `sub` must equal the URI it is referenced by. Pass `expiresAt` when creating a CWT token status list for mdocs.
  - A device response with a status other than `0` must not contain documents, and a document must not contain the same element identifier twice in a namespace.
  - The docType in the MSO must match the docType of the document, for every document in a device response (9.3.1).
  - `issuing_country` and `issuing_jurisdiction` are checked against the `countryName` and `stateOrProvinceName` in the subject of the document signer certificate, instead of in its issuer (9.3.1). `issuing_jurisdiction` is only checked when the certificate has a `stateOrProvinceName`.
  - `Mdoc.sign` throws when `validityInfo.validFrom` is before `signed`, which defaults to now, or when `validUntil` is not later than `validFrom` (9.1.2.4).
- bc4638e: Add support for the ISO/IEC TS 18013-7:2025 Annex C (`org-iso-mdoc`) Digital Credentials API.
  
  - KMS: HPKE (RFC 9180) key agreement algorithms `HPKE-0`, `HPKE-3` and `HPKE-7`, following the naming of draft-ietf-jose-hpke-encrypt. These are integrated-encryption algorithms, so `encryption`/`decryption` must be omitted and `encrypt` returns an `encapsulatedKey`. Implemented in the askar backend (the recipient private key stays inside askar; only the Diffie-Hellman output leaves it) and in the node backend.
  - Mdoc module: `createDcApiVerificationSession` / `verifyDcApiResponse` for verifiers and `resolveDcApiRequest` / `createDcApiResponse` for wallets, backed by a new `MdocVerificationSessionRecord`.
  - `verifyDcApiResponse` matches the response against the device request of the session and throws a `MdocDeviceRequestNotSatisfiedError` when a doc request is not satisfied. By default every requested element must be disclosed and issuer signed; in the `docRequests` passed to `createDcApiVerificationSession`, pass `{ intentToRetain, optional, source }` instead of the `intentToRetain` boolean to mark an element as optional or as device signed. The match is returned as `deviceRequestMatch`, with per doc request the valid and failed documents, and per document the result of the `docType` and `claims` checks.
  - `resolveDcApiRequest` matches the stored mdocs with the same rules and returns the same structure (through `Holder.matchDeviceRequest` of `@owf/mdoc`): per doc request the `validCredentials` and `failedCredentials`, each with its `record` and the `docType` and `claims` checks, so a wallet can show an mdoc of the requested doctype together with the requested claims it is missing. An `age_over_NN` request is answered with the age attestation the mdoc has (18013-5 7.2.5). A requested element that is not issuer signed, but that the device key is authorized for in the MSO, is matched as device signed when its value is passed in `deviceNameSpaces` to `resolveDcApiRequest`: pass the same value in the `deviceNameSpaces` of the credential to `createDcApiResponse`. A credential can also pass `elements` to disclose only some of the requested elements.
  - Reader authentication on an incoming request is resolved through the same trust layers as credential verification: the certificates passed to `resolveDcApiRequest`, then the global `getTrustedIssuersForVerification` callback (with the new `mdocReaderAuth` verification type, called per doc request), then the deprecated `getTrustedCertificatesForVerification` callback, then the statically configured trusted certificates. Resolving a reader authenticated request throws when none of these are configured. Return the leaf certificate from the callback to trust a reader on the certificate it presented itself.
- bc4638e: chore(mdoc): deprecate `MdocDeviceResponse.createDeviceResponseWithDcqlQuery` and `MdocService.createDcqlQueryDeviceResponse`
  
  Credo does not use these methods itself, and they only support part of DCQL: every claim of every `mso_mdoc` credential query is requested, `credential_sets`, `claim_sets` and `values` are ignored, and a claim missing from the mdoc throws instead of being treated as optional. Use `DcqlService.createPresentation` to present mdocs for a DCQL query, or `createDeviceResponse` with explicit `documentRequests`.
- 907f12f: fix(mdoc): guard unsupported device MAC authentication in the mdoc context
  
  The `hdkf` callback in the mdoc context previously derived an ECDH shared secret using raw curve math over the raw device private key bytes passed to it as a callback argument. This code path is only reached for mdoc device MAC authentication (ISO/IEC 18013-5), which Credo does not currently implement (only device signature authentication is supported), so it was never exercised. It is now replaced with an explicit error. A future device MAC implementation must derive the shared secret from the wallet-managed key inside the KMS, since the previous callback contract is incompatible with a non-exportable, KMS-held device key.
- bc4638e: Support treating the doc requests of an mdoc device request as alternatives, of which only one has to be satisfied. A device request with more than one doc request does not say whether it asks for all of them or for any one of them, so both sides opt in with `treatAmbiguousMultipleDocRequestsAsAlternatives`: on `createDcApiVerificationSession` for the verifier, which stores it on the session and applies it when the response is verified, and on `resolveDcApiRequest` for the wallet. The resolved request and the device request match now carry `docRequestsAsAlternatives`, which is only `true` when the option is set and the request has more than one doc request. A resolved request that succeeds this way keeps the doc requests that could not be answered, so only create a response for the ones that succeeded.
- 96dc69b: fix(mdoc): accept status lists signed by the credential's issuance chain during presentation (device response) verification
  
  The mdoc presentation verification path (`MdocDeviceResponse.verify`, used by OpenID4VP) did not fall back to the issuance certificates when a trusted issuer was configured without dedicated `status` certificates (`status: undefined`). As a result, an mdoc carrying a token status list signed by the same certificate as the credential failed presentation verification, while the equivalent SD-JWT VC and standalone `Mdoc.verify` cases succeeded. The fallback (and the chain-equality safeguard that prevents it from widening the trust set) is now shared between `Mdoc.verify` and `MdocDeviceResponse.verify`.
- 7dfafeb: Support certificate chain in mdoc signing.
- 3a3eb03: Use the JWT header `alg` for SD-JWT VC signing and verification instead of always falling back to the first supported signature algorithm of the key. The `alg` can now be set on a `PublicJwk` instance, restricting the key to that algorithm.
- 23c354e: Add a new W3C Data Integrity module to core with proof models, validation helpers, processing utilities, and structured create/verify result handling.
  
  The module introduces a cryptosuite registry and Data Integrity proof service/API for proof creation, single-proof verification, and proof-set/chain verification flows, plus an initial `eddsa-jcs-2022` cryptosuite implementation.
  
  It also adds public/internal Data Integrity exports and registers the Data Integrity module in the default agent module set, making Data Integrity APIs available by default.
- 907cc54: refactor(vc): rename anoncreds Data Integrity bridge APIs to W3C credential namespace. Replaces Data Integrity-specific symbols and types (`IAnonCredsDataIntegrityService`, `AnonCredsDataIntegrityServiceSymbol`, `ANONCREDS_DATA_INTEGRITY_CRYPTOSUITE`, `DataIntegrityProof`, `dataIntegrityCryptosuites`) with W3C credential equivalents. Generic JSON-LD verification now rejects anoncreds-2023 proofs and requires anoncreds W3C credential path. Introduces `shouldSignWithAnonCredsW3cService()` and `shouldVerifyWithAnonCredsW3cService()` to clarify service responsibilities.
- 339f4cc: Add a standalone `JsonLdModule` and shared `JsonLdModuleConfig` for configuring document loaders across JSON-LD consumers. `W3cCredentialsModule` continues to support its existing `documentLoader` configuration API.
- bc4638e: Update to stable releases of `@owf/mdoc` (0.8.0), `@owf/cose` (0.4.0) and `@owf/token-status-list` (0.4.0), to `@sd-jwt/core` and `@sd-jwt/sd-jwt-vc` 0.21.0, and to `@openid4vc/*` 0.5.6. SD-JWT processing is now stricter: a compact SD-JWT must end with the `~` separator, disclosure salts must be unique within an SD-JWT, and the `sub` claim of a status list token must equal the `uri` that references it.
- 5cfcadb: Use the `alg` from the provided options when updating a JWT token status list, instead of the `alg` of the signing key jwk (which is usually not defined).
- f127ff5: Added token-status-list module which allows you to fetch/update/create token-status-list instances for sd-jwt and mdoc
- cfe86fa: X509 trusted certificates now can be provided in a new format. Previously it was a list of base64/pem/der encoded certificates, but now you can _also_ provide a list of objects in the format `[{issuance: string[], status? :string[]}]`. This is used for the new status indicator on mdoc. First, it looks for the used `issuance` trusted certificates and then validates the `status`, if available, with the `status` trusted certificates associated with the `issuance` property.
- e97c18b: Add a global `getTrustedIssuersForVerification` agent callback for resolving trusted issuers during verification. Unlike the now-deprecated X.509-module `getTrustedCertificatesForVerification` callback (which it takes precedence over), it supports both X.509 certificate chains and DIDs and is extensible to other trust mechanisms. It is wired into SD-JWT VC, mdoc, W3C V1 JWT and LD-JSON, W3C V2 JWT and SD-JWT, and OpenID4VP verification.
- 121dd14: feat(vc2): implement W3C Verifiable Credentials 2.0 support including JWT, SD-JWT, and Data Integrity proof formats
- b75467c: Support issuing Verifiable Credentials Data Model 2.0 credentials over the W3C Data Integrity credential attachment format (Aries RFC 0809). The format previously advertised `data_model_versions_supported: ['1.1']` and rejected a data model 2.0 credential, even though the agent was already able to secure one with a `DataIntegrityProof`.
  
  The data model version is negotiated on the wire as the RFC describes: the offer advertises the version of the credential it carries, and the holder echoes its choice as `data_model_version` on the request. Which cryptosuite secures the credential is not negotiated, as RFC 0809 leaves that choice to the issuer.
  
  - The base JSON-LD context of the offered credential now determines the advertised `data_model_versions_supported`, so offering a credential in the `https://www.w3.org/ns/credentials/v2` context works without further configuration. Offers for data model 1.1 credentials are unaffected.
  - Added the `cryptosuite` data integrity credential format option, naming the Data Integrity cryptosuite used to secure a data model 2.0 credential, for example `eddsa-jcs-2022`. When omitted, the first registered cryptosuite supporting the key type of the issuer verification method is used. It is ignored for data model 1.1, which is secured with a linked data signature suite instead. The `anoncreds-2023` cryptosuite is rejected, as it is only produced through the anoncreds link secret binding method.
  - `W3cDataIntegrityApi.getSupportedCryptosuites` accepts an optional public JWK type, returning only the cryptosuites that support that key type.
  - A received data model 2.0 credential is verified and stored as a `W3cV2CredentialRecord`. Deleting a credential of this format looks the record up in both the data model 1.1 and 2.0 stores, so the record type on the credential exchange record stays `'w3c'` for both versions.
  - The anoncreds link secret binding method is rejected for data model 2.0 credentials, both when creating an offer and when issuing, as that binding method is defined for data model 1.1 and the `anoncredsvc-2023` cryptosuite only.
  - Fixed the comparison of the offered and the received credential subject, which rejected any claim with a falsy value: a credential carrying a claim such as `0`, `false` or `''` was refused by the holder as not matching the offer. Claims are now compared by presence.
- cfe86fa: TokenStatusList is a new standard module on the agent. It allows you to create/update/fetch token status lists. It is up to the user to host this, this can be easily done with the `statusList` you receive from the `agent.tokenStatusList.createTokenStatusList(...)` function. Updating the statuslist allows you to change the status list credential state from valid to invalid, but also update the expiry time, rotate certificates, change signing algorithm, etc. Signatures are the default and mac should only be used if the user is aware of the security implications and has good reason to do so.
- 0a58888: Normalize DID identifiers when authenticating the credential subject of a verifiable presentation. A credential subject id that references a specific verification method (e.g. `did:example:123#0`) now matches the bare DID controller (`did:example:123`), as both refer to the same DID subject. Non-DID identifiers are still compared as-is.
- 1e2088f: Add X.509 CRL (Certificate Revocation List) verification. Certificate chain validation can now check certificate revocation status against the CRLs referenced in each certificate's CRL Distribution Points extension, with configurable `SoftFail`/`Require`/`Disabled` modes, reason partitioning (RFC 5280 §5.2.5), optional caching (verified CRLs are cached until their `nextUpdate` and, after a configurable freshness period, revalidated against the freshly fetched bytes so unchanged CRLs skip re-parsing and re-verification) and full-chain checking. Revocation checking now also honours the CRL's own extensions: delta CRLs, indirect CRLs, CRLs whose Issuing Distribution Point scope does not cover the certificate being checked, and CRLs bearing an unrecognized critical extension are rejected rather than treated as authoritative proof that the certificate is unrevoked. Key usage is now enforced where RFC 5280 requires it: issuing CA certificates must assert `keyCertSign` and CRL issuers must assert `cRLSign` when they carry a Key Usage extension. The certificate creation API also gained support for revocation reasons on CRL distribution points, and a new `createCertificateRevocationList` API (`X509Api`/`X509Service`) for creating and signing CRLs, including the CRL Number, Delta CRL Indicator, Authority Key Identifier and Issuing Distribution Point extensions.

## 0.7.0

### Minor Changes

- b75f0bf: - Updated the `LogLevel` enum to use the correct casing
  For migration, use `LogLevel.Trace`, etc, instead of `LogLevel.trace`
- cc65c27: - Removed buffer dependency and replaced with `@scure/base` for base-x encoding/decoding

  - Updated DIDComm attachments to use base64url, not base64
  - Updated tests to make sure urland base64 encoded items use base64url
  - Added `fromBase64Url` to `TypedArrayEncoder` and `JsonEncoder`

  Breaking changes:

  1. `TypedArrayEncoder.fromBase64` does not support base64url anymore, please use `TypedArrayEncoder.fromBase64Url` for that. Same for `JsonEncoder`
  2. `TypedArrayEncoder.fromString` has been replaced by `TypedArrayEncoder.fromUtf8String` to be consistent with `TypedArrayEncoder.toUtf8String`
  3. Every place where we accepted `Buffer` as input we now only support `Uint8Array` as input
  4. `TypedArrayEncoder.equals` is now constant-time, however I would still hesitate to use it for any private crypto operation 5. Removed `Uint8ArrayBuffer` type, not used anymore

### Patch Changes

- 5056b97: Improved RSA support in X509 certificate chain validation.
- 120cee8: fix: set `lowS` to false for noble curves after updating to v2
- c1ab9be: feat: support SHA-512 for certificates signed with P-256/P384 keys
- 10a3ce5: fix: typo in asymmetric
- b7aec4e: Fix the parsing of RSA-signed X509 certificates.

## 0.6.3

### Patch Changes

- 73d2d59: Introduced cursor-based pagination for Drizzle-backed storage with support for before and after cursors. This ensures stable ordering using (createdAt, id) and enables efficient bidirectional pagination for large number of records.

## 0.6.2

### Patch Changes

- b9bd214: feat: add a (configurable) 30 seconds skew to JWT-based credentials and other JWT object verification. This is to prevent verification errors based on slight deviations in server time. This does not affect non-JWT credentials yet (mDOC, JSON-LD)
- 69acbc3: feat: add a method to create an x509 certificate signing request
- 4a4473c: chore: use sub export for kms module
- 2c15356: fix: correctly extract authority of vc when verifying presentations against DCQL query
- 4989dd9: fix(pex): use found signature suite proof type instead of default
- 0f7171a: chore: updates sd-jwt-js to 0.18.x
- e441cc1: fix: improve did key id resolving. We used `startsWith` to match, but that has loopholes, and did not correctly handle all relative key ids. We now 'compact' each key id (remove the did prefix) but only if the keyId starts with the did document id, and compares them.
- 1969c67: feat: fetch updated sd-jwt-vc type metadata path for sd-jwt-vc. There is also a new `fetchTypeMetadata` method in the `SdJwtVcApi`, allowing to resolve the type metadata for an SD-JWT VC. It will also verify the `vct#integrity` if available on the credential. Only HTTPS urls are supported at the moment.
- 620bb38: chore: update `@sd-jwt/*` dependencies to 0.19.x. If you're only using Credo for SD-JWT this has no impact, but if you're using @sd-jwt directly in your project, it's good to update
- 2073110: fix: correctly extract and store the kms key id for JWK-bound sd-jwt credentials received over openid4vc
- 620bb38: feat: resolve, merge and store type metadata chain for SD-JWT VC

## 0.6.1

### Patch Changes

- 9f60e1b: fix(core): update default document loader with Linked Verifiable Presentation v1 context

## 0.6.0

### Minor Changes

- e936068: refactor!: remove support for BBS+ signatures.

  The underlying implementation of BBS+ of which Credo is based is outdated, has not been maintained, and not recommended to use.

  A new version is being worked on by standard development organizations, for which support may be added at a later time. If you still require support for the old/legacy BBS+ Signatures, you can look at the latest version of Credo and extract the required code and create a custom BBS+ module.

- 43148b4: Correctly populate DID Document Contexts For JsonLD Issuance
- 312a7b2: `createDeviceResponse` now returns bytes and not base64 encoded bytes
- 879ed2c: deprecate node 18
- 297d209: - Rely on Uint8Array instead of Buffer for internal key bytes representation
  - Remove dependency on external Big Number libraries
  - Default to use of uncompressed keys for Secp256k1, Secp256r1, Secp384r1 and Secp521r1
- 2312bb8: - DidCommV2Service is now LegacyDidCommV2Service, and NewDidCommV2Service became the default DidCommV2Service now
  - DidDocumentService.protocolScheme() has been removed, as it's not possible from the base did document service class to determine the protocol scheme. It needs to be implemented on a specific did document service class.
- 0500765: Add `useMode` parameter to DCQL credential selection and presentation creation

  The DCQL service now supports controlling which credential instance to use when creating presentations from multi-instance credential records. This is particularly useful for batch credentials or when you need to ensure fresh credential instances are used.

  ### Automatic credential selection with `useMode`

  The `selectCredentialsForRequest()` method now accepts a `useMode` parameter to control which credential instances are selected:

  ```typescript
  // or agent.openid4vc.holder.selectCredentialsForDcqlRequest
  const selectedCredentials = dcqlService.selectCredentialsForRequest(
    queryResult,
    {
      useMode: CredentialMultiInstanceUseMode.New, // Only use fresh, unused credential instances
    }
  );

  // Or use first available (default behavior)
  const selectedCredentials = dcqlService.selectCredentialsForRequest(
    queryResult,
    {
      useMode: CredentialMultiInstanceUseMode.NewOrFirst, // Use new instances if available, otherwise use first
    }
  );
  ```

  ### Manual credential selection with `useMode`

  When manually constructing the credentials for `createPresentation()`, you can now specify the `useMode` for each individual credential in the request:

  ```typescript
  // or dcqlService.createPresentation
  const dcqlPresentation =
    await agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      dcql: {
        credentials: {
          credential_query_1: [
            {
              claimFormat: ClaimFormat.SdJwtDc,
              credentialRecord: sdJwtVcRecord,
              disclosedPayload: { name: "Alice" },
              useMode: CredentialMultiInstanceUseMode.New, // Use a fresh instance for this credential
            },
          ],
          credential_query_2: [
            {
              claimFormat: ClaimFormat.MsoMdoc,
              credentialRecord: mdocRecord,
              disclosedPayload: { "org.iso.18013.5.1": { given_name: true } },
              useMode: CredentialMultiInstanceUseMode.First, // Always use the first instance
            },
          ],
        },
      },
      // ... other options
    });
  ```

  ### Available modes

  - `CredentialMultiInstanceUseMode.New` - Only use credential instances that haven't been used yet. Throws an error if no new instances are available.
  - `CredentialMultiInstanceUseMode.NewOrFirst` (default) - Prefer new instances, but fall back to the first instance if no new ones are available.
  - `CredentialMultiInstanceUseMode.First` - Always use the first credential instance regardless of usage status.
  - - `CredentialMultiInstanceUseMode.NewIfReceivedInBatch` - Use a new unused instance if the credential was received as a batch (mimicking behavior of the `CredentialMultiInstanceUseMode.New` mode). If only a single instance was received it will use the first instance (mimicking behavior of the `CredentialMultiInstanceUseMode.First` mode).

  This enables use cases like:

  - Unlinkable presentations where each presentation uses a different credential instance from a batch
  - Ensuring credential freshness by only using credentials that haven't been presented before
  - Key rotation scenarios where new instances use different signing keys
  - Fine-grained control over which credential instances are used in multi-credential presentations

- bea846b: refactor: split async `getData` method on x509 certificate to sync `.data` getter and async `getThumbprint` method
- 2cace9c: refactor: remove HashLinkEncoder. It was only used by Linked attachmetns and allows us to remove the dependency on borc
- 15acc49: Changed the SubjectKeyIdentifier and the AuthorityKeyIdentifier to a SHA-1 hash of the public key
- e936068: When signing with dids in Credo, it is now required that all DIDs have an associated `DidRecord` with the created role. With the new KMS API we now need to keep track of key ids for keys within a did document, and these are stored on the did document. You can import a did using `agent.dids.import` and provide the `keys` array to define the mapping between verification method and key id. If a verification method mapping to key id is not provided in the did record, we will assume the legacy key id format is used (the base58 encoded public key)
- 16f109f: changed the console logger to call `toString()` on an error, due to the error serialization not working great in all environments
- e936068: the BBS module has been deprecated and removed. It was based on an old implementation and the underlying library was not maintained anymore. If you still need the BBS functionlity you can extract the code from and older commit of the Credo repo and create your own custom module. Contributions for the new BBS specification are welcome
- e936068: when signing in Credo, it is now required to always reference a key id. For DIDs this is extracted from the DidRecord, and for JWKs (e.g. in holder binding) this is extracted form the `kid` of the JWK. For X509 certificates you need to make sure there is a key id attached to the certificate manually for now, since we don't have a X509 record like we have a DidRecord. For x509 certificates created before 0.6 you can use the legacy key id (`certificate.keyId = certificate.publicJwk.legacyKeyId`), for certificates created after 0.6 you need to manually store the key id and set it on the certificate after decoding.

  For this reason, we now require instances of X509 certificates where we used to require encoded certificates, to allow you to set the keyId on the certificate beforehand.

- dca4fdf: - X.509 self-signed certificate creation is now done via the `agent.x509.createCertificate` API where the `subjectPublicKey` is not supplied or equal to the `authorityKey`
  - allow to create more complex X.509 certificates
- 14673b1: Remove dependency on `abort-controller` library. Abort Controller has been supported on all platforms for quite some time already.
- 2cace9c: The following modules are marked as deprecated and will be removed in version 0.7 of Credo:
  - DIDComm Connection Protocol V1 - Update to the DID Exchange protocol instead.
  - DIDComm V1 Credential Protocol - Update to the DIDComm V2 Credential Protocol instead.
  - DIDComm Legacy Indy Credential Format - Update to the DIDComm AnonCreds Credential Format.
  - DIDComm V1 Proof Protocol - Update to the DIDComm V2 Proof Protocol instead.
  - DIDComm Legacy Indy Proof Format - Update to the DIDComm AnonCreds Proof Format.
- 5f08bc6: feat: allow dynamicaly providing x509 certificates for all types of verifications
- cacd8ee: chore: update the `replaceError` to better handle react native serialization
- e936068: The `Key` and `Jwk` classes have been removed in favour of a new `PublicJwk` class, and all APIs in Credo have been updated to use the new `PublicJwk` class. Leveraging Jwk as the base for all APIs provides more flexility and makes it easier to support key types where it's not always so easy to extract the raw public key bytes. In addition all the previous Jwk relatedfunctionality has been replaced with the new KMS jwk functionalty. For example `JwaSignatureAlgorithm` is now `Kms.KnownJwaSignatureAlgorithms`.
- 0500765: **BREAKING**: Refactored credential storage to support batch credentials with KMS key tracking

  This is a significant change to how credentials are stored and accessed in Credo. The main user-facing changes are:

  ### Credential Records now support multiple credential instances

  All credential record types (`W3cCredentialRecord`, `W3cV2CredentialRecord`, `SdJwtVcRecord`, `MdocRecord`) now support storing multiple credential instances in a single record. This enables:

  - Batch issuance workflows where multiple credentials are issued together
  - Tracking which KMS key was used to sign each credential instance
  - Better support for credential refresh and reissuance scenarios

  ### API Changes

  **Storing Credentials:**

  - The `storeCredential()` method now expects a `record` parameter instead of a `credential` parameter
  - You must create the record first using `W3cCredentialRecord.fromCredential()` or similar constructors. Store credential expecting a record allows the OpenID4VC module to already return the credential record with the linked kms keys. In the future the OpenID4VC display metadata will also be added to the record automatically.

  ```typescript
  // Before
  await agent.w3cCredentials.storeCredential({ credential });

  // After
  const record = W3cCredentialRecord.fromCredential(credential);
  await agent.w3cCredentials.store({ record });
  ```

  **Accessing Credentials:**

  - Records now use `firstCredential` property to access the primary credential instead of `credential`
  - Use `credentialInstances` array to access all instances in a batch record
  - The `multiInstanceState` property tracks the state of credential instances:
    - `SingleInstanceUnused`: Single instance that has never been used
    - `SingleInstanceUsed`: Single instance that has been used at least once
    - `MultiInstanceFirstUnused`: Credential was originally a multi instance credential, where the first instance is unused.
    - `MultiInstanceFirstUsed`: Credential was originally a multi instance credential, where the first instance is used. It may still have other instances that are unused (which can be detected if the length of credentialInstances > 1)

  ```typescript
  // Before
  const credential = record.credential;

  // After
  const credential = record.firstCredential;

  // Check credential state
  if (
    record.multiInstanceState ===
    CredentialMultiInstanceState.MultiInstanceLastUnused
  ) {
    // Has unused instances available
  }
  ```

  ### KMS Key Tracking

  Credential instances now track which KMS key was used to sign them:

  - Each credential instance can have an associated `kmsKeyId`
  - This enables key rotation and multi-tenant scenarios where different keys are used
  - The KMS key ID is stored in the credential record and synced with credential metadata

  ### Storage Service Updates

  - Added `lockedUpdate()` method to storage services for atomic updates with record locking
  - Prevents race conditions when updating records concurrently
  - Throws error if trying to update a record that has been modified since it was loaded

  ### Migration Notes

  If you have custom code that:

  - Stores credentials using `storeCredential()` - update to use the new `store()` API
  - Accesses `record.credential` - update to use `record.firstCredential`
  - Directly constructs credential records - ensure you use the proper constructors with `credentialInstances` array

- 1a4182e: - Included `CRLDistributionPoints` as extension
  - Access to extensions and adding them made easier
- 8be3d67: feat: support SD-JWT VC signed with x509 certificate without `iss` value to align with latest SD-JWT VC draft
- e936068: The wallet API has been completely rewritten to be more generic, support multiple backends at the same time, support generic encrypting and decryption, support symmetric keys, and enable backends that use key ids rather than the public key to identify a key. This has resulted in significant breaking changes, and all usages of the wallet api should be updated to use the new `agent.kms` APIs. In addition the wallet is not available anymore on the agentContext. If you used this, instead inject the KMS API using `agentContext.resolve(Kms.KeyManagementApi)`.
- 290ff19: use dc+sd-jwt as SD-JWT VC typ header by default and verify that SD-JWT VCs have either dc+sd-jwt or vc+sd-jwt as typ header. You can still use vc+sd-jwt as typ header by providing the headerType value when signing an SD-JWT VC. For OID4VCI the typ header is based on the oid4vci credential format used.
- 8baa7d7: refactor: changed the jws service verify jws service to allow passing the signer beforehand. Also the jwkResolver has been replaced by the resolveJwsSigner method to allow for better control over which signer method is expected. A new allowedJwsSignerMethods parameter is added to allow limiting which signer methods can be extracted from a jws. It is recommended to always pass the jws signer beforehand if you expect a specific signer. If you expect a specific signer method, it is recommended to pass allowedJwsSignerMethods.
- 2cace9c: refactor: the indy-sdk-to-askar-migration package has been removed. The Indy SDK has been deprecated for quite a while, and all wallets should have updated to Askar by now. If you haven't migrated yet, you should first update to 0.5.x and then to later versions of Credo.
- 70c849d: update target for tsc compiler to ES2020. Generally this should not have an impact for the supported environments (Node.JS / React Native). However this will have to be tested in React Native
- 897c834: DIDComm has been extracted out of the Core. This means that now all DIDComm related modules (e.g. proofs, credentials) must be explicitly added when creating an `Agent` instance. Therefore, their API will be accesable under `agent.modules.[moduleAPI]` instead of `agent.[moduleAPI]`. Some `Agent` DIDComm-related properties and methods where also moved to the API of a new DIDComm module (e.g. `agent.registerInboundTransport` turned into `agent.didcomm.registerInboundTransport`).

  **Example of DIDComm Agent**

  Previously:

  ```ts
       const config = {
        label: name,
        endpoints: ['https://myendpoint'],
        walletConfig: {
          id: name,
          key: name,
        },
      } satisfies InitConfig

      const agent = new Agent({
        config,
        dependencies: agentDependencies,
        modules: {
          connections: new DidCommConnectionsModule({
             autoAcceptConnections: true,
          })
        })
      this.agent.registerInboundTransport(new DidCommHttpInboundTransport({ port }))
      this.agent.registerOutboundTransport(new HttpOutboundTransport())

  ```

  Now:

  ```ts
       const config = {
        label: name,
        walletConfig: {
          id: name,
          key: name,
        },
      } satisfies InitConfig

      const agent = new Agent({
        config,
        dependencies: agentDependencies,
        modules: {
          ...getDefaultDidcommModules({ endpoints: ['https://myendpoint'] }),
          connections: new DidCommConnectionsModule({
             autoAcceptConnections: true,
          })
        })
      agent.didcomm.registerInboundTransport(new DidCommHttpInboundTransport({ port }))
      agent.didcomm.registerOutboundTransport(new DidCommHttpOutboundTransport())
  ```

- 81e3571: BREAKING CHANGE:

  `label` and `connectionImageUrl` have been dropped from Agent configuration. Therefore, it must be specified manually in all DIDComm connection establishment related methods. If you don't want to specify any label, just use an empty value.

  In the particular case of mediation provisioning through a `mediatorInvitationUrl`, the label will be always set to an empty value ('').

- 9ef54ba: `MessagePickupRepository` has been refactored to `QueueTransportRepository`, and now belongs to DIDComm module configuration. As a result, MessagePickupRepository injection symbol has been dropped. If you want to retrieve current QueueTransportRepository instance, resolve DidCommModuleConfig and get `queueTransportRepository`.

  All methods in QueueTransportRepository now include `AgentContext` as their first argument.

- 8533cd6: - Adds support for working with W3C VCDM 2.0 credentials secured with JWTs (`vc+jwt`) and SD-JWTs (`vc+sd-jwt`).
  - Adds support for issuing and presenting W3C VCDM 2.0 SD-JWTs (`vc+sd-jwt`) with the OpenID for Verifiable Credentials protocol.
  - Updates the identifier of the SD-JHT format from `vc+sd-jwt` to `dc+sd-jwt` to be in line with Version 1 of the OpenID for Verifiable Presentations specification.
- e936068: the automatic backup functionality has been removed from Credo. With the generalization of the KMS API, and with moving away from assuming Askar is used for storage, providing a generic backup API is not feasible, especially for large deployments. From now on, you are expected to create a backup yourself before performing any updates. For askar you can export a store on the Askar api, or you can directly create a backup of your Postgres database.
- 9f78a6e: fixed an issue where expectedUpdate in an mdoc would be set to undefined. This is a breaking change as previously issued mDOCs containing expectedUpdate values of undefined are not valid anymore, and will cause issues during verification
- 1f74337: feat: support multiple presentations for OpenID4VP presentations with DCQL. This is only supported when the query allows 'multiple'. Due to this the API has now changed from a single presentation per query id, to an array of credential ids with at least one entry.
- e936068: The wallet config has been removed from the main agent config, to allow for more flexibility. Instead, each module can now define their own config for the storage and kms. For askar there is a new `store` property which must be provided on the askar module config where you can set the wallet id and key. It is also possible to disable the kms or storage for askar using `enableKms` and `enableStorage`.
- 9f78a6e: refactor: changed the DIF Presentation Exchnage returned credential entry `type` to `claimFormat` to better align with the DC API. In addition the selected credentials type for DIF PEX was changes from an array of credential records, to an object containig the record, claimFormat and disclosed payload
- 8baa7d7: add support for OID4VCI draft 15, including wallet and key attestations. With this we have made changes to several APIs to better align with key attestations, and how credential binding resolving works. Instead of calling the holder binding resolver for each credential that will be requested once, it will in total be called once and you can return multiple keys, or a single key attestation. APIs have been simplified to better align with changes in the OID4VCI protocols, but OID4VCI draft 11 and 13 are still fully supported. Support for dc+sd-jwt format has also been added. Note that there have been incompatible metadata display/claim changes in the metadata structure between draft 14 and 15 and thus if you want to support both draft 15 and older drafts you have to make sure you're handling this correctly (e.g. by creating separate configurations to be used with draft 13 or 15), and make sure you're using dc+sd-jwt with draft and vc+sd-jwt with draft 13.
- decbcac: The mdoc device response now verifies each document separately based on the trusted certificates callback. This ensures only the trusted certificates for that specific document are used. In addition, only ONE document per device response is supported for openid4vp verifications from now on, this is expected behaviour according to ISO 18013-7
- 6c8ab94: Improve the W3cJsonCredential and W3cV2JsonCredential types.
- bc6f0c7: Add support for ESM module syntax.

  - Use `tsdown` to bundle for ESM -> tsdown is based on rust, so it should help with performance
  - Update to `vitest` since jest doesn't work well with ESM -> this should also help with performance
  - Simplify type checking -> just a single type check script instead of one for all packages. This should help with performance.

  NOTE: Since React Native bundles your code, the update to ESM should not cause issues. In addition all latest minor releases of Node 20 and 22 now support requiring ESM modules. This means that even if you project is still a CommonJS project, it can now depend on ESM modules. For this reason Credo is now fully an ESM module.

  Initially we added support for both CJS and ESM in parallel. However this caused issues with some libraries requiring the CJS output, and other the ESM output. Since Credo is only meant to be installed a single time for the dependency injection to work correctly, this resulted in unexpected behavior.

- bd28bba: Updated to Zod 4. Although the public API has not changed, it does impact the error messages and some error structures.
- 0d49804: chore: update the sd-jwt library. The `verification` object returned in the SdJwtVcService has been removed for now because the individual checks are not actually done separately and so was giving an incomplete result. For now you should use the error to determine which part of the verification failed.
- 27f971d: feat: support ISO 18013-7 Draft 2024-03-12.

  This mostly changes the structure of the calculated session transcript bytes for usage with OpenID4VP. This is a breaking change and incompatible with older versions.

### Patch Changes

- 55318b2: The status field is now correctly credentialStatus on W3C VCDM 2.0.
- 2d10ec3: fix: presentation exchange handling when multiple mdocs in presentation definition
- 6d83136: fix: support verification of certificate chain where the root certificate is not included in the certificate chain but present in the trusted certificates
- 1495177: fix: allow a presentation that results in no disclosures
- 2cace9c: The following modules are not experimental anymore:
  - `DcqlModule`
  - `DifPresentationExchangeModule`
  - `SdJwtVcModule`
  - `MdocModule`
  - `TenantsModule`
  - `CheqdModule`
  - `DrpcModule`
  - `OpenId4VcModule`
  - `X509Module`
- 11827cc: allow kid (when not a did) to be combined with x5c/jwk header params in JWT/JWS. This is a pattern commonly used and breaks interop with Credo.
- 9f78a6e: fix: support the case where non-self-signed x509 certificate is in the list of trusted certificates. It also fixes a bug where it would take the incorrect certificates for validation
- 297d209: - Remove usage of Big Number libraries and rely on native implementations
  - By default rely on uncompressed keys instead of compressed (for P256, P384, P521 and K256)
  - Utilze Uint8Array more instead of Buffer (i.e. for internally representing a key)
- 13cd8cb: feat: support node 22
- df7580c: Uses the Issuer Alternative Names extension from @peculiar/x509.
- 617b523: - Added a new package to use `redis` for caching in Node.js
  - Add a new option `allowCache` to a record, which allows to CRUD the cache before calling the storage service
    - This is only set to `true` on the `connectionRecord` and mediation records for now, improving the performance of the mediation flow
- 90caf61: fix: allow purpose to be an empty string in presentation exchange definition
- 0c274fe: feat: add Kms.KnownCoseSignatureAlgorithms to make it easier to work with COSE algorithm identifiers
- 607659a: feat: fetch sd-jwt type metadata
- 44b1866: feat: support verification of x.509 certificate with different hash length than key size (e.g. P384 with SHA256).
- 27f971d: feat: support EdDSA, P384 and P512 for mdoc holder binding
- 2d10ec3: fix: issue where all available credentials were selected for queried DIF PEX definition. Now it only selects `needsCount` credentials, so it won't disclose more credentials than neccesary.
- 90caf61: feat: support mdoc device response containing multiple documents for OpenID4VP presentation
- 9f78a6e: allow A128GCM as allowed value for ECDH encryption
- decbcac: feat: allow extracting the deviceKeyJwk from an mdoc
- 9df09fa: - messagehandler should return undefined if it doesn't want to response with a message
- 0c274fe: feat: support Ed25519 as an algorithm identifier for JWA
- a53fc54: feat: support A128CBC-HS256 encryption algorithm for JWE
- edd2edc: feat(mdoc): support creating device response with multiple mdocs for usage in proximity flow
- e296877: fix: use compressed keys as base58 legacy key id for EC keys
- c5e2a21: Fix native document loader.
- d59e889: feat(core): support sha-512 in Hasher
- 645363d: feat: add support for creating and hosting signed credential issuer metadata
- e80794b: fix: error during shutdown of agent in React Native due to usage of unavailable event method on socket `.once`
- 9f78a6e: feat: add `claimFormat` to `Mdoc`, `MdocDeviceResponse` and `SdJwtVc` to allow for easier type narrowing
- 8be3d67: feat: support `locale` for SD-JWT VC Type Metadata in addition to `lang`. Note that both variablaes are optional now as we don't know if the old or new metadata structure is used

## 0.5.13

### Patch Changes

- 595c3d6: feat: mdoc device response and presentation over oid4vp

## 0.5.12

### Patch Changes

- 3c85565: feat: add config to process didcomm messages concurrently
- 3c85565: feat: add support for Ed25519Signature2020
- 7d51fcb: feat: mdoc-support
- 9756a4a: feat: add direct ecdh-es jwe encryption/decryption

## 0.5.11

## 0.5.10

### Patch Changes

- fa62b74: Add support for Demonstrating Proof of Possesion (DPoP) when receiving credentials using OpenID4VCI

## 0.5.9

## 0.5.8

### Patch Changes

- 3819eb2: Adds support for issuance and verification of SD-JWT VCs using x509 certificates over OpenID4VC, as well as adds support for the `x509_san_uri` and `x509_san_dns` values for `client_id_scheme`. It also adds support for OpenID4VP Draft 20
- 15d0a54: Treat an empty received handshake_protocols array as undefined
- a5235e7: Allow to pass in a key instance when registering a DID jwk, key or peer with num algo 0

## 0.5.7

### Patch Changes

- 352383f: Fix a build issue where the types would reference source code not available in the published NPM package
- 1044c9d: make credential_preview optional on V2CredentialOfferMessage

## 0.5.6

### Patch Changes

- 66e696d: Fix build issue causing error with importing packages in 0.5.5 release

## 0.5.5

### Patch Changes

- 3239ef3: pex query fix
- d548fa4: feat: support new 'DIDCommMessaging' didcomm v2 service type (in addition to older 'DIDComm' service type)
- 482a630: - feat: allow serving dids from did record (#1856)
  - fix: set created at for anoncreds records (#1862)
  - feat: add goal to public api for credential and proof (#1867)
  - fix(oob): only reuse connection if enabled (#1868)
  - fix: issuer id query anoncreds w3c (#1870)
  - feat: sd-jwt issuance without holder binding (#1871)
  - chore: update oid4vci deps (#1873)
  - fix: query for qualified/unqualified forms in revocation notification (#1866)
  - fix: wrong schema id is stored for credentials (#1884)
  - fix: process credential or proof problem report message related to connectionless or out of band exchange (#1859)
  - fix: unqualified indy revRegDefId in migration (#1887)
  - feat: verify SD-JWT Token status list and SD-JWT VC fixes (#1872)
  - fix(anoncreds): combine creds into one proof (#1893)
  - fix: AnonCreds proof requests with unqualified dids (#1891)
  - fix: WebSocket priority in Message Pick Up V2 (#1888)
  - fix: anoncreds predicate only proof with unqualified dids (#1907)
  - feat: add pagination params to storage service (#1883)
  - feat: add message handler middleware and fallback (#1894)

## [0.5.3](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.2...v0.5.3) (2024-05-01)

### Bug Fixes

- allow did document for didcomm without authentication or keyAgreement ([#1848](https://github.com/openwallet-foundation/credo-ts/issues/1848)) ([5d986f0](https://github.com/openwallet-foundation/credo-ts/commit/5d986f0da67de78b4df2ad7ab92eeb2bdf9f2c83))
- store recipient keys by default ([#1847](https://github.com/openwallet-foundation/credo-ts/issues/1847)) ([e9238cf](https://github.com/openwallet-foundation/credo-ts/commit/e9238cfde4d76c5b927f6f76b3529d4c80808a3a))

## [0.5.2](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.1...v0.5.2) (2024-04-26)

### Bug Fixes

- oid4vp can be used separate from idtoken ([#1827](https://github.com/openwallet-foundation/credo-ts/issues/1827)) ([ca383c2](https://github.com/openwallet-foundation/credo-ts/commit/ca383c284e2073992a1fd280fca99bee1c2e19f8))
- remove mediation keys after hangup ([#1843](https://github.com/openwallet-foundation/credo-ts/issues/1843)) ([9c3b950](https://github.com/openwallet-foundation/credo-ts/commit/9c3b9507ec5e33d155cebf9fab97703267b549bd))

### Features

- add disclosures so you know which fields are disclosed ([#1834](https://github.com/openwallet-foundation/credo-ts/issues/1834)) ([6ec43eb](https://github.com/openwallet-foundation/credo-ts/commit/6ec43eb1f539bd8d864d5bbd2ab35459809255ec))
- apply new version of SD JWT package ([#1787](https://github.com/openwallet-foundation/credo-ts/issues/1787)) ([b41e158](https://github.com/openwallet-foundation/credo-ts/commit/b41e158098773d2f59b5b5cfb82cc6be06a57acd))
- did rotate event ([#1840](https://github.com/openwallet-foundation/credo-ts/issues/1840)) ([d16bebb](https://github.com/openwallet-foundation/credo-ts/commit/d16bebb7d63bfbad90cedea3c6b4fb3ec20a4be1))
- queued messages reception time ([#1824](https://github.com/openwallet-foundation/credo-ts/issues/1824)) ([0b4b8dd](https://github.com/openwallet-foundation/credo-ts/commit/0b4b8dd42117eb8e92fcc4be695ff149b49a06c7))
- support invitationDid when creating an invitation ([#1811](https://github.com/openwallet-foundation/credo-ts/issues/1811)) ([e5c6698](https://github.com/openwallet-foundation/credo-ts/commit/e5c66988e75fd9a5f047fd96774c0bf494061cbc))

## [0.5.1](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.0...v0.5.1) (2024-03-28)

### Bug Fixes

- **openid4vc:** several fixes and improvements ([#1795](https://github.com/openwallet-foundation/credo-ts/issues/1795)) ([b83c517](https://github.com/openwallet-foundation/credo-ts/commit/b83c5173070594448d92f801331b3a31c7ac8049))
- remove strict w3c subjectId uri validation ([#1805](https://github.com/openwallet-foundation/credo-ts/issues/1805)) ([65f7611](https://github.com/openwallet-foundation/credo-ts/commit/65f7611b7668d3242b4526831f442c68d6cfbea8))
- unsubscribe from emitter after pickup completion ([#1806](https://github.com/openwallet-foundation/credo-ts/issues/1806)) ([9fb6ae0](https://github.com/openwallet-foundation/credo-ts/commit/9fb6ae0005f11197eefdb864aa8a7cf3b79357f0))

### Features

- credentials api decline offer report ([#1800](https://github.com/openwallet-foundation/credo-ts/issues/1800)) ([15c62a8](https://github.com/openwallet-foundation/credo-ts/commit/15c62a8e20df7189ae8068e3ff42bf7e20a38ad5))

# [0.5.0](https://github.com/openwallet-foundation/credo-ts/compare/v0.4.2...v0.5.0) (2024-03-13)

### Bug Fixes

- abandon proof protocol if presentation fails ([#1610](https://github.com/openwallet-foundation/credo-ts/issues/1610)) ([b2ba7c7](https://github.com/openwallet-foundation/credo-ts/commit/b2ba7c7197139e780cbb95eed77dc0a2ad3b3210))
- **core:** allow string for did document controller ([#1644](https://github.com/openwallet-foundation/credo-ts/issues/1644)) ([ed874ce](https://github.com/openwallet-foundation/credo-ts/commit/ed874ce38ed1a1a0f01b12958e5b14823661b06a))
- **core:** query credential and proof records by correct DIDComm role ([#1780](https://github.com/openwallet-foundation/credo-ts/issues/1780)) ([add7e09](https://github.com/openwallet-foundation/credo-ts/commit/add7e091e845fdaddaf604335f19557f47a31079))
- did:peer:2 creation and parsing ([#1752](https://github.com/openwallet-foundation/credo-ts/issues/1752)) ([7c60918](https://github.com/openwallet-foundation/credo-ts/commit/7c609183b2da16f2a698646ac39b03c2ab44318e))
- jsonld document loader node 18 ([#1454](https://github.com/openwallet-foundation/credo-ts/issues/1454)) ([3656d49](https://github.com/openwallet-foundation/credo-ts/commit/3656d4902fb832e5e75142b1846074d4f39c11a2))
- **present-proof:** isolated tests ([#1696](https://github.com/openwallet-foundation/credo-ts/issues/1696)) ([1d33377](https://github.com/openwallet-foundation/credo-ts/commit/1d333770dcc9e261446b43b5f4cd5626fa7ac4a7))
- presentation submission format ([#1792](https://github.com/openwallet-foundation/credo-ts/issues/1792)) ([1a46e9f](https://github.com/openwallet-foundation/credo-ts/commit/1a46e9f02599ed8b2bf36f5b9d3951d143852f03))
- properly print key class ([#1684](https://github.com/openwallet-foundation/credo-ts/issues/1684)) ([99b801d](https://github.com/openwallet-foundation/credo-ts/commit/99b801dfb6edcd3b7baaa8108ad361be4e05ff67))
- query the record by credential and proof role ([#1784](https://github.com/openwallet-foundation/credo-ts/issues/1784)) ([d2b5cd9](https://github.com/openwallet-foundation/credo-ts/commit/d2b5cd9cbbfa95cbdcde9a4fed3305bab6161faf))
- remove check for DifPresentationExchangeService dependency ([#1702](https://github.com/openwallet-foundation/credo-ts/issues/1702)) ([93d9d8b](https://github.com/openwallet-foundation/credo-ts/commit/93d9d8bb3a93e47197a2c01998807523d783b0bf))
- some log messages ([#1636](https://github.com/openwallet-foundation/credo-ts/issues/1636)) ([d40bfd1](https://github.com/openwallet-foundation/credo-ts/commit/d40bfd1b96001870a3a1553cb9d6faaefe71e364))
- support all minor versions handshake ([#1711](https://github.com/openwallet-foundation/credo-ts/issues/1711)) ([40063e0](https://github.com/openwallet-foundation/credo-ts/commit/40063e06ff6afc139516459e81e85b36195985ca))
- w3c anoncreds ([#1791](https://github.com/openwallet-foundation/credo-ts/issues/1791)) ([913596c](https://github.com/openwallet-foundation/credo-ts/commit/913596c4e843855f77a490428c55daac220bc8c6))
- websocket outbound transport ([#1788](https://github.com/openwallet-foundation/credo-ts/issues/1788)) ([ed06d00](https://github.com/openwallet-foundation/credo-ts/commit/ed06d002c2c3d1f35b6790b8624cda0e506cf7d4))

### Features

- add goal codes to v2 protocols ([#1739](https://github.com/openwallet-foundation/credo-ts/issues/1739)) ([c5c5b85](https://github.com/openwallet-foundation/credo-ts/commit/c5c5b850f27e66f7a2e39acd5fc14267babee208))
- add Multikey as supported vm type ([#1720](https://github.com/openwallet-foundation/credo-ts/issues/1720)) ([5562cb1](https://github.com/openwallet-foundation/credo-ts/commit/5562cb1751643eee16b4bf3304a5178a394a7f15))
- add secp256k1 diddoc and verification method ([#1736](https://github.com/openwallet-foundation/credo-ts/issues/1736)) ([f245386](https://github.com/openwallet-foundation/credo-ts/commit/f245386eef2e0daad7a5c948df29625f60a020ea))
- add some default contexts ([#1741](https://github.com/openwallet-foundation/credo-ts/issues/1741)) ([0bec03c](https://github.com/openwallet-foundation/credo-ts/commit/0bec03c3b97590a1484e8b803401569998655b87))
- add support for key type k256 ([#1722](https://github.com/openwallet-foundation/credo-ts/issues/1722)) ([22d5bff](https://github.com/openwallet-foundation/credo-ts/commit/22d5bffc939f6644f324f6ddba4c8269212e9dc4))
- anoncreds w3c migration ([#1744](https://github.com/openwallet-foundation/credo-ts/issues/1744)) ([d7c2bbb](https://github.com/openwallet-foundation/credo-ts/commit/d7c2bbb4fde57cdacbbf1ed40c6bd1423f7ab015))
- **anoncreds:** issue revocable credentials ([#1427](https://github.com/openwallet-foundation/credo-ts/issues/1427)) ([c59ad59](https://github.com/openwallet-foundation/credo-ts/commit/c59ad59fbe63b6d3760d19030e0f95fb2ea8488a))
- did rotate ([#1699](https://github.com/openwallet-foundation/credo-ts/issues/1699)) ([adc7d4e](https://github.com/openwallet-foundation/credo-ts/commit/adc7d4ecfea9be5f707ab7b50d19dbe7690c6d25))
- did:peer:2 and did:peer:4 support in DID Exchange ([#1550](https://github.com/openwallet-foundation/credo-ts/issues/1550)) ([edf493d](https://github.com/openwallet-foundation/credo-ts/commit/edf493dd7e707543af5bbdbf6daba2b02c74158d))
- **indy-vdr:** register revocation registry definitions and status list ([#1693](https://github.com/openwallet-foundation/credo-ts/issues/1693)) ([ee34fe7](https://github.com/openwallet-foundation/credo-ts/commit/ee34fe71780a0787db96e28575eeedce3b4704bd))
- **mesage-pickup:** option for awaiting completion ([#1755](https://github.com/openwallet-foundation/credo-ts/issues/1755)) ([faa390f](https://github.com/openwallet-foundation/credo-ts/commit/faa390f2e2bb438596b5d9e3a69e1442f551ff1e))
- **openid4vc:** persistance and events ([#1793](https://github.com/openwallet-foundation/credo-ts/issues/1793)) ([f4c386a](https://github.com/openwallet-foundation/credo-ts/commit/f4c386a6ccf8adb829cad30b81d524e6ffddb029))
- optional backup on storage migration ([#1745](https://github.com/openwallet-foundation/credo-ts/issues/1745)) ([81ff63c](https://github.com/openwallet-foundation/credo-ts/commit/81ff63ccf7c71eccf342899d298a780d66045534))
- **present-proof:** add support for aries RFC 510 ([#1676](https://github.com/openwallet-foundation/credo-ts/issues/1676)) ([40c9bb6](https://github.com/openwallet-foundation/credo-ts/commit/40c9bb6e9efe6cceb62c79d34366edf77ba84b0d))
- **presentation-exchange:** added PresentationExchangeService ([#1672](https://github.com/openwallet-foundation/credo-ts/issues/1672)) ([50db5c7](https://github.com/openwallet-foundation/credo-ts/commit/50db5c7d207130b80e38ce5d94afb9e3b96f2fb1))
- **sd-jwt-vc:** Module for Issuer, Holder and verifier ([#1607](https://github.com/openwallet-foundation/credo-ts/issues/1607)) ([ec3182d](https://github.com/openwallet-foundation/credo-ts/commit/ec3182d9934319b761649edb4c80ede2dd46dbd4))
- support short legacy connectionless invitations ([#1705](https://github.com/openwallet-foundation/credo-ts/issues/1705)) ([34a6c9f](https://github.com/openwallet-foundation/credo-ts/commit/34a6c9f185d7b177956e5e2c5d79408e52915136))
- **tenants:** support for tenant storage migration ([#1747](https://github.com/openwallet-foundation/credo-ts/issues/1747)) ([12c617e](https://github.com/openwallet-foundation/credo-ts/commit/12c617efb45d20fda8965b9b4da24c92e975c9a2))

## [0.4.2](https://github.com/hyperledger/aries-framework-javascript/compare/v0.4.1...v0.4.2) (2023-10-05)

### Bug Fixes

- **askar:** throw error if imported wallet exists ([#1593](https://github.com/hyperledger/aries-framework-javascript/issues/1593)) ([c2bb2a5](https://github.com/hyperledger/aries-framework-javascript/commit/c2bb2a52f10add35de883c9a27716db01b9028df))
- **core:** remove node-fetch dependency ([#1578](https://github.com/hyperledger/aries-framework-javascript/issues/1578)) ([9ee2ce7](https://github.com/hyperledger/aries-framework-javascript/commit/9ee2ce7f0913510fc5b36aef1b7eeffb259b4aed))
- do not send package via outdated session ([#1559](https://github.com/hyperledger/aries-framework-javascript/issues/1559)) ([de6a735](https://github.com/hyperledger/aries-framework-javascript/commit/de6a735a900b6d7444b17d79e63acaca19cb812a))
- duplicate service ids in connections protocol ([#1589](https://github.com/hyperledger/aries-framework-javascript/issues/1589)) ([dd75be8](https://github.com/hyperledger/aries-framework-javascript/commit/dd75be88c4e257b6ca76868ceaeb3a8b7d67c185))
- implicit invitation to specific service ([#1592](https://github.com/hyperledger/aries-framework-javascript/issues/1592)) ([4071dc9](https://github.com/hyperledger/aries-framework-javascript/commit/4071dc97b8ca779e6def3711a538ae821e1e513c))
- log and throw on WebSocket sending errors ([#1573](https://github.com/hyperledger/aries-framework-javascript/issues/1573)) ([11050af](https://github.com/hyperledger/aries-framework-javascript/commit/11050afc7965adfa9b00107ba34abfbe3afaf874))
- **oob:** support oob with connection and messages ([#1558](https://github.com/hyperledger/aries-framework-javascript/issues/1558)) ([9732ce4](https://github.com/hyperledger/aries-framework-javascript/commit/9732ce436a0ddee8760b02ac5182e216a75176c2))
- service validation in OOB invitation objects ([#1575](https://github.com/hyperledger/aries-framework-javascript/issues/1575)) ([91a9434](https://github.com/hyperledger/aries-framework-javascript/commit/91a9434efd53ccbaf80f5613cd908913ad3b806b))
- update tsyringe for ts 5 support ([#1588](https://github.com/hyperledger/aries-framework-javascript/issues/1588)) ([296955b](https://github.com/hyperledger/aries-framework-javascript/commit/296955b3a648416ac6b502da05a10001920af222))

### Features

- allow connection invitation encoded in oob url param ([#1583](https://github.com/hyperledger/aries-framework-javascript/issues/1583)) ([9d789fa](https://github.com/hyperledger/aries-framework-javascript/commit/9d789fa4e9d159312872f45089d73609eb3d6835))

## [0.4.1](https://github.com/hyperledger/aries-framework-javascript/compare/v0.4.0...v0.4.1) (2023-08-28)

### Bug Fixes

- create message subscription first ([#1549](https://github.com/hyperledger/aries-framework-javascript/issues/1549)) ([93276de](https://github.com/hyperledger/aries-framework-javascript/commit/93276debeff1e56c9803e7700875c4254a48236b))
- force did:key resolver/registrar presence ([#1535](https://github.com/hyperledger/aries-framework-javascript/issues/1535)) ([aaa13dc](https://github.com/hyperledger/aries-framework-javascript/commit/aaa13dc77d6d5133cd02e768e4173462fa65064a))
- listen to incoming messages on agent initialize not constructor ([#1542](https://github.com/hyperledger/aries-framework-javascript/issues/1542)) ([8f2d593](https://github.com/hyperledger/aries-framework-javascript/commit/8f2d593bcda0bb2d7bea25ad06b9e37784961997))
- priority sorting for didcomm services ([#1555](https://github.com/hyperledger/aries-framework-javascript/issues/1555)) ([80c37b3](https://github.com/hyperledger/aries-framework-javascript/commit/80c37b30eb9ac3b438288e14c252f79f619dd12f))
- race condition singleton records ([#1495](https://github.com/hyperledger/aries-framework-javascript/issues/1495)) ([6c2dda5](https://github.com/hyperledger/aries-framework-javascript/commit/6c2dda544bf5f5d3a972a778c389340da6df97c4))
- **transport:** Use connection in WebSocket ID ([#1551](https://github.com/hyperledger/aries-framework-javascript/issues/1551)) ([8d2057f](https://github.com/hyperledger/aries-framework-javascript/commit/8d2057f3fe6f3ba236ba5a811b57a7256eae92bf))

### Features

- **anoncreds:** auto create link secret ([#1521](https://github.com/hyperledger/aries-framework-javascript/issues/1521)) ([c6f03e4](https://github.com/hyperledger/aries-framework-javascript/commit/c6f03e49d79a33b1c4b459cef11add93dee051d0))
- oob without handhsake improvements and routing ([#1511](https://github.com/hyperledger/aries-framework-javascript/issues/1511)) ([9e69cf4](https://github.com/hyperledger/aries-framework-javascript/commit/9e69cf441a75bf7a3c5556cf59e730ee3fce8c28))
- support askar profiles for multi-tenancy ([#1538](https://github.com/hyperledger/aries-framework-javascript/issues/1538)) ([e448a2a](https://github.com/hyperledger/aries-framework-javascript/commit/e448a2a58dddff2cdf80c4549ea2d842a54b43d1))
- **w3c:** add convenience methods to vc and vp ([#1477](https://github.com/hyperledger/aries-framework-javascript/issues/1477)) ([83cbfe3](https://github.com/hyperledger/aries-framework-javascript/commit/83cbfe38e788366b616dc244fe34cc49a5a4d331))

# [0.4.0](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.3...v0.4.0) (2023-06-03)

### Bug Fixes

- connection id in sessions for new connections ([#1383](https://github.com/hyperledger/aries-framework-javascript/issues/1383)) ([0351eec](https://github.com/hyperledger/aries-framework-javascript/commit/0351eec52a9f5e581508819df3005be7b995e59e))
- **connections:** store imageUrl when using DIDExchange ([#1433](https://github.com/hyperledger/aries-framework-javascript/issues/1433)) ([66afda2](https://github.com/hyperledger/aries-framework-javascript/commit/66afda2fe7311977047928e0b1c857ed2c5602c7))
- **core:** repository event when calling deleteById ([#1356](https://github.com/hyperledger/aries-framework-javascript/issues/1356)) ([953069a](https://github.com/hyperledger/aries-framework-javascript/commit/953069a785f2a6b8d1e11123aab3a09aab1e65ff))
- create new socket if socket state is 'closing' ([#1337](https://github.com/hyperledger/aries-framework-javascript/issues/1337)) ([da8f2ad](https://github.com/hyperledger/aries-framework-javascript/commit/da8f2ad36c386497b16075790a364faae50fcd47))
- Emit RoutingCreated event for mediator routing record ([#1445](https://github.com/hyperledger/aries-framework-javascript/issues/1445)) ([4145957](https://github.com/hyperledger/aries-framework-javascript/commit/414595727d611ff774c4f404a4eeea509cf03a71))
- imports from core ([#1303](https://github.com/hyperledger/aries-framework-javascript/issues/1303)) ([3e02227](https://github.com/hyperledger/aries-framework-javascript/commit/3e02227a7b23677e9886eb1c03d1a3ec154947a9))
- isNewSocket logic ([#1355](https://github.com/hyperledger/aries-framework-javascript/issues/1355)) ([18abb18](https://github.com/hyperledger/aries-framework-javascript/commit/18abb18316f155d0375af477dedef9cdfdada70e))
- issuance with unqualified identifiers ([#1431](https://github.com/hyperledger/aries-framework-javascript/issues/1431)) ([de90caf](https://github.com/hyperledger/aries-framework-javascript/commit/de90cafb8d12b7a940f881184cd745c4b5043cbc))
- jsonld credential format identifier version ([#1412](https://github.com/hyperledger/aries-framework-javascript/issues/1412)) ([c46a6b8](https://github.com/hyperledger/aries-framework-javascript/commit/c46a6b81b8a1e28e05013c27ffe2eeaee4724130))
- loosen base64 validation ([#1312](https://github.com/hyperledger/aries-framework-javascript/issues/1312)) ([af384e8](https://github.com/hyperledger/aries-framework-javascript/commit/af384e8a92f877c647999f9356b72a8017308230))
- registered connection problem report message handler ([#1462](https://github.com/hyperledger/aries-framework-javascript/issues/1462)) ([d2d8ee0](https://github.com/hyperledger/aries-framework-javascript/commit/d2d8ee09c4eb6c050660b2bf9973195fd531df18))
- seed and private key validation and return type in registrars ([#1324](https://github.com/hyperledger/aries-framework-javascript/issues/1324)) ([c0e5339](https://github.com/hyperledger/aries-framework-javascript/commit/c0e5339edfa32df92f23fb9c920796b4b59adf52))
- set updateAt on records when updating a record ([#1272](https://github.com/hyperledger/aries-framework-javascript/issues/1272)) ([2669d7d](https://github.com/hyperledger/aries-framework-javascript/commit/2669d7dd3d7c0ddfd1108dfd65e6115dd3418500))
- thread id improvements ([#1311](https://github.com/hyperledger/aries-framework-javascript/issues/1311)) ([229ed1b](https://github.com/hyperledger/aries-framework-javascript/commit/229ed1b9540ca0c9380b5cca6c763fefd6628960))

- refactor!: remove Dispatcher.registerMessageHandler (#1354) ([78ecf1e](https://github.com/hyperledger/aries-framework-javascript/commit/78ecf1ed959c9daba1c119d03f4596f1db16c57c)), closes [#1354](https://github.com/hyperledger/aries-framework-javascript/issues/1354)
- refactor!: set default outbound content type to didcomm v1 (#1314) ([4ab3b54](https://github.com/hyperledger/aries-framework-javascript/commit/4ab3b54e9db630a6ba022af6becdd7276692afc5)), closes [#1314](https://github.com/hyperledger/aries-framework-javascript/issues/1314)
- feat!: add data, cache and temp dirs to FileSystem (#1306) ([ff5596d](https://github.com/hyperledger/aries-framework-javascript/commit/ff5596d0631e93746494c017797d0191b6bdb0b1)), closes [#1306](https://github.com/hyperledger/aries-framework-javascript/issues/1306)

### Features

- 0.4.0 migration script ([#1392](https://github.com/hyperledger/aries-framework-javascript/issues/1392)) ([bc5455f](https://github.com/hyperledger/aries-framework-javascript/commit/bc5455f7b42612a2b85e504bc6ddd36283a42bfa))
- add anoncreds-rs package ([#1275](https://github.com/hyperledger/aries-framework-javascript/issues/1275)) ([efe0271](https://github.com/hyperledger/aries-framework-javascript/commit/efe0271198f21f1307df0f934c380f7a5c720b06))
- Add cheqd-sdk module ([#1334](https://github.com/hyperledger/aries-framework-javascript/issues/1334)) ([b38525f](https://github.com/hyperledger/aries-framework-javascript/commit/b38525f3433e50418ea149949108b4218ac9ba2a))
- add fetch indy schema method ([#1290](https://github.com/hyperledger/aries-framework-javascript/issues/1290)) ([1d782f5](https://github.com/hyperledger/aries-framework-javascript/commit/1d782f54bbb4abfeb6b6db6cd4f7164501b6c3d9))
- add initial askar package ([#1211](https://github.com/hyperledger/aries-framework-javascript/issues/1211)) ([f18d189](https://github.com/hyperledger/aries-framework-javascript/commit/f18d1890546f7d66571fe80f2f3fc1fead1cd4c3))
- add message pickup module ([#1413](https://github.com/hyperledger/aries-framework-javascript/issues/1413)) ([a8439db](https://github.com/hyperledger/aries-framework-javascript/commit/a8439db90fd11e014b457db476e8327b6ced6358))
- added endpoint setter to agent InitConfig ([#1278](https://github.com/hyperledger/aries-framework-javascript/issues/1278)) ([1d487b1](https://github.com/hyperledger/aries-framework-javascript/commit/1d487b1a7e11b3f18b5229ba580bd035a7f564a0))
- allow sending problem report when declining a proof request ([#1408](https://github.com/hyperledger/aries-framework-javascript/issues/1408)) ([b35fec4](https://github.com/hyperledger/aries-framework-javascript/commit/b35fec433f8fab513be2b8b6d073f23c6371b2ee))
- **anoncreds:** add legacy indy credential format ([#1220](https://github.com/hyperledger/aries-framework-javascript/issues/1220)) ([13f3740](https://github.com/hyperledger/aries-framework-javascript/commit/13f374079262168f90ec7de7c3393beb9651295c))
- **anoncreds:** legacy indy proof format service ([#1283](https://github.com/hyperledger/aries-framework-javascript/issues/1283)) ([c72fd74](https://github.com/hyperledger/aries-framework-javascript/commit/c72fd7416f2c1bc0497a84036e16adfa80585e49))
- **anoncreds:** store method name in records ([#1387](https://github.com/hyperledger/aries-framework-javascript/issues/1387)) ([47636b4](https://github.com/hyperledger/aries-framework-javascript/commit/47636b4a08ffbfa9a3f2a5a3c5aebda44f7d16c8))
- **askar:** import/export wallet support for SQLite ([#1377](https://github.com/hyperledger/aries-framework-javascript/issues/1377)) ([19cefa5](https://github.com/hyperledger/aries-framework-javascript/commit/19cefa54596a4e4848bdbe89306a884a5ce2e991))
- basic message pthid/thid support ([#1381](https://github.com/hyperledger/aries-framework-javascript/issues/1381)) ([f27fb99](https://github.com/hyperledger/aries-framework-javascript/commit/f27fb9921e11e5bcd654611d97d9fa1c446bc2d5))
- **cache:** add caching interface ([#1229](https://github.com/hyperledger/aries-framework-javascript/issues/1229)) ([25b2bcf](https://github.com/hyperledger/aries-framework-javascript/commit/25b2bcf81648100b572784e4489a288cc9da0557))
- **core:** add W3cCredentialsApi ([c888736](https://github.com/hyperledger/aries-framework-javascript/commit/c888736cb6b51014e23f5520fbc4074cf0e49e15))
- default return route ([#1327](https://github.com/hyperledger/aries-framework-javascript/issues/1327)) ([dbfebb4](https://github.com/hyperledger/aries-framework-javascript/commit/dbfebb4720da731dbe11efdccdd061d1da3d1323))
- **indy-vdr:** add indy-vdr package and indy vdr pool ([#1160](https://github.com/hyperledger/aries-framework-javascript/issues/1160)) ([e8d6ac3](https://github.com/hyperledger/aries-framework-javascript/commit/e8d6ac31a8e18847d99d7998bd7658439e48875b))
- **oob:** implicit invitations ([#1348](https://github.com/hyperledger/aries-framework-javascript/issues/1348)) ([fd13bb8](https://github.com/hyperledger/aries-framework-javascript/commit/fd13bb87a9ce9efb73bd780bd076b1da867688c5))
- **openid4vc-client:** openid authorization flow ([#1384](https://github.com/hyperledger/aries-framework-javascript/issues/1384)) ([996c08f](https://github.com/hyperledger/aries-framework-javascript/commit/996c08f8e32e58605408f5ed5b6d8116cea3b00c))
- **openid4vc-client:** pre-authorized ([#1243](https://github.com/hyperledger/aries-framework-javascript/issues/1243)) ([3d86e78](https://github.com/hyperledger/aries-framework-javascript/commit/3d86e78a4df87869aa5df4e28b79cd91787b61fb))
- **openid4vc:** jwt format and more crypto ([#1472](https://github.com/hyperledger/aries-framework-javascript/issues/1472)) ([bd4932d](https://github.com/hyperledger/aries-framework-javascript/commit/bd4932d34f7314a6d49097b6460c7570e1ebc7a8))
- optional routing for legacy connectionless invitation ([#1271](https://github.com/hyperledger/aries-framework-javascript/issues/1271)) ([7f65ba9](https://github.com/hyperledger/aries-framework-javascript/commit/7f65ba999ad1f49065d24966a1d7f3b82264ea55))
- outbound message send via session ([#1335](https://github.com/hyperledger/aries-framework-javascript/issues/1335)) ([582c711](https://github.com/hyperledger/aries-framework-javascript/commit/582c711728db12b7d38a0be2e9fa78dbf31b34c6))
- **proofs:** sort credentials based on revocation ([#1225](https://github.com/hyperledger/aries-framework-javascript/issues/1225)) ([0f6d231](https://github.com/hyperledger/aries-framework-javascript/commit/0f6d2312471efab20f560782c171434f907b6b9d))
- support for did:jwk and p-256, p-384, p-512 ([#1446](https://github.com/hyperledger/aries-framework-javascript/issues/1446)) ([700d3f8](https://github.com/hyperledger/aries-framework-javascript/commit/700d3f89728ce9d35e22519e505d8203a4c9031e))
- support more key types in jws service ([#1453](https://github.com/hyperledger/aries-framework-javascript/issues/1453)) ([8a3f03e](https://github.com/hyperledger/aries-framework-javascript/commit/8a3f03eb0dffcf46635556defdcebe1d329cf428))

### BREAKING CHANGES

- `Dispatcher.registerMessageHandler` has been removed in favour of `MessageHandlerRegistry.registerMessageHandler`. If you want to register message handlers in an extension module, you can use directly `agentContext.dependencyManager.registerMessageHandlers`.

Signed-off-by: Ariel Gentile <gentilester@gmail.com>

- Agent default outbound content type has been changed to DIDComm V1. If you want to use former behaviour, you can do it so by manually setting `didcommMimeType` in `Agent`'s init config:

```
  const agent = new Agent({ config: {
     ...
     didCommMimeType: DidCommMimeType.V0
  }, ...  })
```

- Agent-produced files will now be divided in different system paths depending on their nature: data, temp and cache. Previously, they were located at a single location, defaulting to a temporary directory.

If you specified a custom path in `FileSystem` object constructor, you now must provide an object containing `baseDataPath`, `baseTempPath` and `baseCachePath`. They can point to the same path, although it's recommended to specify different path to avoid future file clashes.

## [0.3.3](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.2...v0.3.3) (2023-01-18)

### Bug Fixes

- fix typing issues with typescript 4.9 ([#1214](https://github.com/hyperledger/aries-framework-javascript/issues/1214)) ([087980f](https://github.com/hyperledger/aries-framework-javascript/commit/087980f1adf3ee0bc434ca9782243a62c6124444))

### Features

- adding trust ping events and trust ping command ([#1182](https://github.com/hyperledger/aries-framework-javascript/issues/1182)) ([fd006f2](https://github.com/hyperledger/aries-framework-javascript/commit/fd006f262a91f901e7f8a9c6e6882ea178230005))
- **indy-sdk:** add indy-sdk package ([#1200](https://github.com/hyperledger/aries-framework-javascript/issues/1200)) ([9933b35](https://github.com/hyperledger/aries-framework-javascript/commit/9933b35a6aa4524caef8a885e71b742cd0d7186b))

## [0.3.2](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.1...v0.3.2) (2023-01-04)

### Bug Fixes

- **credentials:** typing if no modules provided ([#1188](https://github.com/hyperledger/aries-framework-javascript/issues/1188)) ([541356e](https://github.com/hyperledger/aries-framework-javascript/commit/541356e866bcd3ce06c69093d8cb6100dca4d09f))

## [0.3.1](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.0...v0.3.1) (2022-12-27)

### Bug Fixes

- missing migration script and exports ([#1184](https://github.com/hyperledger/aries-framework-javascript/issues/1184)) ([460510d](https://github.com/hyperledger/aries-framework-javascript/commit/460510db43a7c63fd8dc1c3614be03fd8772f63c))

# [0.3.0](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.5...v0.3.0) (2022-12-22)

### Bug Fixes

- **connections:** do not log AgentContext object ([#1085](https://github.com/hyperledger/aries-framework-javascript/issues/1085)) ([ef20f1e](https://github.com/hyperledger/aries-framework-javascript/commit/ef20f1ef420e5345825cc9e79f52ecfb191489fc))
- **connections:** use new did for each connection from reusable invitation ([#1174](https://github.com/hyperledger/aries-framework-javascript/issues/1174)) ([c0569b8](https://github.com/hyperledger/aries-framework-javascript/commit/c0569b88c27ee7785cf150ee14a5f9ebcc99898b))
- credential values encoding ([#1157](https://github.com/hyperledger/aries-framework-javascript/issues/1157)) ([0e89e6c](https://github.com/hyperledger/aries-framework-javascript/commit/0e89e6c9f4a3cdbf98c5d85de2e015becdc3e1fc))
- expose AttachmentData and DiscoverFeaturesEvents ([#1146](https://github.com/hyperledger/aries-framework-javascript/issues/1146)) ([e48f481](https://github.com/hyperledger/aries-framework-javascript/commit/e48f481024810a0eba17e32b995a8db0730bbcb1))
- expose OutOfBandEvents ([#1151](https://github.com/hyperledger/aries-framework-javascript/issues/1151)) ([3c040b6](https://github.com/hyperledger/aries-framework-javascript/commit/3c040b68e0c8a7f5625df427a2ace28f0223bfbc))
- invalid injection symbols in W3cCredService ([#786](https://github.com/hyperledger/aries-framework-javascript/issues/786)) ([38cb106](https://github.com/hyperledger/aries-framework-javascript/commit/38cb1065e6fbf46c676c7ad52e160b721cb1b4e6))
- **problem-report:** proper string interpolation ([#1120](https://github.com/hyperledger/aries-framework-javascript/issues/1120)) ([c4e9679](https://github.com/hyperledger/aries-framework-javascript/commit/c4e96799d8390225ba5aaecced19c79ec1f12fa8))
- **proofs:** await shouldAutoRespond to correctly handle the check ([#1116](https://github.com/hyperledger/aries-framework-javascript/issues/1116)) ([f294129](https://github.com/hyperledger/aries-framework-javascript/commit/f294129821cd6fcb9b82d875f19cab5a63310b23))
- remove sensitive information from agent config toJSON() method ([#1112](https://github.com/hyperledger/aries-framework-javascript/issues/1112)) ([427a80f](https://github.com/hyperledger/aries-framework-javascript/commit/427a80f7759e029222119cf815a866fe9899a170))
- **routing:** add connection type on mediation grant ([#1147](https://github.com/hyperledger/aries-framework-javascript/issues/1147)) ([979c695](https://github.com/hyperledger/aries-framework-javascript/commit/979c69506996fb1853e200b53d052d474f497bf1))
- **routing:** async message pickup on init ([#1093](https://github.com/hyperledger/aries-framework-javascript/issues/1093)) ([15cfd91](https://github.com/hyperledger/aries-framework-javascript/commit/15cfd91d1c6ba8e3f8355db4c4941fcbd85382ac))
- unable to resolve nodejs document loader in react native environment ([#1003](https://github.com/hyperledger/aries-framework-javascript/issues/1003)) ([5cdcfa2](https://github.com/hyperledger/aries-framework-javascript/commit/5cdcfa203e6d457f74250028678dbc3393d8eb5c))
- use custom document loader in jsonld.frame ([#1119](https://github.com/hyperledger/aries-framework-javascript/issues/1119)) ([36d4656](https://github.com/hyperledger/aries-framework-javascript/commit/36d465669c6714b00167b17fe2924f3c53b5fa68))
- **vc:** change pubKey input from Buffer to Uint8Array ([#935](https://github.com/hyperledger/aries-framework-javascript/issues/935)) ([80c3740](https://github.com/hyperledger/aries-framework-javascript/commit/80c3740f625328125fe8121035f2d83ce1dee6a5))

- refactor!: rename Handler to MessageHandler (#1161) ([5e48696](https://github.com/hyperledger/aries-framework-javascript/commit/5e48696ec16d88321f225628e6cffab243718b4c)), closes [#1161](https://github.com/hyperledger/aries-framework-javascript/issues/1161)
- feat!: use did:key in protocols by default (#1149) ([9f10da8](https://github.com/hyperledger/aries-framework-javascript/commit/9f10da85d8739f7be6c5e6624ba5f53a1d6a3116)), closes [#1149](https://github.com/hyperledger/aries-framework-javascript/issues/1149)
- feat(action-menu)!: move to separate package (#1049) ([e0df0d8](https://github.com/hyperledger/aries-framework-javascript/commit/e0df0d884b1a7816c7c638406606e45f6e169ff4)), closes [#1049](https://github.com/hyperledger/aries-framework-javascript/issues/1049)
- feat(question-answer)!: separate logic to a new module (#1040) ([97d3073](https://github.com/hyperledger/aries-framework-javascript/commit/97d3073aa9300900740c3e8aee8233d38849293d)), closes [#1040](https://github.com/hyperledger/aries-framework-javascript/issues/1040)
- feat!: agent module registration api (#955) ([82a17a3](https://github.com/hyperledger/aries-framework-javascript/commit/82a17a3a1eff61008b2e91695f6527501fe44237)), closes [#955](https://github.com/hyperledger/aries-framework-javascript/issues/955)
- feat!: Discover Features V2 (#991) ([273e353](https://github.com/hyperledger/aries-framework-javascript/commit/273e353f4b36ab5d2420356eb3a53dcfb1c59ec6)), closes [#991](https://github.com/hyperledger/aries-framework-javascript/issues/991)
- refactor!: module to api and module config (#943) ([7cbccb1](https://github.com/hyperledger/aries-framework-javascript/commit/7cbccb1ce9dae2cb1e4887220898f2f74cca8dbe)), closes [#943](https://github.com/hyperledger/aries-framework-javascript/issues/943)
- refactor!: add agent context (#920) ([b47cfcb](https://github.com/hyperledger/aries-framework-javascript/commit/b47cfcba1450cd1d6839bf8192d977bfe33f1bb0)), closes [#920](https://github.com/hyperledger/aries-framework-javascript/issues/920)

### Features

- add agent context provider ([#921](https://github.com/hyperledger/aries-framework-javascript/issues/921)) ([a1b1e5a](https://github.com/hyperledger/aries-framework-javascript/commit/a1b1e5a22fd4ab9ef593b5cd7b3c710afcab3142))
- add base agent class ([#922](https://github.com/hyperledger/aries-framework-javascript/issues/922)) ([113a575](https://github.com/hyperledger/aries-framework-javascript/commit/113a5756ed1b630b3c05929d79f6afcceae4fa6a))
- add dynamic suite and signing provider ([#949](https://github.com/hyperledger/aries-framework-javascript/issues/949)) ([ab8b8ef](https://github.com/hyperledger/aries-framework-javascript/commit/ab8b8ef1357c7a8dc338eaea16b20d93a0c92d4f))
- add indynamespace for ledger id for anoncreds ([#965](https://github.com/hyperledger/aries-framework-javascript/issues/965)) ([df3777e](https://github.com/hyperledger/aries-framework-javascript/commit/df3777ee394211a401940bf27b3e5a9e1688f6b2))
- add present proof v2 ([#979](https://github.com/hyperledger/aries-framework-javascript/issues/979)) ([f38ac05](https://github.com/hyperledger/aries-framework-javascript/commit/f38ac05875e38b6cc130bcb9f603e82657aabe9c))
- bbs createKey, sign and verify ([#684](https://github.com/hyperledger/aries-framework-javascript/issues/684)) ([5f91738](https://github.com/hyperledger/aries-framework-javascript/commit/5f91738337fac1efbbb4597e7724791e542f0762))
- **bbs:** extract bbs logic into separate module ([#1035](https://github.com/hyperledger/aries-framework-javascript/issues/1035)) ([991151b](https://github.com/hyperledger/aries-framework-javascript/commit/991151bfff829fa11cd98a1951be9b54a77385a8))
- **dids:** add did registrar ([#953](https://github.com/hyperledger/aries-framework-javascript/issues/953)) ([93f3c93](https://github.com/hyperledger/aries-framework-javascript/commit/93f3c93310f9dae032daa04a920b7df18e2f8a65))
- fetch verification method types by proof type ([#913](https://github.com/hyperledger/aries-framework-javascript/issues/913)) ([ed69dac](https://github.com/hyperledger/aries-framework-javascript/commit/ed69dac7784feea7abe430ad685911faa477fa11))
- issue credentials v2 (W3C/JSON-LD) ([#1092](https://github.com/hyperledger/aries-framework-javascript/issues/1092)) ([574e6a6](https://github.com/hyperledger/aries-framework-javascript/commit/574e6a62ebbd77902c50da821afdfd1b1558abe7))
- jsonld-credential support ([#718](https://github.com/hyperledger/aries-framework-javascript/issues/718)) ([ea34c47](https://github.com/hyperledger/aries-framework-javascript/commit/ea34c4752712efecf3367c5a5fc4b06e66c1e9d7))
- **ledger:** smart schema and credential definition registration ([#900](https://github.com/hyperledger/aries-framework-javascript/issues/900)) ([1e708e9](https://github.com/hyperledger/aries-framework-javascript/commit/1e708e9aeeb63977a7305999a5027d9743a56f91))
- **oob:** receive Invitation with timeout ([#1156](https://github.com/hyperledger/aries-framework-javascript/issues/1156)) ([9352fa5](https://github.com/hyperledger/aries-framework-javascript/commit/9352fa5eea1e01d29acd0757298398aac45fcab2))
- **proofs:** add getRequestedCredentialsForProofRequest ([#1028](https://github.com/hyperledger/aries-framework-javascript/issues/1028)) ([26bb9c9](https://github.com/hyperledger/aries-framework-javascript/commit/26bb9c9989a97bf22859a7eccbeabc632521a6c2))
- **proofs:** delete associated didcomm messages ([#1021](https://github.com/hyperledger/aries-framework-javascript/issues/1021)) ([dba46c3](https://github.com/hyperledger/aries-framework-javascript/commit/dba46c3bc3a1d6b5669f296f0c45cd03dc2294b1))
- **proofs:** proof negotiation ([#1131](https://github.com/hyperledger/aries-framework-javascript/issues/1131)) ([c752461](https://github.com/hyperledger/aries-framework-javascript/commit/c75246147ffc6be3c815c66b0a7ad66e48996568))
- **proofs:** proofs module migration script for 0.3.0 ([#1020](https://github.com/hyperledger/aries-framework-javascript/issues/1020)) ([5e9e0fc](https://github.com/hyperledger/aries-framework-javascript/commit/5e9e0fcc7f13b8a27e35761464c8fd970c17d28c))
- remove keys on mediator when deleting connections ([#1143](https://github.com/hyperledger/aries-framework-javascript/issues/1143)) ([1af57fd](https://github.com/hyperledger/aries-framework-javascript/commit/1af57fde5016300e243eafbbdea5ea26bd8ef313))
- **routing:** add reconnection parameters to RecipientModuleConfig ([#1070](https://github.com/hyperledger/aries-framework-javascript/issues/1070)) ([d4fd1ae](https://github.com/hyperledger/aries-framework-javascript/commit/d4fd1ae16dc1fd99b043835b97b33f4baece6790))
- **tenants:** initial tenants module ([#932](https://github.com/hyperledger/aries-framework-javascript/issues/932)) ([7cbd08c](https://github.com/hyperledger/aries-framework-javascript/commit/7cbd08c9bb4b14ab2db92b0546d6fcb520f5fec9))
- **tenants:** tenant lifecycle ([#942](https://github.com/hyperledger/aries-framework-javascript/issues/942)) ([adfa65b](https://github.com/hyperledger/aries-framework-javascript/commit/adfa65b13152a980ba24b03082446e91d8ec5b37))
- **vc:** delete w3c credential record ([#886](https://github.com/hyperledger/aries-framework-javascript/issues/886)) ([be37011](https://github.com/hyperledger/aries-framework-javascript/commit/be37011c139c5cc69fc591060319d8c373e9508b))
- **w3c:** add custom document loader option ([#1159](https://github.com/hyperledger/aries-framework-javascript/issues/1159)) ([ff6abdf](https://github.com/hyperledger/aries-framework-javascript/commit/ff6abdfc4e8ca64dd5a3b9859474bfc09e1a6c21))

### BREAKING CHANGES

- Handler has been renamed to MessageHandler to be more descriptive, along with related types and methods. This means:

Handler is now MessageHandler
HandlerInboundMessage is now MessageHandlerInboundMessage
Dispatcher.registerHandler is now Dispatcher.registerMessageHandlers

- `useDidKeyInProtocols` configuration parameter is now enabled by default. If your agent only interacts with modern agents (e.g. Credo 0.2.5 and newer) this will not represent any issue. Otherwise it is safer to explicitly set it to `false`. However, keep in mind that we expect this setting to be deprecated in the future, so we encourage you to update all your agents to use did:key.
- action-menu module has been removed from the core and moved to a separate package. To integrate it in an Agent instance, it can be injected in constructor like this:

```ts
const agent = new Agent({
  config: {
    /* config */
  },
  dependencies: agentDependencies,
  modules: {
    actionMenu: new ActionMenuModule(),
    /* other custom modules */
  },
});
```

Then, module API can be accessed in `agent.modules.actionMenu`.

- question-answer module has been removed from the core and moved to a separate package. To integrate it in an Agent instance, it can be injected in constructor like this:

```ts
const agent = new Agent({
  config: {
    /* config */
  },
  dependencies: agentDependencies,
  modules: {
    questionAnswer: new QuestionAnswerModule(),
    /* other custom modules */
  },
});
```

Then, module API can be accessed in `agent.modules.questionAnswer`.

- custom modules have been moved to the .modules namespace. In addition the agent constructor has been updated to a single options object that contains the `config` and `dependencies` properties. Instead of constructing the agent like this:

```ts
const agent = new Agent(
  {
    /* config */
  },
  agentDependencies
);
```

You should now construct it like this:

```ts
const agent = new Agent({
  config: {
    /* config */
  },
  dependencies: agentDependencies,
});
```

This allows for the new custom modules to be defined in the agent constructor.

- - `queryFeatures` method parameters have been unified to a single `QueryFeaturesOptions` object that requires specification of Discover Features protocol to be used.

* `isProtocolSupported` has been replaced by the more general synchronous mode of `queryFeatures`, which works when `awaitDisclosures` in options is set. Instead of returning a boolean, it returns an object with matching features
* Custom modules implementing protocols must register them in Feature Registry in order to let them be discovered by other agents (this can be done in module `register(dependencyManager, featureRegistry)` method)

- All module api classes have been renamed from `XXXModule` to `XXXApi`. A module now represents a module plugin, and is separate from the API of a module. If you previously imported e.g. the `CredentialsModule` class, you should now import the `CredentialsApi` class
- To make AFJ multi-tenancy ready, all services and repositories have been made stateless. A new `AgentContext` is introduced that holds the current context, which is passed to each method call. The public API hasn't been affected, but due to the large impact of this change it is marked as breaking.

## [0.2.5](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.4...v0.2.5) (2022-10-13)

### Bug Fixes

- **oob:** allow encoding in content type header ([#1037](https://github.com/hyperledger/aries-framework-javascript/issues/1037)) ([e1d6592](https://github.com/hyperledger/aries-framework-javascript/commit/e1d6592b818bc4348078ca6593eea4641caafae5))
- **oob:** set connection alias when creating invitation ([#1047](https://github.com/hyperledger/aries-framework-javascript/issues/1047)) ([7be979a](https://github.com/hyperledger/aries-framework-javascript/commit/7be979a74b86c606db403c8df04cfc8be2aae249))

### Features

- connection type ([#994](https://github.com/hyperledger/aries-framework-javascript/issues/994)) ([0d14a71](https://github.com/hyperledger/aries-framework-javascript/commit/0d14a7157e2118592829109dbc5c793faee1e201))
- expose findAllByQuery method in modules and services ([#1044](https://github.com/hyperledger/aries-framework-javascript/issues/1044)) ([9dd95e8](https://github.com/hyperledger/aries-framework-javascript/commit/9dd95e81770d3140558196d2b5b508723f918f04))
- improve sending error handling ([#1045](https://github.com/hyperledger/aries-framework-javascript/issues/1045)) ([a230841](https://github.com/hyperledger/aries-framework-javascript/commit/a230841aa99102bcc8b60aa2a23040f13a929a6c))
- possibility to set masterSecretId inside of WalletConfig ([#1043](https://github.com/hyperledger/aries-framework-javascript/issues/1043)) ([8a89ad2](https://github.com/hyperledger/aries-framework-javascript/commit/8a89ad2624922e5e5455f8881d1ccc656d6b33ec))
- use did:key flag ([#1029](https://github.com/hyperledger/aries-framework-javascript/issues/1029)) ([8efade5](https://github.com/hyperledger/aries-framework-javascript/commit/8efade5b2a885f0767ac8b10cba8582fe9ff486a))

## [0.2.4](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.3...v0.2.4) (2022-09-10)

### Bug Fixes

- avoid crash when an unexpected message arrives ([#1019](https://github.com/hyperledger/aries-framework-javascript/issues/1019)) ([2cfadd9](https://github.com/hyperledger/aries-framework-javascript/commit/2cfadd9167438a9446d26b933aa64521d8be75e7))
- **ledger:** check taa version instad of aml version ([#1013](https://github.com/hyperledger/aries-framework-javascript/issues/1013)) ([4ca56f6](https://github.com/hyperledger/aries-framework-javascript/commit/4ca56f6b677f45aa96c91b5c5ee8df210722609e))
- **ledger:** remove poolConnected on pool close ([#1011](https://github.com/hyperledger/aries-framework-javascript/issues/1011)) ([f0ca8b6](https://github.com/hyperledger/aries-framework-javascript/commit/f0ca8b6346385fc8c4811fbd531aa25a386fcf30))
- **question-answer:** question answer protocol state/role check ([#1001](https://github.com/hyperledger/aries-framework-javascript/issues/1001)) ([4b90e87](https://github.com/hyperledger/aries-framework-javascript/commit/4b90e876cc8377e7518e05445beb1a6b524840c4))

### Features

- Action Menu protocol (Aries RFC 0509) implementation ([#974](https://github.com/hyperledger/aries-framework-javascript/issues/974)) ([60a8091](https://github.com/hyperledger/aries-framework-javascript/commit/60a8091d6431c98f764b2b94bff13ee97187b915))
- **routing:** add settings to control back off strategy on mediator reconnection ([#1017](https://github.com/hyperledger/aries-framework-javascript/issues/1017)) ([543437c](https://github.com/hyperledger/aries-framework-javascript/commit/543437cd94d3023139b259ee04d6ad51cf653794))

## [0.2.3](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.2...v0.2.3) (2022-08-30)

### Bug Fixes

- export the KeyDerivationMethod ([#958](https://github.com/hyperledger/aries-framework-javascript/issues/958)) ([04ab1cc](https://github.com/hyperledger/aries-framework-javascript/commit/04ab1cca853284d144fd64d35e26e9dfe77d4a1b))
- expose oob domain ([#990](https://github.com/hyperledger/aries-framework-javascript/issues/990)) ([dad975d](https://github.com/hyperledger/aries-framework-javascript/commit/dad975d9d9b658c6b37749ece2a91381e2a314c9))
- **generic-records:** support custom id property ([#964](https://github.com/hyperledger/aries-framework-javascript/issues/964)) ([0f690a0](https://github.com/hyperledger/aries-framework-javascript/commit/0f690a0564a25204cacfae7cd958f660f777567e))

### Features

- always initialize mediator ([#985](https://github.com/hyperledger/aries-framework-javascript/issues/985)) ([b699977](https://github.com/hyperledger/aries-framework-javascript/commit/b69997744ac9e30ffba22daac7789216d2683e36))
- delete by record id ([#983](https://github.com/hyperledger/aries-framework-javascript/issues/983)) ([d8a30d9](https://github.com/hyperledger/aries-framework-javascript/commit/d8a30d94d336cf3417c2cd00a8110185dde6a106))
- **ledger:** handle REQNACK response for write request ([#967](https://github.com/hyperledger/aries-framework-javascript/issues/967)) ([6468a93](https://github.com/hyperledger/aries-framework-javascript/commit/6468a9311c8458615871e1e85ba3f3b560453715))
- OOB public did ([#930](https://github.com/hyperledger/aries-framework-javascript/issues/930)) ([c99f3c9](https://github.com/hyperledger/aries-framework-javascript/commit/c99f3c9152a79ca6a0a24fdc93e7f3bebbb9d084))
- **proofs:** present proof as nested protocol ([#972](https://github.com/hyperledger/aries-framework-javascript/issues/972)) ([52247d9](https://github.com/hyperledger/aries-framework-javascript/commit/52247d997c5910924d3099c736dd2e20ec86a214))
- **routing:** manual mediator pickup lifecycle management ([#989](https://github.com/hyperledger/aries-framework-javascript/issues/989)) ([69d4906](https://github.com/hyperledger/aries-framework-javascript/commit/69d4906a0ceb8a311ca6bdad5ed6d2048335109a))
- **routing:** pickup v2 mediator role basic implementation ([#975](https://github.com/hyperledger/aries-framework-javascript/issues/975)) ([a989556](https://github.com/hyperledger/aries-framework-javascript/commit/a98955666853471d504f8a5c8c4623e18ba8c8ed))
- **routing:** support promise in message repo ([#959](https://github.com/hyperledger/aries-framework-javascript/issues/959)) ([79c5d8d](https://github.com/hyperledger/aries-framework-javascript/commit/79c5d8d76512b641167bce46e82f34cf22bc285e))

## [0.2.2](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.1...v0.2.2) (2022-07-15)

### Bug Fixes

- no return routing and wait for ping ([#946](https://github.com/hyperledger/aries-framework-javascript/issues/946)) ([f48f3c1](https://github.com/hyperledger/aries-framework-javascript/commit/f48f3c18bcc550b5304f43d8564dbeb1192490e0))

### Features

- **oob:** support fetching shortened invitation urls ([#840](https://github.com/hyperledger/aries-framework-javascript/issues/840)) ([60ee0e5](https://github.com/hyperledger/aries-framework-javascript/commit/60ee0e59bbcdf7fab0e5880a714f0ca61d5da508))
- **routing:** support did:key in RFC0211 ([#950](https://github.com/hyperledger/aries-framework-javascript/issues/950)) ([dc45c01](https://github.com/hyperledger/aries-framework-javascript/commit/dc45c01a27fa68f8caacf3e51382c37f26b1d4fa))

## [0.2.1](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.0...v0.2.1) (2022-07-08)

### Bug Fixes

- clone record before emitting event ([#938](https://github.com/hyperledger/aries-framework-javascript/issues/938)) ([f907fe9](https://github.com/hyperledger/aries-framework-javascript/commit/f907fe99558dd77dc2f77696be2a1b846466ab95))
- missing module exports ([#927](https://github.com/hyperledger/aries-framework-javascript/issues/927)) ([95f90a5](https://github.com/hyperledger/aries-framework-javascript/commit/95f90a5dbe16a90ecb697d164324db20115976ae))
- **oob:** support legacy prefix in attachments ([#931](https://github.com/hyperledger/aries-framework-javascript/issues/931)) ([82863f3](https://github.com/hyperledger/aries-framework-javascript/commit/82863f326d95025c4c01349a4c14b37e6ff6a1db))

### Features

- **credentials:** added credential sendProblemReport method ([#906](https://github.com/hyperledger/aries-framework-javascript/issues/906)) ([90dc7bb](https://github.com/hyperledger/aries-framework-javascript/commit/90dc7bbdb18a77e62026f4d837723ed9a208c19b))
- initial plugin api ([#907](https://github.com/hyperledger/aries-framework-javascript/issues/907)) ([6d88aa4](https://github.com/hyperledger/aries-framework-javascript/commit/6d88aa4537ab2a9494ffea8cdfb4723cf915f291))
- **oob:** allow to append attachments to invitations ([#926](https://github.com/hyperledger/aries-framework-javascript/issues/926)) ([4800700](https://github.com/hyperledger/aries-framework-javascript/commit/4800700e9f138f02e67c93e8882f45d723dd22cb))
- **routing:** add routing service ([#909](https://github.com/hyperledger/aries-framework-javascript/issues/909)) ([6e51e90](https://github.com/hyperledger/aries-framework-javascript/commit/6e51e9023cca524252f40a18bf37ec81ec582a1a))

# [0.2.0](https://github.com/hyperledger/aries-framework-javascript/compare/v0.1.0...v0.2.0) (2022-06-24)

### Bug Fixes

- add BBS context to DidDoc ([#789](https://github.com/hyperledger/aries-framework-javascript/issues/789)) ([c8ca091](https://github.com/hyperledger/aries-framework-javascript/commit/c8ca091f22c58c8d5273be36908df0a188020ddb))
- add oob state and role check ([#777](https://github.com/hyperledger/aries-framework-javascript/issues/777)) ([1c74618](https://github.com/hyperledger/aries-framework-javascript/commit/1c7461836578a62ec545de3a0c8fcdc7de2f4d8f))
- agent isinitialized on shutdown ([#665](https://github.com/hyperledger/aries-framework-javascript/issues/665)) ([d1049e0](https://github.com/hyperledger/aries-framework-javascript/commit/d1049e0fe99665e7fff8c4f1fe89f7ce19ccce84))
- allow agent without inbound endpoint to connect when using multi-use invitation ([#712](https://github.com/hyperledger/aries-framework-javascript/issues/712)) ([01c5bb3](https://github.com/hyperledger/aries-framework-javascript/commit/01c5bb3b67786fa7efa361d02bfddde7d113eacf)), closes [#483](https://github.com/hyperledger/aries-framework-javascript/issues/483)
- **basic-message:** assert connection is ready ([#657](https://github.com/hyperledger/aries-framework-javascript/issues/657)) ([9f9156c](https://github.com/hyperledger/aries-framework-javascript/commit/9f9156cb96a4e8d7013d4968359bd0858830f833))
- check for "REQNACK" response from indy ledger ([#626](https://github.com/hyperledger/aries-framework-javascript/issues/626)) ([ce66f07](https://github.com/hyperledger/aries-framework-javascript/commit/ce66f0744976e8f2abfa05055bfa384f3d084321))
- check proof request group names do not overlap ([#638](https://github.com/hyperledger/aries-framework-javascript/issues/638)) ([0731ccd](https://github.com/hyperledger/aries-framework-javascript/commit/0731ccd7683ab1e0e8057fbf3b909bdd3227da88))
- clone record before emitting event ([#833](https://github.com/hyperledger/aries-framework-javascript/issues/833)) ([8192861](https://github.com/hyperledger/aries-framework-javascript/commit/819286190985934438cb236e8d3f4ea7145f0cec))
- close session early if no return route ([#715](https://github.com/hyperledger/aries-framework-javascript/issues/715)) ([2e65408](https://github.com/hyperledger/aries-framework-javascript/commit/2e6540806f2d67bef16004f6e8398c5bf7a05bcf))
- **connections:** allow ; to convert legacy did ([#882](https://github.com/hyperledger/aries-framework-javascript/issues/882)) ([448a29d](https://github.com/hyperledger/aries-framework-javascript/commit/448a29db44e5ec0b8f01d36ba139ac760654a635))
- **connections:** didexchange to connection state ([#823](https://github.com/hyperledger/aries-framework-javascript/issues/823)) ([dda1bd3](https://github.com/hyperledger/aries-framework-javascript/commit/dda1bd33882f7915a0ef1720eff0b1804f2c946c))
- **connections:** fix log of object in string ([#904](https://github.com/hyperledger/aries-framework-javascript/issues/904)) ([95d893e](https://github.com/hyperledger/aries-framework-javascript/commit/95d893e6f37014f14bb991c5f12a9da0f4d627ab))
- **connections:** set image url in create request ([#896](https://github.com/hyperledger/aries-framework-javascript/issues/896)) ([8396965](https://github.com/hyperledger/aries-framework-javascript/commit/8396965bfb2922bd5606383c12788d9c60968918))
- **core:** allow JSON as input for indy attributes ([#813](https://github.com/hyperledger/aries-framework-javascript/issues/813)) ([478fda3](https://github.com/hyperledger/aries-framework-javascript/commit/478fda3bb28171ce395bb67f25d2f2e3668c52b0))
- **core:** error if unpacked message does not match JWE structure ([#639](https://github.com/hyperledger/aries-framework-javascript/issues/639)) ([c43cfaa](https://github.com/hyperledger/aries-framework-javascript/commit/c43cfaa340c6ea8f42f015f6f280cbaece8c58bb))
- **core:** expose CredentialPreviewAttribute ([#796](https://github.com/hyperledger/aries-framework-javascript/issues/796)) ([65d7f15](https://github.com/hyperledger/aries-framework-javascript/commit/65d7f15cff3384c2f34e9b0c64fab574e6299484))
- **core:** set tags in MediationRecord constructor ([#686](https://github.com/hyperledger/aries-framework-javascript/issues/686)) ([1b01bce](https://github.com/hyperledger/aries-framework-javascript/commit/1b01bceed3435fc7f92b051110fcc315bcac08f3))
- credential preview attributes mismatch schema attributes ([#625](https://github.com/hyperledger/aries-framework-javascript/issues/625)) ([c0095b8](https://github.com/hyperledger/aries-framework-javascript/commit/c0095b8ee855514c7b3c01010041e623458eb8de))
- **credentials:** add missing issue credential v1 proposal attributes ([#798](https://github.com/hyperledger/aries-framework-javascript/issues/798)) ([966cc3d](https://github.com/hyperledger/aries-framework-javascript/commit/966cc3d178be7296f073eb815c36792e2137b64b))
- **credentials:** default for credentials in exchange record ([#816](https://github.com/hyperledger/aries-framework-javascript/issues/816)) ([df1a00b](https://github.com/hyperledger/aries-framework-javascript/commit/df1a00b0968fa42dbaf606c9ec2325b778a0317d))
- **credentials:** do not store offer attributes ([#892](https://github.com/hyperledger/aries-framework-javascript/issues/892)) ([39c4c0d](https://github.com/hyperledger/aries-framework-javascript/commit/39c4c0ddee5e8b9563b6f174a8ad808d4b9cf307))
- **credentials:** indy cred attachment format ([#862](https://github.com/hyperledger/aries-framework-javascript/issues/862)) ([16935e2](https://github.com/hyperledger/aries-framework-javascript/commit/16935e2976252aac6bd67c5000779da1c5c1a828))
- **credentials:** miscellaneous typing issues ([#880](https://github.com/hyperledger/aries-framework-javascript/issues/880)) ([ad35b08](https://github.com/hyperledger/aries-framework-javascript/commit/ad35b0826b5ee592b64d898fe629391bd34444aa))
- **credentials:** parse and validate preview [@type](https://github.com/type) ([#861](https://github.com/hyperledger/aries-framework-javascript/issues/861)) ([1cc8f46](https://github.com/hyperledger/aries-framework-javascript/commit/1cc8f4661c666fb49625cf935877ff5e5d88b524))
- **credentials:** proposal preview attribute ([#855](https://github.com/hyperledger/aries-framework-javascript/issues/855)) ([3022bd2](https://github.com/hyperledger/aries-framework-javascript/commit/3022bd2c37dac381f2045f5afab329bcc3806d26))
- **credentials:** store revocation identifiers ([#864](https://github.com/hyperledger/aries-framework-javascript/issues/864)) ([7374799](https://github.com/hyperledger/aries-framework-javascript/commit/73747996dab4f7d63f616ebfc9758d0fcdffd3eb))
- **credentials:** use interface in module api ([#856](https://github.com/hyperledger/aries-framework-javascript/issues/856)) ([58e6603](https://github.com/hyperledger/aries-framework-javascript/commit/58e6603ab925aa1f4f41673452b83ef75b538bdc))
- delete credentials ([#766](https://github.com/hyperledger/aries-framework-javascript/issues/766)) ([cbdff28](https://github.com/hyperledger/aries-framework-javascript/commit/cbdff28d566e3eaabcb806d9158c62476379b5dd))
- delete credentials ([#770](https://github.com/hyperledger/aries-framework-javascript/issues/770)) ([f1e0412](https://github.com/hyperledger/aries-framework-javascript/commit/f1e0412200fcc77ba928c0af2b099326f7a47ebf))
- did sov service type resolving ([#689](https://github.com/hyperledger/aries-framework-javascript/issues/689)) ([dbcd8c4](https://github.com/hyperledger/aries-framework-javascript/commit/dbcd8c4ae88afd12098b55acccb70237a8d54cd7))
- disallow floating promises ([#704](https://github.com/hyperledger/aries-framework-javascript/issues/704)) ([549647d](https://github.com/hyperledger/aries-framework-javascript/commit/549647db6b7492e593022dff1d4162efd2d95a39))
- disallow usage of global buffer ([#601](https://github.com/hyperledger/aries-framework-javascript/issues/601)) ([87ecd8c](https://github.com/hyperledger/aries-framework-javascript/commit/87ecd8c622c6b602a23af9fa2ecc50820bce32f8))
- do not import from src dir ([#748](https://github.com/hyperledger/aries-framework-javascript/issues/748)) ([1dfa32e](https://github.com/hyperledger/aries-framework-javascript/commit/1dfa32edc6029793588040de9b8b933a0615e926))
- do not import test logger in src ([#746](https://github.com/hyperledger/aries-framework-javascript/issues/746)) ([5c80004](https://github.com/hyperledger/aries-framework-javascript/commit/5c80004228211a338c1358c99921a45c344a33bb))
- do not use basic message id as record id ([#677](https://github.com/hyperledger/aries-framework-javascript/issues/677)) ([3713398](https://github.com/hyperledger/aries-framework-javascript/commit/3713398b87f732841db8131055d2437b0af9a435))
- extract indy did from peer did in indy credential request ([#790](https://github.com/hyperledger/aries-framework-javascript/issues/790)) ([09e5557](https://github.com/hyperledger/aries-framework-javascript/commit/09e55574440e63418df0697067b9ffad11936027))
- incorrect encoding of services for did:peer ([#610](https://github.com/hyperledger/aries-framework-javascript/issues/610)) ([28b1715](https://github.com/hyperledger/aries-framework-javascript/commit/28b1715e388f5ed15cb937712b663627c3619465))
- **indy:** async ledger connection issues on iOS ([#803](https://github.com/hyperledger/aries-framework-javascript/issues/803)) ([8055652](https://github.com/hyperledger/aries-framework-javascript/commit/8055652e63309cf7b20676119b71d846b295d468))
- issue where attributes and predicates match ([#640](https://github.com/hyperledger/aries-framework-javascript/issues/640)) ([15a5e6b](https://github.com/hyperledger/aries-framework-javascript/commit/15a5e6be73d1d752dbaef40fc26416e545f763a4))
- leading zeros in credential value encoding ([#632](https://github.com/hyperledger/aries-framework-javascript/issues/632)) ([0d478a7](https://github.com/hyperledger/aries-framework-javascript/commit/0d478a7f198fec2ed5fceada77c9819ebab96a81))
- mediation record checks for pickup v2 ([#736](https://github.com/hyperledger/aries-framework-javascript/issues/736)) ([2ad600c](https://github.com/hyperledger/aries-framework-javascript/commit/2ad600c066598526c421244cbe82bafc6cfbb85a))
- miscellaneous issue credential v2 fixes ([#769](https://github.com/hyperledger/aries-framework-javascript/issues/769)) ([537b51e](https://github.com/hyperledger/aries-framework-javascript/commit/537b51efbf5ca1d50cd03e3ca4314da8b431c076))
- **node:** allow to import node package without postgres ([#757](https://github.com/hyperledger/aries-framework-javascript/issues/757)) ([59e1058](https://github.com/hyperledger/aries-framework-javascript/commit/59e10589acee987fb46f9cbaa3583ba8dcd70b87))
- **oob:** allow legacy did sov prefix ([#889](https://github.com/hyperledger/aries-framework-javascript/issues/889)) ([c7766d0](https://github.com/hyperledger/aries-framework-javascript/commit/c7766d0454cb764b771bb1ef263e81210368588a))
- **oob:** check service is string instance ([#814](https://github.com/hyperledger/aries-framework-javascript/issues/814)) ([bd1e677](https://github.com/hyperledger/aries-framework-javascript/commit/bd1e677f41a6d37f75746616681fc6d6ad7ca90e))
- **oob:** export messages to public ([#828](https://github.com/hyperledger/aries-framework-javascript/issues/828)) ([10cf74d](https://github.com/hyperledger/aries-framework-javascript/commit/10cf74d473ce00dca4bc624d60f379e8a78f9b63))
- **oob:** expose oob record ([#839](https://github.com/hyperledger/aries-framework-javascript/issues/839)) ([c297dfd](https://github.com/hyperledger/aries-framework-javascript/commit/c297dfd9cbdafcb2cdb1f7bcbd466c42f1b8e319))
- **oob:** expose parseInvitation publicly ([#834](https://github.com/hyperledger/aries-framework-javascript/issues/834)) ([5767500](https://github.com/hyperledger/aries-framework-javascript/commit/5767500b3a797f794fc9ed8147e501e9566d2675))
- **oob:** legacy invitation with multiple endpoint ([#825](https://github.com/hyperledger/aries-framework-javascript/issues/825)) ([8dd7f80](https://github.com/hyperledger/aries-framework-javascript/commit/8dd7f8049ea9c566b5c66b0c46c36f69e001ed3a))
- optional fields in did document ([#726](https://github.com/hyperledger/aries-framework-javascript/issues/726)) ([2da845d](https://github.com/hyperledger/aries-framework-javascript/commit/2da845dd4c88c5e93fa9f02107d69f479946024f))
- process ws return route messages serially ([#826](https://github.com/hyperledger/aries-framework-javascript/issues/826)) ([2831a8e](https://github.com/hyperledger/aries-framework-javascript/commit/2831a8ee1bcda649e33eb68b002890f6670f660e))
- **proofs:** allow duplicates in proof attributes ([#848](https://github.com/hyperledger/aries-framework-javascript/issues/848)) ([ca6c1ce](https://github.com/hyperledger/aries-framework-javascript/commit/ca6c1ce82bb84a638f98977191b04a249633be76))
- propose payload attachment in in snake_case JSON format ([#775](https://github.com/hyperledger/aries-framework-javascript/issues/775)) ([6c2dfdb](https://github.com/hyperledger/aries-framework-javascript/commit/6c2dfdb625f7a8f2504f8bc8cf878e01ee1c50cc))
- relax validation of thread id in revocation notification ([#768](https://github.com/hyperledger/aries-framework-javascript/issues/768)) ([020e6ef](https://github.com/hyperledger/aries-framework-javascript/commit/020e6efa6e878401dede536dd99b3c9814d9541b))
- remove deprecated multibase and multihash ([#674](https://github.com/hyperledger/aries-framework-javascript/issues/674)) ([3411f1d](https://github.com/hyperledger/aries-framework-javascript/commit/3411f1d20f09cab47b77bf9eb6b66cf135d19d4c))
- remove unqualified did from out of band record ([#782](https://github.com/hyperledger/aries-framework-javascript/issues/782)) ([0c1423d](https://github.com/hyperledger/aries-framework-javascript/commit/0c1423d7203d92aea5440aac0488dae5dad6b05e))
- remove usage of const enum ([#888](https://github.com/hyperledger/aries-framework-javascript/issues/888)) ([a7754bd](https://github.com/hyperledger/aries-framework-javascript/commit/a7754bd7bfeaac1ca30df8437554e041d4cf103e))
- **routing:** also use pickup strategy from config ([#808](https://github.com/hyperledger/aries-framework-javascript/issues/808)) ([fd08ae3](https://github.com/hyperledger/aries-framework-javascript/commit/fd08ae3afaa334c4644aaacee2b6547f171d9d7d))
- **routing:** mediation recipient role for recipient ([#661](https://github.com/hyperledger/aries-framework-javascript/issues/661)) ([88ad790](https://github.com/hyperledger/aries-framework-javascript/commit/88ad790d8291aaf9113f0de5c7b13563a4967ee7))
- **routing:** remove sentTime from request message ([#670](https://github.com/hyperledger/aries-framework-javascript/issues/670)) ([1e9715b](https://github.com/hyperledger/aries-framework-javascript/commit/1e9715b894538f57e6ff3aa2d2e4225f8b2f7dc1))
- **routing:** sending of trustping in pickup v2 ([#787](https://github.com/hyperledger/aries-framework-javascript/issues/787)) ([45b024d](https://github.com/hyperledger/aries-framework-javascript/commit/45b024d62d370e2c646b20993647740f314356e2))
- send message to service ([#838](https://github.com/hyperledger/aries-framework-javascript/issues/838)) ([270c347](https://github.com/hyperledger/aries-framework-javascript/commit/270c3478f76ba5c3702377d78027afb71549de5c))
- support pre-aip2 please ack decorator ([#835](https://github.com/hyperledger/aries-framework-javascript/issues/835)) ([a4bc215](https://github.com/hyperledger/aries-framework-javascript/commit/a4bc2158351129aef5281639bbb44127ebcf5ad8))
- update inbound message validation ([#678](https://github.com/hyperledger/aries-framework-javascript/issues/678)) ([e383343](https://github.com/hyperledger/aries-framework-javascript/commit/e3833430104e3a0415194bd6f27d71c3b5b5ef9b))
- verify jws contains at least 1 signature ([#600](https://github.com/hyperledger/aries-framework-javascript/issues/600)) ([9c96518](https://github.com/hyperledger/aries-framework-javascript/commit/9c965185de7908bdde1776369453cce384f9e82c))

### Code Refactoring

- delete credentials by default when deleting exchange ([#767](https://github.com/hyperledger/aries-framework-javascript/issues/767)) ([656ed73](https://github.com/hyperledger/aries-framework-javascript/commit/656ed73b95d8a8483a38ff0b5462a4671cb82898))
- do not add ~service in createOOBOffer method ([#772](https://github.com/hyperledger/aries-framework-javascript/issues/772)) ([a541949](https://github.com/hyperledger/aries-framework-javascript/commit/a541949c7dbf907e29eb798e60901b92fbec6443))

### Features

- 0.2.0 migration script for connections ([#773](https://github.com/hyperledger/aries-framework-javascript/issues/773)) ([0831b9b](https://github.com/hyperledger/aries-framework-javascript/commit/0831b9b451d8ac74a018fc525cdbac8ec9f6cd1c))
- ability to add generic records ([#702](https://github.com/hyperledger/aries-framework-javascript/issues/702)) ([e617496](https://github.com/hyperledger/aries-framework-javascript/commit/e61749609a072f0f8d869e6c278d0a4a79938ee4)), closes [#688](https://github.com/hyperledger/aries-framework-javascript/issues/688)
- add didcomm message record ([#593](https://github.com/hyperledger/aries-framework-javascript/issues/593)) ([e547fb1](https://github.com/hyperledger/aries-framework-javascript/commit/e547fb1c0b01f821b5425bf9bb632e885f92b398))
- add find and save/update methods to DidCommMessageRepository ([#620](https://github.com/hyperledger/aries-framework-javascript/issues/620)) ([beff6b0](https://github.com/hyperledger/aries-framework-javascript/commit/beff6b0ae0ad100ead1a4820ebf6c12fb3ad148d))
- add generic did resolver ([#554](https://github.com/hyperledger/aries-framework-javascript/issues/554)) ([8e03f35](https://github.com/hyperledger/aries-framework-javascript/commit/8e03f35f8e1cd02dac4df02d1f80f2c5a921dfef))
- add issue credential v2 ([#745](https://github.com/hyperledger/aries-framework-javascript/issues/745)) ([245223a](https://github.com/hyperledger/aries-framework-javascript/commit/245223acbc6f50de418b310025665e5c1316f1af))
- add out-of-band and did exchange ([#717](https://github.com/hyperledger/aries-framework-javascript/issues/717)) ([16c6d60](https://github.com/hyperledger/aries-framework-javascript/commit/16c6d6080db93b5f4a86e81bdbd7a3e987728d82))
- add question answer protocol ([#557](https://github.com/hyperledger/aries-framework-javascript/issues/557)) ([b5a2536](https://github.com/hyperledger/aries-framework-javascript/commit/b5a25364ff523214fc8e56a7133bfa5c1db9b935))
- add role and method to did record tags ([#692](https://github.com/hyperledger/aries-framework-javascript/issues/692)) ([3b6504b](https://github.com/hyperledger/aries-framework-javascript/commit/3b6504ba6053c62f0841cb64a0e9a5be0e78bf80))
- add support for did:peer ([#608](https://github.com/hyperledger/aries-framework-javascript/issues/608)) ([c5c4172](https://github.com/hyperledger/aries-framework-javascript/commit/c5c41722e9b626d7cea929faff562c2a69a079fb))
- add support for signed attachments ([#595](https://github.com/hyperledger/aries-framework-javascript/issues/595)) ([eb49374](https://github.com/hyperledger/aries-framework-javascript/commit/eb49374c7ac7a61c10c8cb9079acffe689d0b402))
- add update assistant for storage migrations ([#690](https://github.com/hyperledger/aries-framework-javascript/issues/690)) ([c9bff93](https://github.com/hyperledger/aries-framework-javascript/commit/c9bff93cfac43c4ae2cbcad1f96c1a74cde39602))
- add validation to JSON transformer ([#830](https://github.com/hyperledger/aries-framework-javascript/issues/830)) ([5b9efe3](https://github.com/hyperledger/aries-framework-javascript/commit/5b9efe3b6fdaaec6dda387c542979e0e8fd51d5c))
- add wallet key derivation method option ([#650](https://github.com/hyperledger/aries-framework-javascript/issues/650)) ([8386506](https://github.com/hyperledger/aries-framework-javascript/commit/83865067402466ffb51ba5008f52ea3e4169c31d))
- add wallet module with import export ([#652](https://github.com/hyperledger/aries-framework-javascript/issues/652)) ([6cf5a7b](https://github.com/hyperledger/aries-framework-javascript/commit/6cf5a7b9de84dee1be61c315a734328ec209e87d))
- **core:** add support for postgres wallet type ([#699](https://github.com/hyperledger/aries-framework-javascript/issues/699)) ([83ff0f3](https://github.com/hyperledger/aries-framework-javascript/commit/83ff0f36401cbf6e95c0a1ceb9fa921a82dc6830))
- **core:** added timeOut to the module level ([#603](https://github.com/hyperledger/aries-framework-javascript/issues/603)) ([09950c7](https://github.com/hyperledger/aries-framework-javascript/commit/09950c706c0827a75eb93ffb05cc926f8472f66d))
- **core:** allow to set auto accept connetion exchange when accepting invitation ([#589](https://github.com/hyperledger/aries-framework-javascript/issues/589)) ([2d95dce](https://github.com/hyperledger/aries-framework-javascript/commit/2d95dce70fb36dbbae459e17cfb0dea4dbbbe237))
- **core:** generic repository events ([#842](https://github.com/hyperledger/aries-framework-javascript/issues/842)) ([74dd289](https://github.com/hyperledger/aries-framework-javascript/commit/74dd289669080b1406562ac575dd7c3c3d442e72))
- **credentials:** add get format data method ([#877](https://github.com/hyperledger/aries-framework-javascript/issues/877)) ([521d489](https://github.com/hyperledger/aries-framework-javascript/commit/521d489cccaf9c4c3f3650ccf980a8dec0b8f729))
- **credentials:** delete associated didCommMessages ([#870](https://github.com/hyperledger/aries-framework-javascript/issues/870)) ([1f8b6ab](https://github.com/hyperledger/aries-framework-javascript/commit/1f8b6aba9c34bd45ea61cdfdc5f7ab1e825368fc))
- **credentials:** find didcomm message methods ([#887](https://github.com/hyperledger/aries-framework-javascript/issues/887)) ([dc12427](https://github.com/hyperledger/aries-framework-javascript/commit/dc12427bb308e53bb1c5749c61769b5f08c684c2))
- delete credential from wallet ([#691](https://github.com/hyperledger/aries-framework-javascript/issues/691)) ([abec3a2](https://github.com/hyperledger/aries-framework-javascript/commit/abec3a2c95815d1c54b22a6370222f024eefb060))
- extension module creation ([#688](https://github.com/hyperledger/aries-framework-javascript/issues/688)) ([2b6441a](https://github.com/hyperledger/aries-framework-javascript/commit/2b6441a2de5e9940bdf225b1ad9028cdfbf15cd5))
- filter retrieved credential by revocation state ([#641](https://github.com/hyperledger/aries-framework-javascript/issues/641)) ([5912c0c](https://github.com/hyperledger/aries-framework-javascript/commit/5912c0ce2dbc8f773cec5324ffb19c40b15009b0))
- indy revocation (prover & verifier) ([#592](https://github.com/hyperledger/aries-framework-javascript/issues/592)) ([fb19ff5](https://github.com/hyperledger/aries-framework-javascript/commit/fb19ff555b7c10c9409450dcd7d385b1eddf41ac))
- **indy:** add choice for taa mechanism ([#849](https://github.com/hyperledger/aries-framework-javascript/issues/849)) ([ba03fa0](https://github.com/hyperledger/aries-framework-javascript/commit/ba03fa0c23f270274a592dfd6556a35adf387b51))
- ledger connections happen on agent init in background ([#580](https://github.com/hyperledger/aries-framework-javascript/issues/580)) ([61695ce](https://github.com/hyperledger/aries-framework-javascript/commit/61695ce7737ffef363b60e341ae5b0e67e0e2c90))
- pickup v2 protocol ([#711](https://github.com/hyperledger/aries-framework-javascript/issues/711)) ([b281673](https://github.com/hyperledger/aries-framework-javascript/commit/b281673b3503bb85ebda7afdd68b6d792d8f5bf5))
- regex for schemaVersion, issuerDid, credDefId, schemaId, schemaIssuerDid ([#679](https://github.com/hyperledger/aries-framework-javascript/issues/679)) ([36b9d46](https://github.com/hyperledger/aries-framework-javascript/commit/36b9d466d400a0f87f6272bc428965601023581a))
- **routing:** allow to discover mediator pickup strategy ([#669](https://github.com/hyperledger/aries-framework-javascript/issues/669)) ([5966da1](https://github.com/hyperledger/aries-framework-javascript/commit/5966da130873607a41919bbe1239e5e44afb47e4))
- support advanced wallet query ([#831](https://github.com/hyperledger/aries-framework-javascript/issues/831)) ([28e0ffa](https://github.com/hyperledger/aries-framework-javascript/commit/28e0ffa151d41a39197f01bcc5f9c9834a0b2537))
- support handling messages with different minor version ([#714](https://github.com/hyperledger/aries-framework-javascript/issues/714)) ([ad12360](https://github.com/hyperledger/aries-framework-javascript/commit/ad123602682214f02250e82a80ac7cf5255b8d12))
- support new did document in didcomm message exchange ([#609](https://github.com/hyperledger/aries-framework-javascript/issues/609)) ([a1a3b7d](https://github.com/hyperledger/aries-framework-javascript/commit/a1a3b7d95a6e6656dc5630357ac4e692b33b49bc))
- support revocation notification messages ([#579](https://github.com/hyperledger/aries-framework-javascript/issues/579)) ([9f04375](https://github.com/hyperledger/aries-framework-javascript/commit/9f04375edc5eaffa0aa3583efcf05c83d74987bb))
- support wallet key rotation ([#672](https://github.com/hyperledger/aries-framework-javascript/issues/672)) ([5cd1598](https://github.com/hyperledger/aries-framework-javascript/commit/5cd1598b496a832c82f35a363fabe8f408abd439))
- update recursive backoff & trust ping record updates ([#631](https://github.com/hyperledger/aries-framework-javascript/issues/631)) ([f64a9da](https://github.com/hyperledger/aries-framework-javascript/commit/f64a9da2ef9fda9693b23ddbd25bd885b88cdb1e))

### BREAKING CHANGES

- **indy:** the transaction author agreement acceptance mechanism was previously automatically the first acceptance mechanism from the acceptance mechanism list. With this addition, the framework never automatically selects the acceptance mechanism anymore and it needs to be specified in the transactionAuthorAgreement in the indyLedgers agent config array.
- the credentials associated with a credential exchange record are now deleted by default when deleting a credential exchange record. If you only want to delete the credential exchange record and not the associated credentials, you can pass the deleteAssociatedCredentials to the deleteById method:

```ts
await agent.credentials.deleteById("credentialExchangeId", {
  deleteAssociatedCredentials: false,
});
```

- with the addition of the out of band module `credentials.createOutOfBandOffer` is renamed to `credentials.createOffer` and no longer adds the `~service` decorator to the message. You need to call `oob.createLegacyConnectionlessInvitation` afterwards to use it for AIP-1 style connectionless exchanges. See [Migrating from AFJ 0.1.0 to 0.2.x](https://github.com/hyperledger/aries-framework-javascript/blob/main/docs/migration/0.1-to-0.2.md) for detailed migration instructions.
- the connections module has been extended with an out of band module and support for the DID Exchange protocol. Some methods have been moved to the out of band module, see [Migrating from AFJ 0.1.0 to 0.2.x](https://github.com/hyperledger/aries-framework-javascript/blob/main/docs/migration/0.1-to-0.2.md) for detailed migration instructions.
- The mediator pickup strategy enum value `MediatorPickupStrategy.Explicit` has been renamed to `MediatorPickupStrategy.PickUpV1` to better align with the naming of the new `MediatorPickupStrategy.PickUpV2`
- attachment method `getDataAsJson` is now located one level up. So instead of `attachment.data.getDataAsJson()` you should now call `attachment.getDataAsJson()`

# 0.1.0 (2021-12-23)

### Bug Fixes

- add details to connection signing error ([#484](https://github.com/hyperledger/aries-framework-javascript/issues/484)) ([e24eafd](https://github.com/hyperledger/aries-framework-javascript/commit/e24eafd83f53a9833b95bc3a4587cf825ee5d975))
- add option check to attribute constructor ([#450](https://github.com/hyperledger/aries-framework-javascript/issues/450)) ([8aad3e9](https://github.com/hyperledger/aries-framework-javascript/commit/8aad3e9f16c249e9f9291388ec8efc9bf27213c8))
- added ariesframeworkerror to httpoutboundtransport ([#438](https://github.com/hyperledger/aries-framework-javascript/issues/438)) ([ee1a229](https://github.com/hyperledger/aries-framework-javascript/commit/ee1a229f8fc21739bca05c516a7b561f53726b91))
- alter mediation recipient websocket transport priority ([#434](https://github.com/hyperledger/aries-framework-javascript/issues/434)) ([52c7897](https://github.com/hyperledger/aries-framework-javascript/commit/52c789724c731340daa8528b7d7b4b7fdcb40032))
- **core:** convert legacy prefix for inner msgs ([#479](https://github.com/hyperledger/aries-framework-javascript/issues/479)) ([a2b655a](https://github.com/hyperledger/aries-framework-javascript/commit/a2b655ac79bf0c7460671c8d31e92828e6f5ccf0))
- **core:** do not throw error on timeout in http ([#512](https://github.com/hyperledger/aries-framework-javascript/issues/512)) ([4e73a7b](https://github.com/hyperledger/aries-framework-javascript/commit/4e73a7b0d9224bc102b396d821a8ea502a9a509d))
- **core:** do not use did-communication service ([#402](https://github.com/hyperledger/aries-framework-javascript/issues/402)) ([cdf2edd](https://github.com/hyperledger/aries-framework-javascript/commit/cdf2eddc61e12f7ecd5a29e260eef82394d2e467))
- **core:** export AgentMessage ([#480](https://github.com/hyperledger/aries-framework-javascript/issues/480)) ([af39ad5](https://github.com/hyperledger/aries-framework-javascript/commit/af39ad535320133ee38fc592309f42670a8517a1))
- **core:** expose record metadata types ([#556](https://github.com/hyperledger/aries-framework-javascript/issues/556)) ([68995d7](https://github.com/hyperledger/aries-framework-javascript/commit/68995d7e2b049ff6496723d8a895e07b72fe72fb))
- **core:** fix empty error log in console logger ([#524](https://github.com/hyperledger/aries-framework-javascript/issues/524)) ([7d9c541](https://github.com/hyperledger/aries-framework-javascript/commit/7d9c541de22fb2644455cf1949184abf3d8e528c))
- **core:** improve wallet not initialized error ([#513](https://github.com/hyperledger/aries-framework-javascript/issues/513)) ([b948d4c](https://github.com/hyperledger/aries-framework-javascript/commit/b948d4c83b4eb0ab0594ae2117c0bb05b0955b21))
- **core:** improved present-proof tests ([#482](https://github.com/hyperledger/aries-framework-javascript/issues/482)) ([41d9282](https://github.com/hyperledger/aries-framework-javascript/commit/41d9282ca561ca823b28f179d409c70a22d95e9b))
- **core:** log errors if message is undeliverable ([#528](https://github.com/hyperledger/aries-framework-javascript/issues/528)) ([20b586d](https://github.com/hyperledger/aries-framework-javascript/commit/20b586db6eb9f92cce16d87d0dcfa4919f27ffa8))
- **core:** remove isPositive validation decorators ([#477](https://github.com/hyperledger/aries-framework-javascript/issues/477)) ([e316e04](https://github.com/hyperledger/aries-framework-javascript/commit/e316e047b3e5aeefb929a5c47ad65d8edd4caba5))
- **core:** remove unused url import ([#466](https://github.com/hyperledger/aries-framework-javascript/issues/466)) ([0f1323f](https://github.com/hyperledger/aries-framework-javascript/commit/0f1323f5bccc2dc3b67426525b161d7e578bb961))
- **core:** requested predicates transform type ([#393](https://github.com/hyperledger/aries-framework-javascript/issues/393)) ([69684bc](https://github.com/hyperledger/aries-framework-javascript/commit/69684bc48a4002483662a211ec1ddd289dbaf59b))
- **core:** send messages now takes a connection id ([#491](https://github.com/hyperledger/aries-framework-javascript/issues/491)) ([ed9db11](https://github.com/hyperledger/aries-framework-javascript/commit/ed9db11592b4948a1d313dbeb074e15d59503d82))
- **core:** using query-string to parse URLs ([#457](https://github.com/hyperledger/aries-framework-javascript/issues/457)) ([78e5057](https://github.com/hyperledger/aries-framework-javascript/commit/78e505750557f296cc72ef19c0edd8db8e1eaa7d))
- date parsing ([#426](https://github.com/hyperledger/aries-framework-javascript/issues/426)) ([2d31b87](https://github.com/hyperledger/aries-framework-javascript/commit/2d31b87e99d04136f57cb457e2c67397ad65cc62))
- export indy pool config ([#504](https://github.com/hyperledger/aries-framework-javascript/issues/504)) ([b1e2b8c](https://github.com/hyperledger/aries-framework-javascript/commit/b1e2b8c54e909927e5afa8b8212e0c8e156b97f7))
- include error when message cannot be handled ([#533](https://github.com/hyperledger/aries-framework-javascript/issues/533)) ([febfb05](https://github.com/hyperledger/aries-framework-javascript/commit/febfb05330c097aa918087ec3853a247d6a31b7c))
- incorrect recip key with multi routing keys ([#446](https://github.com/hyperledger/aries-framework-javascript/issues/446)) ([db76823](https://github.com/hyperledger/aries-framework-javascript/commit/db76823400cfecc531575584ef7210af0c3b3e5c))
- make records serializable ([#448](https://github.com/hyperledger/aries-framework-javascript/issues/448)) ([7e2946e](https://github.com/hyperledger/aries-framework-javascript/commit/7e2946eaa9e35083f3aa70c26c732a972f6eb12f))
- mediator transports ([#419](https://github.com/hyperledger/aries-framework-javascript/issues/419)) ([87bc589](https://github.com/hyperledger/aries-framework-javascript/commit/87bc589695505de21294a1373afcf874fe8d22f6))
- mediator updates ([#432](https://github.com/hyperledger/aries-framework-javascript/issues/432)) ([163cda1](https://github.com/hyperledger/aries-framework-javascript/commit/163cda19ba8437894a48c9bc948528ea0486ccdf))
- proof configurable on proofRecord ([#397](https://github.com/hyperledger/aries-framework-javascript/issues/397)) ([8e83c03](https://github.com/hyperledger/aries-framework-javascript/commit/8e83c037e1d59c670cfd4a8a575d4459999a64f8))
- removed check for senderkey for connectionless exchange ([#555](https://github.com/hyperledger/aries-framework-javascript/issues/555)) ([ba3f17e](https://github.com/hyperledger/aries-framework-javascript/commit/ba3f17e073b28ee5f16031f0346de0b71119e6f3))
- support mediation for connectionless exchange ([#577](https://github.com/hyperledger/aries-framework-javascript/issues/577)) ([3dadfc7](https://github.com/hyperledger/aries-framework-javascript/commit/3dadfc7a202b3642e93e39cd79c9fd98a3dc4de2))
- their did doc not ours ([#436](https://github.com/hyperledger/aries-framework-javascript/issues/436)) ([0226609](https://github.com/hyperledger/aries-framework-javascript/commit/0226609a279303f5e8d09a2c01e54ff97cf61839))

- fix(core)!: Improved typing on metadata api (#585) ([4ab8d73](https://github.com/hyperledger/aries-framework-javascript/commit/4ab8d73e5fc866a91085f95f973022846ed431fb)), closes [#585](https://github.com/hyperledger/aries-framework-javascript/issues/585)
- fix(core)!: update class transformer library (#547) ([dee03e3](https://github.com/hyperledger/aries-framework-javascript/commit/dee03e38d2732ba0bd38eeacca6ad58b191e87f8)), closes [#547](https://github.com/hyperledger/aries-framework-javascript/issues/547)
- fix(core)!: prefixed internal metadata with \_internal/ (#535) ([aa1b320](https://github.com/hyperledger/aries-framework-javascript/commit/aa1b3206027fdb71e6aaa4c6491f8ba84dca7b9a)), closes [#535](https://github.com/hyperledger/aries-framework-javascript/issues/535)
- feat(core)!: metadata on records (#505) ([c92393a](https://github.com/hyperledger/aries-framework-javascript/commit/c92393a8b5d8abd38d274c605cd5c3f97f96cee9)), closes [#505](https://github.com/hyperledger/aries-framework-javascript/issues/505)
- fix(core)!: do not request ping res for connection (#527) ([3db5519](https://github.com/hyperledger/aries-framework-javascript/commit/3db5519f0d9f49b71b647ca86be3b336399459cb)), closes [#527](https://github.com/hyperledger/aries-framework-javascript/issues/527)
- refactor(core)!: simplify get creds for proof api (#523) ([ba9698d](https://github.com/hyperledger/aries-framework-javascript/commit/ba9698de2606e5c78f018dc5e5253aeb1f5fc616)), closes [#523](https://github.com/hyperledger/aries-framework-javascript/issues/523)
- fix(core)!: improve proof request validation (#525) ([1b4d8d6](https://github.com/hyperledger/aries-framework-javascript/commit/1b4d8d6b6c06821a2a981fffb6c47f728cac803e)), closes [#525](https://github.com/hyperledger/aries-framework-javascript/issues/525)
- feat(core)!: added basic message sent event (#507) ([d2c04c3](https://github.com/hyperledger/aries-framework-javascript/commit/d2c04c36c00d772943530bd599dbe56f3e1fb17d)), closes [#507](https://github.com/hyperledger/aries-framework-javascript/issues/507)

### Features

- add delete methods to services and modules ([#447](https://github.com/hyperledger/aries-framework-javascript/issues/447)) ([e7ed602](https://github.com/hyperledger/aries-framework-javascript/commit/e7ed6027d2aa9be7f64d5968c4338e63e56657fb))
- add from record method to cred preview ([#428](https://github.com/hyperledger/aries-framework-javascript/issues/428)) ([895f7d0](https://github.com/hyperledger/aries-framework-javascript/commit/895f7d084287f99221c9492a25fed58191868edd))
- add multiple inbound transports ([#433](https://github.com/hyperledger/aries-framework-javascript/issues/433)) ([56cb9f2](https://github.com/hyperledger/aries-framework-javascript/commit/56cb9f2202deb83b3c133905f21651bfefcb63f7))
- add problem report protocol ([#560](https://github.com/hyperledger/aries-framework-javascript/issues/560)) ([baee5db](https://github.com/hyperledger/aries-framework-javascript/commit/baee5db29f3d545c16a651c80392ddcbbca6bf0e))
- add toJson method to BaseRecord ([#455](https://github.com/hyperledger/aries-framework-javascript/issues/455)) ([f3790c9](https://github.com/hyperledger/aries-framework-javascript/commit/f3790c97c4d9a0aaec9abdce417ecd5429c6026f))
- added decline credential offer method ([#416](https://github.com/hyperledger/aries-framework-javascript/issues/416)) ([d9ac141](https://github.com/hyperledger/aries-framework-javascript/commit/d9ac141122f1d4902f91f9537e6526796fef1e01))
- added declined proof state and decline method for presentations ([e5aedd0](https://github.com/hyperledger/aries-framework-javascript/commit/e5aedd02737d3764871c6b5d4ae61a3a33ed8398))
- allow to use legacy did sov prefix ([#442](https://github.com/hyperledger/aries-framework-javascript/issues/442)) ([c41526f](https://github.com/hyperledger/aries-framework-javascript/commit/c41526fb57a7e2e89e923b95ede43f890a6cbcbb))
- auto accept proofs ([#367](https://github.com/hyperledger/aries-framework-javascript/issues/367)) ([735d578](https://github.com/hyperledger/aries-framework-javascript/commit/735d578f72fc5f3bfcbcf40d27394bd013e7cf4f))
- break out indy wallet, better indy handling ([#396](https://github.com/hyperledger/aries-framework-javascript/issues/396)) ([9f1a4a7](https://github.com/hyperledger/aries-framework-javascript/commit/9f1a4a754a61573ce3fee78d52615363c7e25d58))
- **core:** add discover features protocol ([#390](https://github.com/hyperledger/aries-framework-javascript/issues/390)) ([3347424](https://github.com/hyperledger/aries-framework-javascript/commit/3347424326cd15e8bf2544a8af53b2fa57b1dbb8))
- **core:** add support for multi use inviations ([#460](https://github.com/hyperledger/aries-framework-javascript/issues/460)) ([540ad7b](https://github.com/hyperledger/aries-framework-javascript/commit/540ad7be2133ee6609c2336b22b726270db98d6c))
- **core:** connection-less issuance and verification ([#359](https://github.com/hyperledger/aries-framework-javascript/issues/359)) ([fb46ade](https://github.com/hyperledger/aries-framework-javascript/commit/fb46ade4bc2dd4f3b63d4194bb170d2f329562b7))
- **core:** d_m invitation parameter and invitation image ([#456](https://github.com/hyperledger/aries-framework-javascript/issues/456)) ([f92c322](https://github.com/hyperledger/aries-framework-javascript/commit/f92c322b97be4a4867a82c3a35159d6068951f0b))
- **core:** ledger module registerPublicDid implementation ([#398](https://github.com/hyperledger/aries-framework-javascript/issues/398)) ([5f2d512](https://github.com/hyperledger/aries-framework-javascript/commit/5f2d5126baed2ff58268c38755c2dbe75a654947))
- **core:** store mediator id in connection record ([#503](https://github.com/hyperledger/aries-framework-javascript/issues/503)) ([da51f2e](https://github.com/hyperledger/aries-framework-javascript/commit/da51f2e8337f5774d23e9aeae0459bd7355a3760))
- **core:** support image url in invitations ([#463](https://github.com/hyperledger/aries-framework-javascript/issues/463)) ([9fda24e](https://github.com/hyperledger/aries-framework-javascript/commit/9fda24ecf55fdfeba74211447e9fadfdcbf57385))
- **core:** support multiple indy ledgers ([#474](https://github.com/hyperledger/aries-framework-javascript/issues/474)) ([47149bc](https://github.com/hyperledger/aries-framework-javascript/commit/47149bc5742456f4f0b75e0944ce276972e645b8))
- **core:** update agent label and imageUrl plus per connection label and imageUrl ([#516](https://github.com/hyperledger/aries-framework-javascript/issues/516)) ([5e9a641](https://github.com/hyperledger/aries-framework-javascript/commit/5e9a64130c02c8a5fdf11f0e25d0c23929a33a4f))
- **core:** validate outbound messages ([#526](https://github.com/hyperledger/aries-framework-javascript/issues/526)) ([9c3910f](https://github.com/hyperledger/aries-framework-javascript/commit/9c3910f1e67200b71bb4888c6fee62942afaff20))
- expose wallet API ([#566](https://github.com/hyperledger/aries-framework-javascript/issues/566)) ([4027fc9](https://github.com/hyperledger/aries-framework-javascript/commit/4027fc975d7e4118892f43cb8c6a0eea412eaad4))
- generic attachment handler ([#578](https://github.com/hyperledger/aries-framework-javascript/issues/578)) ([4d7d3c1](https://github.com/hyperledger/aries-framework-javascript/commit/4d7d3c1502d5eafa2b884a4a84934e072fe70ea6))
- **node:** add http and ws inbound transport ([#392](https://github.com/hyperledger/aries-framework-javascript/issues/392)) ([34a6ff2](https://github.com/hyperledger/aries-framework-javascript/commit/34a6ff2699197b9d525422a0a405e241582a476c))

### BREAKING CHANGES

- removed the getAll() function.
- The agent’s `shutdown` method does not delete the wallet anymore. If you want to delete the wallet, you can do it via exposed wallet API.
- class-transformer released a breaking change in a patch version, causing AFJ to break. I updated to the newer version and pinned the version exactly as this is the second time this has happened now.

Signed-off-by: Timo Glastra <timo@animo.id>

- internal metadata is now prefixed with \_internal to avoid clashing and accidental overwriting of internal data.

- fix(core): added \_internal/ prefix on metadata

Signed-off-by: Berend Sliedrecht <berend@animo.id>

- credentialRecord.credentialMetadata has been replaced by credentialRecord.metadata.

Signed-off-by: Berend Sliedrecht <berend@animo.id>

- a trust ping response will not be requested anymore after completing a connection. This is not required, and also non-standard behaviour. It was also causing some tests to be flaky as response messages were stil being sent after one of the agents had already shut down.

Signed-off-by: Timo Glastra <timo@animo.id>

- The `DidCommProofsModule.getRequestedCredentialsForProofRequest` expected some low level message objects as input. This is not in line with the public API of the rest of the framework and has been simplified to only require a proof record id and optionally a boolean whether the retrieved credentials should be filtered based on the proof proposal (if available).

Signed-off-by: Timo Glastra <timo@animo.id>

- Proof request requestedAttributes and requestedPredicates are now a map instead of record. This is needed to have proper validation using class-validator.

Signed-off-by: Timo Glastra <timo@animo.id>

- `BasicMessageReceivedEvent` has been replaced by the more general `DidCommBasicMessageStateChanged` event which triggers when a basic message is received or sent.

Signed-off-by: NeilSMyers <mmyersneil@gmail.com>
