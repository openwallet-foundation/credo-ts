# @credo-ts/webvh

## 0.8.0

### Minor Changes

- 1c18cf8: Expose the canonical AnonCreds W3C proof APIs from `@credo-ts/anoncreds`, as established by the v0.7.x API migration. Remove the deprecated AnonCreds DIDComm formats and protocols from the package root and expose them through `@credo-ts/anoncreds/didcomm`, while keeping DIDComm as a required AnonCreds dependency. Make AnonCreds an optional peer dependency of WebVH and expose its registry only through its `/anoncreds` subpath. Consumers using that registry must install `@credo-ts/anoncreds` explicitly.
- 526a989: Drop support for Node.js 20, which reached end-of-life. The minimum supported Node.js version is now 22.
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

### Patch Changes

- 4fc9f29: Records now store KMS keys as a `KmsKeyReference` (`{ keyId, kmsBackend }`), so key operations no longer search every backend. Older records still work. Storing a key without its backend logs a warning. Create keys you pass to Credo with `PublicJwk.fromKmsKey(await agent.kms.createKey(...))` to keep the backend. The did:key, did:jwk and did:peer registrars accept a `backend` in `createKey`, and the chained authorization server takes `dpop.kmsBackend`.
  
  Breaking changes:
  
  - `JwsService` and `DidCommV2Signer` take `key` instead of `keyId`, and `JweService` takes `recipientKey` instead of `recipientKeyId`. With a `PublicJwk` the KMS checks that it matches the signing key, so a JWT signed with a DID whose record points at another key now fails.
  - `MdocVerificationSessionRecord.sessionKeyId` is now `sessionKey`.
  - `agent.sdJwtVc.store` and `agent.mdoc.store` throw for a jwk-bound SD-JWT VC or an mdoc without `kmsKeyId` on its credential instances. To keep using the legacy key id, set it as `kmsKeyId`.
  - `createIssuer` and `rotateAccessTokenSigningKey` take `accessTokenSigner` (a `PublicJwk`, a `KmsKeyReference` or `{ createKey }`) instead of `accessTokenSignerKeyType` and `accessTokenSignerKmsBackend`. The issuer stores it in `accessTokenKey`. Older issuers move to it when the key is rotated.
  - Wallet attestations take their key as `walletAttestationKey`, and key attestation bindings require the attested keys as `keys`.
  - Credo no longer sends KMS key ids as `kid` in JWT `jwk` headers, mdoc and DC API structures. Encryption keys in issuer, holder and verifier metadata use the JWK thumbprint as `kid`. Responses to existing verification sessions still decrypt.
- 0a8066d: `KeyManagementApi.sign` requires a new `expectedPublicJwk` option and only returns the signature if the key and algorithm match it. Pass `null` for symmetric keys or when the public key isn't known. This breaks direct `sign` callers. Credo passes the key where the signer has it: a JWS with an `x5c` or `jwk` header, COSE Sign1, linked data proofs, Data Integrity, SD-JWT, DIDComm signature decorators, and the cheqd, Indy VDR, Hedera and webvh DID signers. An mdoc or CWT status list signed with a key that doesn't match its certificate now fails. The key is checked before it signs. If the API already read the key to find its backend, it checks it there. Otherwise it passes `expectedPublicJwk` to the backend, which must check the key before signing and return it as `publicJwk`. `KmsSignOptions` now requires `expectedPublicJwk`, which is `null` when the backend doesn't need to check. Custom backends need to add the check, for example with `assertExpectedSigningKey`. Askar, Node and the secure environment backend do. Askar no longer exports the private key when signing.
- 82a6efd: Update the TypeScript development dependency to TypeScript 7 (`typescript@^7.0.2`, installed as `@typescript/native`) for type checking. The `typescript` package is now an alias of `@typescript/typescript6@^6.0.2`, so tools that use the TypeScript compiler API, such as `tsdown` when generating declaration files, keep working.
  
  This has no effect on runtime behaviour. `getPublicJwkFromDid` in `@credo-ts/openid4vc` now declares its `Promise<PublicJwk>` return type, which is the type it already returned.
- 526a989: feat: support node 26
- 4bff7a3: The did:webvh AnonCreds registry signs again with an `assertionMethod` key of any type Credo maps to an Ed25519 key (`Multikey`, `Ed25519VerificationKey2020`, `Ed25519VerificationKey2018`, `JsonWebKey2020`), preferring `Multikey`. Since #2934 it only looked at `Multikey`, so a DID whose `assertionMethod` key is an `Ed25519VerificationKey2020` could not register a schema, credential definition, revocation registry or status list.
- 357a5da: The `WebVhModule` now adds a `WebVhDidResolver` to the `DidsModule` when you didn't configure one there. `WebVhApi.resolveResource` and the `WebVhAnonCredsRegistry` use that resolver, so its `maxResourceBytes` applies to resources. The `WebVhDidResolver` is no longer registered in the dependency manager. Get it from the `DidsModuleConfig` resolvers instead.
- ab99d11: Only use Ed25519 keys to sign did:webvh attested resources, as the attested resources specification requires `eddsa-jcs-2022`. A non-Ed25519 `Multikey` or `JsonWebKey2020` key in `assertionMethod`, such as a P-256 key, is no longer selected automatically, and an explicit `verificationMethod` that is not an Ed25519 key is rejected. Resolving an attested resource now also fails when its proof uses a cryptosuite other than `eddsa-jcs-2022`.
- 4fc9f29: The did:webvh registrar signs an update with the active update key, wherever its verification method is in the updated DID document. It used the first verification method with a `publicKeyMultibase`, so an update that listed another key first failed. An updated DID document also no longer needs a verification method with a `publicKeyMultibase`.
- Updated dependencies [d490104]
- Updated dependencies [b77a2c3]
- Updated dependencies [61d7d0f]
- Updated dependencies [457f5a6]
- Updated dependencies [0d82593]
- Updated dependencies [da782ba]
- Updated dependencies [c2bb4d5]
- Updated dependencies [0b9531a]
- Updated dependencies [c452dfc]
- Updated dependencies [a75afb3]
- Updated dependencies [a75afb3]
- Updated dependencies [620afe7]
- Updated dependencies [2c4e3a2]
- Updated dependencies [0693029]
- Updated dependencies [798c401]
- Updated dependencies [b77a2c3]
- Updated dependencies [ee69f9d]
- Updated dependencies [8abea64]
- Updated dependencies [3564660]
- Updated dependencies [8a6af0b]
- Updated dependencies [7a1a5c9]
- Updated dependencies [1c18cf8]
- Updated dependencies [33d3f53]
- Updated dependencies [6849789]
- Updated dependencies [626b919]
- Updated dependencies [93907de]
- Updated dependencies [f3d537a]
- Updated dependencies [de1c035]
- Updated dependencies [2485e36]
- Updated dependencies [51bd389]
- Updated dependencies [9eadcb8]
- Updated dependencies [1ee57f6]
- Updated dependencies [49d40bc]
- Updated dependencies [14e84ce]
- Updated dependencies [92f08a0]
- Updated dependencies [3985e5b]
- Updated dependencies [77fe670]
- Updated dependencies [dbde0f1]
- Updated dependencies [526a989]
- Updated dependencies [6849789]
- Updated dependencies [6849789]
- Updated dependencies [820d809]
- Updated dependencies [c452dfc]
- Updated dependencies [5cb5e46]
- Updated dependencies [eb5b763]
- Updated dependencies [3354c95]
- Updated dependencies [e243cc9]
- Updated dependencies [a362176]
- Updated dependencies [4500aca]
- Updated dependencies [b2ac66a]
- Updated dependencies [165329c]
- Updated dependencies [4c2f93b]
- Updated dependencies [82a2e7c]
- Updated dependencies [4fc9f29]
- Updated dependencies [1de1ead]
- Updated dependencies [fb968ea]
- Updated dependencies [fb968ea]
- Updated dependencies [fb968ea]
- Updated dependencies [820d809]
- Updated dependencies [0a8066d]
- Updated dependencies [716cb84]
- Updated dependencies [0a8066d]
- Updated dependencies [56734e3]
- Updated dependencies [82a6efd]
- Updated dependencies [667c462]
- Updated dependencies [9303c90]
- Updated dependencies [87e9c1a]
- Updated dependencies [87e9c1a]
- Updated dependencies [d865973]
- Updated dependencies [620afe7]
- Updated dependencies [1bbcdc3]
- Updated dependencies [0a8066d]
- Updated dependencies [4c4bcba]
- Updated dependencies [cf46149]
- Updated dependencies [56516ee]
- Updated dependencies [333bfb7]
- Updated dependencies [0aa231d]
- Updated dependencies [4fed115]
- Updated dependencies [aadabc9]
- Updated dependencies [e930e66]
- Updated dependencies [ae0fe8e]
- Updated dependencies [ee69f9d]
- Updated dependencies [357a5da]
- Updated dependencies [0814729]
- Updated dependencies [2e13dd1]
- Updated dependencies [fb99743]
- Updated dependencies [b9c051d]
- Updated dependencies [d93f2c5]
- Updated dependencies [526a989]
- Updated dependencies [4fc9f29]
- Updated dependencies [1bdf6f1]
- Updated dependencies [144ca38]
- Updated dependencies [d086b7a]
- Updated dependencies [3678fb3]
- Updated dependencies [c705815]
- Updated dependencies [620afe7]
- Updated dependencies [b21bba5]
- Updated dependencies [0a8066d]
- Updated dependencies [d865973]
- Updated dependencies [3354c95]
- Updated dependencies [0523bd0]
- Updated dependencies [d865973]
- Updated dependencies [0b7ba8d]
- Updated dependencies [8a6af0b]
- Updated dependencies [e37b36e]
- Updated dependencies [8178149]
- Updated dependencies [7ba15bc]
- Updated dependencies [0a8066d]
- Updated dependencies [194cf1e]
- Updated dependencies [ac3b95b]
- Updated dependencies [3d4b386]
- Updated dependencies [ae0fe8e]
- Updated dependencies [cbfe06b]
- Updated dependencies [47691c2]
- Updated dependencies [1ee57f6]
- Updated dependencies [faaf1e0]
- Updated dependencies [56ae9a6]
- Updated dependencies [47691c2]
- Updated dependencies [93907de]
- Updated dependencies [94faeed]
- Updated dependencies [dbbef02]
- Updated dependencies [faaf1e0]
- Updated dependencies [47691c2]
- Updated dependencies [dbafd1e]
- Updated dependencies [2151443]
- Updated dependencies [d865973]
- Updated dependencies [e2be602]
- Updated dependencies [8ce03d9]
- Updated dependencies [c05145a]
- Updated dependencies [d865973]
- Updated dependencies [ad928f5]
- Updated dependencies [808e873]
- Updated dependencies [d865973]
- Updated dependencies [81265f5]
  - @credo-ts/anoncreds@0.8.0
  - @credo-ts/core@0.8.0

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
- 5840d28: fix(webvh): use a verification method URL in DID log proofs
- eb4aa3c: fix(webvh): bump didwebvh-ts version to 2.8.0. This solves a hash calculation bug that makes previous DIDs created with this library incompatible with the spec. As a result, DIDs created with previous versions of Credo will fail to resolve. See https://github.com/decentralized-identity/didwebvh-ts/issues/93.
- cfe86fa: X509 trusted certificates now can be provided in a new format. Previously it was a list of base64/pem/der encoded certificates, but now you can _also_ provide a list of objects in the format `[{issuance: string[], status? :string[]}]`. This is used for the new status indicator on mdoc. First, it looks for the used `issuance` trusted certificates and then validates the `status`, if available, with the `status` trusted certificates associated with the `issuance` property.
- 2424a0b: Sign did:webvh attested resources with a verification method authorized for the proof purpose
  
  Attested resource proofs use the `assertionMethod` proof purpose, but the signing key was selected as
  `verificationMethod[0]` without checking that it is referenced from `assertionMethod`. Resources were
  written successfully and then failed to resolve with `Resolved resource proof is invalid.`
  
  - Resource registration now selects a verification method authorized for `assertionMethod`, and
    validates an explicitly passed `options.verificationMethod` against that purpose.
  - Newly created did:webvh dids reference their verification method from `assertionMethod`, and updating
    a did no longer drops it.
  - `verifyProof` asserts the expected proof purpose and logs the issues returned by the verifier.
  
  Existing dids need an `agent.dids.update` adding that reference, and the updated log republished, before
  resources they sign will verify.
- 182c8f7: Migrate `WebVhAnonCredsRegistry` proof creation/verification to use the core `W3cDataIntegrityApi` instead of a vendored `eddsa-jcs-2022` cryptosuite. This removes the duplicated cryptosuite implementation from `@credo-ts/webvh` in favor of `@credo-ts/core`'s W3C VC Data Integrity module.
- cfe86fa: TokenStatusList is a new standard module on the agent. It allows you to create/update/fetch token status lists. It is up to the user to host this, this can be easily done with the `statusList` you receive from the `agent.tokenStatusList.createTokenStatusList(...)` function. Updating the statuslist allows you to change the status list credential state from valid to invalid, but also update the expiry time, rotate certificates, change signing algorithm, etc. Signatures are the default and mac should only be used if the user is aware of the security implications and has good reason to do so.
- Updated dependencies [9f4278b]
- Updated dependencies [f127ff5]
- Updated dependencies [5cfcadb]
- Updated dependencies [84dfcf4]
- Updated dependencies [b75467c]
- Updated dependencies [e80900a]
- Updated dependencies [8ded8d2]
- Updated dependencies [fd5016d]
- Updated dependencies [d45aec0]
- Updated dependencies [5cfcadb]
- Updated dependencies [097c831]
- Updated dependencies [20d6ab1]
- Updated dependencies [bc4638e]
- Updated dependencies [bc4638e]
- Updated dependencies [bc4638e]
- Updated dependencies [907f12f]
- Updated dependencies [bc4638e]
- Updated dependencies [96dc69b]
- Updated dependencies [7dfafeb]
- Updated dependencies [3a3eb03]
- Updated dependencies [23c354e]
- Updated dependencies [907cc54]
- Updated dependencies [339f4cc]
- Updated dependencies [bc4638e]
- Updated dependencies [5cfcadb]
- Updated dependencies [f127ff5]
- Updated dependencies [cfe86fa]
- Updated dependencies [e97c18b]
- Updated dependencies [121dd14]
- Updated dependencies [b75467c]
- Updated dependencies [cfe86fa]
- Updated dependencies [0a58888]
- Updated dependencies [1e2088f]
  - @credo-ts/core@0.7.1
  - @credo-ts/anoncreds@0.7.1

## 0.7.0

### Minor Changes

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

- Updated dependencies [5056b97]
- Updated dependencies [b75f0bf]
- Updated dependencies [e0c829e]
- Updated dependencies [120cee8]
- Updated dependencies [c1ab9be]
- Updated dependencies [10a3ce5]
- Updated dependencies [cc65c27]
- Updated dependencies [1a652e3]
- Updated dependencies [b7aec4e]
  - @credo-ts/core@0.7.0
  - @credo-ts/anoncreds@0.7.0

## 0.6.3

### Patch Changes

- 63802e7: feat: allow adding extra metadata to AnonCreds objects
- 7830c2e: bump `didwebvh-ts` to `2.7.2`
- Updated dependencies [73d2d59]
  - @credo-ts/core@0.6.3
  - @credo-ts/anoncreds@0.6.3

## 0.6.2

### Patch Changes

- Updated dependencies [b9bd214]
- Updated dependencies [69acbc3]
- Updated dependencies [4a4473c]
- Updated dependencies [2c15356]
- Updated dependencies [4989dd9]
- Updated dependencies [0f7171a]
- Updated dependencies [e441cc1]
- Updated dependencies [1969c67]
- Updated dependencies [620bb38]
- Updated dependencies [2073110]
- Updated dependencies [620bb38]
  - @credo-ts/core@0.6.2
  - @credo-ts/anoncreds@0.6.2

## 0.6.1

### Patch Changes

- Updated dependencies [9f60e1b]
  - @credo-ts/core@0.6.1
  - @credo-ts/anoncreds@0.6.1

## 0.6.0

### Minor Changes

- bc6f0c7: Add support for ESM module syntax.

  - Use `tsdown` to bundle for ESM -> tsdown is based on rust, so it should help with performance
  - Update to `vitest` since jest doesn't work well with ESM -> this should also help with performance
  - Simplify type checking -> just a single type check script instead of one for all packages. This should help with performance.

  NOTE: Since React Native bundles your code, the update to ESM should not cause issues. In addition all latest minor releases of Node 20 and 22 now support requiring ESM modules. This means that even if you project is still a CommonJS project, it can now depend on ESM modules. For this reason Credo is now fully an ESM module.

  Initially we added support for both CJS and ESM in parallel. However this caused issues with some libraries requiring the CJS output, and other the ESM output. Since Credo is only meant to be installed a single time for the dependency injection to work correctly, this resulted in unexpected behavior.

- 31f3c8b: Add WebVH DID method implementation using didwebvh-ts package

### Patch Changes

- df48452: feat(webvh): support AnonCreds object registration (schema, credential definition, revocation definition, revocation status lists)
- Updated dependencies [55318b2]
- Updated dependencies [e936068]
- Updated dependencies [43148b4]
- Updated dependencies [2d10ec3]
- Updated dependencies [6d83136]
- Updated dependencies [312a7b2]
- Updated dependencies [1495177]
- Updated dependencies [2cace9c]
- Updated dependencies [879ed2c]
- Updated dependencies [297d209]
- Updated dependencies [2312bb8]
- Updated dependencies [11827cc]
- Updated dependencies [9f78a6e]
- Updated dependencies [297d209]
- Updated dependencies [0500765]
- Updated dependencies [2cace9c]
- Updated dependencies [bea846b]
- Updated dependencies [13cd8cb]
- Updated dependencies [2cace9c]
- Updated dependencies [15acc49]
- Updated dependencies [df7580c]
- Updated dependencies [e936068]
- Updated dependencies [16f109f]
- Updated dependencies [e936068]
- Updated dependencies [617b523]
- Updated dependencies [90caf61]
- Updated dependencies [b5fc7a6]
- Updated dependencies [e936068]
- Updated dependencies [dca4fdf]
- Updated dependencies [9f78a6e]
- Updated dependencies [14673b1]
- Updated dependencies [0c274fe]
- Updated dependencies [2cace9c]
- Updated dependencies [607659a]
- Updated dependencies [44b1866]
- Updated dependencies [5f08bc6]
- Updated dependencies [27f971d]
- Updated dependencies [cacd8ee]
- Updated dependencies [e936068]
- Updated dependencies [2d10ec3]
- Updated dependencies [0500765]
- Updated dependencies [1a4182e]
- Updated dependencies [8be3d67]
- Updated dependencies [90caf61]
- Updated dependencies [9f78a6e]
- Updated dependencies [e936068]
- Updated dependencies [290ff19]
- Updated dependencies [8baa7d7]
- Updated dependencies [decbcac]
- Updated dependencies [9df09fa]
- Updated dependencies [2cace9c]
- Updated dependencies [70c849d]
- Updated dependencies [0c274fe]
- Updated dependencies [897c834]
- Updated dependencies [5ff7bba]
- Updated dependencies [a53fc54]
- Updated dependencies [81e3571]
- Updated dependencies [9ef54ba]
- Updated dependencies [8533cd6]
- Updated dependencies [e936068]
- Updated dependencies [edd2edc]
- Updated dependencies [e296877]
- Updated dependencies [9f78a6e]
- Updated dependencies [1f74337]
- Updated dependencies [c5e2a21]
- Updated dependencies [d59e889]
- Updated dependencies [e936068]
- Updated dependencies [645363d]
- Updated dependencies [e80794b]
- Updated dependencies [9f78a6e]
- Updated dependencies [9f78a6e]
- Updated dependencies [8baa7d7]
- Updated dependencies [d06669c]
- Updated dependencies [decbcac]
- Updated dependencies [9befbcb]
- Updated dependencies [6c8ab94]
- Updated dependencies [bc6f0c7]
- Updated dependencies [8be3d67]
- Updated dependencies [bd28bba]
- Updated dependencies [0d49804]
- Updated dependencies [27f971d]
  - @credo-ts/core@0.6.0
  - @credo-ts/anoncreds@0.6.0
