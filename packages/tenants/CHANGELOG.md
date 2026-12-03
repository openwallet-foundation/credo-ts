# Changelog

## 0.8.0

### Minor Changes

- 526a989: Drop support for Node.js 20, which reached end-of-life. The minimum supported Node.js version is now 22.
- 75fdfd0: Breaking: an agent with the tenants module throws on initialize when its cache is the `SingleContextStorageLruCache`, which is the default when no `CacheModule` is registered. That cache only supports one agent context and failed once a second tenant used it. Register the `CacheModule` with another cache.
  
  ```ts
  new Agent({
    modules: {
      tenants: new TenantsModule(),
      cache: new CacheModule({ cache: new InMemoryLruCache({ limit: 500 }) }),
    },
  })
  ```
- c452dfc: The id, status and storage version of the tenant record, which are read every time a tenant session is opened, now come from the cache of the agent's `CacheModule`, with an expiry of 30 seconds. The rest of the record is not cached. The new `tenantRecordCache` option of the tenants module config changes the expiry, or turns the cache off with `false`.
  
  ```ts
  new TenantsModule({
    tenantRecordCache: { expiryInSeconds: 60 },
  })
  ```
  
  When running multiple instances, use a cache that is shared between them, such as `RedisCache` from `@credo-ts/redis-cache`. A tenant that is deactivated, deleted or updated is removed from the cache, so with a shared cache the change takes effect on every instance at once. With a cache per instance, such as `InMemoryLruCache`, the other instances keep opening sessions for a deactivated or deleted tenant until the entry expires. The same goes for every instance when removing the tenant from the cache fails. The update or delete still succeeds and an error is logged.

### Patch Changes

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
- 46700e9: Add a status (active/inactive) to tenant records. Sessions can not be opened for inactive tenants, so inbound DIDComm messages and endpoints such as OpenID4VC result in an error for the tenant. Use `tenants.updateTenantStatus` to change the status, and pass `allowInactive: true` to `getTenantAgent`/`withTenantAgent` to deliberately open a session for an inactive tenant. Existing tenant records are considered active.
- 82a6efd: Update the TypeScript development dependency to TypeScript 7 (`typescript@^7.0.2`, installed as `@typescript/native`) for type checking. The `typescript` package is now an alias of `@typescript/typescript6@^6.0.2`, so tools that use the TypeScript compiler API, such as `tsdown` when generating declaration files, keep working.
  
  This has no effect on runtime behaviour. `getPublicJwkFromDid` in `@credo-ts/openid4vc` now declares its `Promise<PublicJwk>` return type, which is the type it already returned.
- 526a989: feat: support node 26
- c705815: Add `Repository.deleteByQuery` to delete all records that match a query and return how many were deleted. It uses the new optional `StorageService.deleteByQuery` when the storage service implements it, which Askar does with a single bulk delete. Other storage services fall back to finding the records and deleting them one by one. It emits one `RecordsDeletedByQuery` event with the record type, query and number of deleted records, and no `RecordDeleted` event per record.
  
  Deleting a tenant now deletes its tenant routing records with `deleteByQuery`, without loading them first.
- e37b36e: Log levels follow one rule: info is for lifecycle and administrative events, and anything logged per request or per message is debug.
  
  - The `Creating agent with config` log is written at debug for tenant agents. The root agent still logs it at info.
  - The DIDComm `Automatically sending ... with autoAccept` logs are written at debug instead of info.
  - OpenID4VC error responses with a status below 500 are logged at info instead of warn. A presentation that fails verification is logged at debug, since its reason is in the error response log.
  - Deleting a tenant, updating a tenant's storage and shutting down the agent are logged at info.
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
- Updated dependencies [457f5a6]
- Updated dependencies [c2bb4d5]
- Updated dependencies [0b9531a]
- Updated dependencies [c452dfc]
- Updated dependencies [a75afb3]
- Updated dependencies [a75afb3]
- Updated dependencies [620afe7]
- Updated dependencies [2c4e3a2]
- Updated dependencies [1689ee4]
- Updated dependencies [0693029]
- Updated dependencies [798c401]
- Updated dependencies [1689ee4]
- Updated dependencies [ed4a10d]
- Updated dependencies [ed4a10d]
- Updated dependencies [b77a2c3]
- Updated dependencies [ee69f9d]
- Updated dependencies [8abea64]
- Updated dependencies [0627b6a]
- Updated dependencies [3564660]
- Updated dependencies [8a6af0b]
- Updated dependencies [7a1a5c9]
- Updated dependencies [33d3f53]
- Updated dependencies [6849789]
- Updated dependencies [93907de]
- Updated dependencies [f3d537a]
- Updated dependencies [de1c035]
- Updated dependencies [2485e36]
- Updated dependencies [51bd389]
- Updated dependencies [9eadcb8]
- Updated dependencies [1ee57f6]
- Updated dependencies [14e84ce]
- Updated dependencies [34e21e6]
- Updated dependencies [218237d]
- Updated dependencies [63f8684]
- Updated dependencies [9a6bbdb]
- Updated dependencies [fac9757]
- Updated dependencies [95b0dd5]
- Updated dependencies [81265f5]
- Updated dependencies [b77a2c3]
- Updated dependencies [92f08a0]
- Updated dependencies [c0464d5]
- Updated dependencies [3d4b386]
- Updated dependencies [9105c2d]
- Updated dependencies [7f0b154]
- Updated dependencies [b51f8b5]
- Updated dependencies [75f7139]
- Updated dependencies [3985e5b]
- Updated dependencies [366120e]
- Updated dependencies [77fe670]
- Updated dependencies [dbde0f1]
- Updated dependencies [526a989]
- Updated dependencies [6849789]
- Updated dependencies [6849789]
- Updated dependencies [820d809]
- Updated dependencies [c452dfc]
- Updated dependencies [5cb5e46]
- Updated dependencies [e336427]
- Updated dependencies [eb5b763]
- Updated dependencies [3354c95]
- Updated dependencies [4dd128a]
- Updated dependencies [82a6efd]
- Updated dependencies [e243cc9]
- Updated dependencies [da2a293]
- Updated dependencies [a362176]
- Updated dependencies [4500aca]
- Updated dependencies [b2ac66a]
- Updated dependencies [165329c]
- Updated dependencies [4c2f93b]
- Updated dependencies [82a2e7c]
- Updated dependencies [dde35e0]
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
- Updated dependencies [c25a507]
- Updated dependencies [d865973]
- Updated dependencies [620afe7]
- Updated dependencies [1bbcdc3]
- Updated dependencies [0a8066d]
- Updated dependencies [4c4bcba]
- Updated dependencies [e851280]
- Updated dependencies [c25a507]
- Updated dependencies [3c27483]
- Updated dependencies [7fb55cc]
- Updated dependencies [cf46149]
- Updated dependencies [56516ee]
- Updated dependencies [333bfb7]
- Updated dependencies [0aa231d]
- Updated dependencies [4fed115]
- Updated dependencies [4b137e8]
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
- Updated dependencies [25199e8]
- Updated dependencies [4fc9f29]
- Updated dependencies [1689ee4]
- Updated dependencies [d086b7a]
- Updated dependencies [3678fb3]
- Updated dependencies [c705815]
- Updated dependencies [620afe7]
- Updated dependencies [b21bba5]
- Updated dependencies [626b919]
- Updated dependencies [0a8066d]
- Updated dependencies [d865973]
- Updated dependencies [3354c95]
- Updated dependencies [0523bd0]
- Updated dependencies [d865973]
- Updated dependencies [0b7ba8d]
- Updated dependencies [2f20e2e]
- Updated dependencies [8a6af0b]
- Updated dependencies [e37b36e]
- Updated dependencies [8178149]
- Updated dependencies [b1090de]
- Updated dependencies [78d5cfb]
- Updated dependencies [7ba15bc]
- Updated dependencies [0a8066d]
- Updated dependencies [194cf1e]
- Updated dependencies [ac3b95b]
- Updated dependencies [ae0fe8e]
- Updated dependencies [64fec67]
- Updated dependencies [cbfe06b]
- Updated dependencies [47691c2]
- Updated dependencies [1ee57f6]
- Updated dependencies [faaf1e0]
- Updated dependencies [56ae9a6]
- Updated dependencies [47691c2]
- Updated dependencies [93907de]
- Updated dependencies [94faeed]
- Updated dependencies [02fb7ee]
- Updated dependencies [dbbef02]
- Updated dependencies [faaf1e0]
- Updated dependencies [47691c2]
- Updated dependencies [eab1d3b]
- Updated dependencies [8114e84]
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
  - @credo-ts/didcomm@0.8.0
  - @credo-ts/core@0.8.0

## 0.7.1

### Patch Changes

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
  - @credo-ts/didcomm@0.7.1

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
- Updated dependencies [120cee8]
- Updated dependencies [c1ab9be]
- Updated dependencies [10a3ce5]
- Updated dependencies [10a3ce5]
- Updated dependencies [cc65c27]
- Updated dependencies [b7aec4e]
  - @credo-ts/core@0.7.0
  - @credo-ts/didcomm@0.7.0

## 0.6.3

### Patch Changes

- Updated dependencies [73d2d59]
  - @credo-ts/core@0.6.3
  - @credo-ts/didcomm@0.6.3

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
  - @credo-ts/didcomm@0.6.2

## 0.6.1

### Patch Changes

- Updated dependencies [9f60e1b]
- Updated dependencies [251cbe5]
  - @credo-ts/core@0.6.1
  - @credo-ts/didcomm@0.6.1

## 0.6.0

### Minor Changes

- 879ed2c: deprecate node 18
- e936068: when signing in Credo, it is now required to always reference a key id. For DIDs this is extracted from the DidRecord, and for JWKs (e.g. in holder binding) this is extracted form the `kid` of the JWK. For X509 certificates you need to make sure there is a key id attached to the certificate manually for now, since we don't have a X509 record like we have a DidRecord. For x509 certificates created before 0.6 you can use the legacy key id (`certificate.keyId = certificate.publicJwk.legacyKeyId`), for certificates created after 0.6 you need to manually store the key id and set it on the certificate after decoding.

  For this reason, we now require instances of X509 certificates where we used to require encoded certificates, to allow you to set the keyId on the certificate beforehand.

- e936068: The `Key` and `Jwk` classes have been removed in favour of a new `PublicJwk` class, and all APIs in Credo have been updated to use the new `PublicJwk` class. Leveraging Jwk as the base for all APIs provides more flexility and makes it easier to support key types where it's not always so easy to extract the raw public key bytes. In addition all the previous Jwk relatedfunctionality has been replaced with the new KMS jwk functionalty. For example `JwaSignatureAlgorithm` is now `Kms.KnownJwaSignatureAlgorithms`.
- e936068: The wallet API has been completely rewritten to be more generic, support multiple backends at the same time, support generic encrypting and decryption, support symmetric keys, and enable backends that use key ids rather than the public key to identify a key. This has resulted in significant breaking changes, and all usages of the wallet api should be updated to use the new `agent.kms` APIs. In addition the wallet is not available anymore on the agentContext. If you used this, instead inject the KMS API using `agentContext.resolve(Kms.KeyManagementApi)`.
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

- bc6f0c7: Add support for ESM module syntax.

  - Use `tsdown` to bundle for ESM -> tsdown is based on rust, so it should help with performance
  - Update to `vitest` since jest doesn't work well with ESM -> this should also help with performance
  - Simplify type checking -> just a single type check script instead of one for all packages. This should help with performance.

  NOTE: Since React Native bundles your code, the update to ESM should not cause issues. In addition all latest minor releases of Node 20 and 22 now support requiring ESM modules. This means that even if you project is still a CommonJS project, it can now depend on ESM modules. For this reason Credo is now fully an ESM module.

  Initially we added support for both CJS and ESM in parallel. However this caused issues with some libraries requiring the CJS output, and other the ESM output. Since Credo is only meant to be installed a single time for the dependency injection to work correctly, this resulted in unexpected behavior.

### Patch Changes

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
- 13cd8cb: feat: support node 22
- Updated dependencies [55318b2]
- Updated dependencies [e936068]
- Updated dependencies [43148b4]
- Updated dependencies [2d10ec3]
- Updated dependencies [6d83136]
- Updated dependencies [312a7b2]
- Updated dependencies [1495177]
- Updated dependencies [1810764]
- Updated dependencies [2cace9c]
- Updated dependencies [879ed2c]
- Updated dependencies [297d209]
- Updated dependencies [2312bb8]
- Updated dependencies [11827cc]
- Updated dependencies [9f78a6e]
- Updated dependencies [297d209]
- Updated dependencies [652ade8]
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
- Updated dependencies [14673b1]
- Updated dependencies [0c274fe]
- Updated dependencies [2cace9c]
- Updated dependencies [607659a]
- Updated dependencies [44b1866]
- Updated dependencies [5f08bc6]
- Updated dependencies [27f971d]
- Updated dependencies [cacd8ee]
- Updated dependencies [0d877f5]
- Updated dependencies [e936068]
- Updated dependencies [2d10ec3]
- Updated dependencies [09ea6e3]
- Updated dependencies [0500765]
- Updated dependencies [1a4182e]
- Updated dependencies [8be3d67]
- Updated dependencies [a4f443b]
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
- Updated dependencies [11545ce]
- Updated dependencies [645363d]
- Updated dependencies [e80794b]
- Updated dependencies [9f78a6e]
- Updated dependencies [9f78a6e]
- Updated dependencies [8baa7d7]
- Updated dependencies [d06669c]
- Updated dependencies [decbcac]
- Updated dependencies [6c8ab94]
- Updated dependencies [bc6f0c7]
- Updated dependencies [676af7f]
- Updated dependencies [d9e04db]
- Updated dependencies [d6086e9]
- Updated dependencies [8be3d67]
- Updated dependencies [bd28bba]
- Updated dependencies [0d49804]
- Updated dependencies [27f971d]
  - @credo-ts/core@0.6.0
  - @credo-ts/didcomm@0.6.0

## 0.5.13

### Patch Changes

- Updated dependencies [595c3d6]
  - @credo-ts/core@0.5.13

## 0.5.12

### Patch Changes

- Updated dependencies [3c85565]
- Updated dependencies [3c85565]
- Updated dependencies [7d51fcb]
- Updated dependencies [9756a4a]
  - @credo-ts/core@0.5.12

## 0.5.11

### Patch Changes

- @credo-ts/core@0.5.11

## 0.5.10

### Patch Changes

- Updated dependencies [fa62b74]
  - @credo-ts/core@0.5.10

## 0.5.9

### Patch Changes

- @credo-ts/core@0.5.9

## 0.5.8

### Patch Changes

- Updated dependencies [3819eb2]
- Updated dependencies [15d0a54]
- Updated dependencies [a5235e7]
  - @credo-ts/core@0.5.8

## 0.5.7

### Patch Changes

- Updated dependencies [352383f]
- Updated dependencies [1044c9d]
  - @credo-ts/core@0.5.7

## 0.5.6

### Patch Changes

- 66e696d: Fix build issue causing error with importing packages in 0.5.5 release
- Updated dependencies [66e696d]
  - @credo-ts/core@0.5.6

## 0.5.5

### Patch Changes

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
- Updated dependencies [3239ef3]
- Updated dependencies [d548fa4]
- Updated dependencies [482a630]
  - @credo-ts/core@0.5.5

## [0.5.3](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.2...v0.5.3) (2024-05-01)

**Note:** Version bump only for package @credo-ts/tenants

## [0.5.2](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.1...v0.5.2) (2024-04-26)

### Bug Fixes

- close tenant session after migration ([#1835](https://github.com/openwallet-foundation/credo-ts/issues/1835)) ([eb2c513](https://github.com/openwallet-foundation/credo-ts/commit/eb2c51384c077038e6cd38c1ab737d0d47c1b81e))

### Features

- **tenants:** return value from withTenatnAgent ([#1832](https://github.com/openwallet-foundation/credo-ts/issues/1832)) ([8371d87](https://github.com/openwallet-foundation/credo-ts/commit/8371d8728685295a1f648ca677cc6de2cb873c09))

## [0.5.1](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.0...v0.5.1) (2024-03-28)

**Note:** Version bump only for package @credo-ts/tenants

# [0.5.0](https://github.com/openwallet-foundation/credo-ts/compare/v0.4.2...v0.5.0) (2024-03-13)

### Features

- **openid4vc:** persistance and events ([#1793](https://github.com/openwallet-foundation/credo-ts/issues/1793)) ([f4c386a](https://github.com/openwallet-foundation/credo-ts/commit/f4c386a6ccf8adb829cad30b81d524e6ffddb029))
- optional backup on storage migration ([#1745](https://github.com/openwallet-foundation/credo-ts/issues/1745)) ([81ff63c](https://github.com/openwallet-foundation/credo-ts/commit/81ff63ccf7c71eccf342899d298a780d66045534))
- **tenants:** expose get all tenants on public API ([#1731](https://github.com/openwallet-foundation/credo-ts/issues/1731)) ([f11f8fd](https://github.com/openwallet-foundation/credo-ts/commit/f11f8fdf7748b015a6f321fb16da2b075e1267ca))
- **tenants:** support for tenant storage migration ([#1747](https://github.com/openwallet-foundation/credo-ts/issues/1747)) ([12c617e](https://github.com/openwallet-foundation/credo-ts/commit/12c617efb45d20fda8965b9b4da24c92e975c9a2))

## [0.4.2](https://github.com/hyperledger/aries-framework-javascript/compare/v0.4.1...v0.4.2) (2023-10-05)

**Note:** Version bump only for package @credo-ts/tenants

## [0.4.1](https://github.com/hyperledger/aries-framework-javascript/compare/v0.4.0...v0.4.1) (2023-08-28)

### Features

- support askar profiles for multi-tenancy ([#1538](https://github.com/hyperledger/aries-framework-javascript/issues/1538)) ([e448a2a](https://github.com/hyperledger/aries-framework-javascript/commit/e448a2a58dddff2cdf80c4549ea2d842a54b43d1))

# [0.4.0](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.3...v0.4.0) (2023-06-03)

### Bug Fixes

- **tenant:** Correctly configure storage for multi tenant agents ([#1359](https://github.com/hyperledger/aries-framework-javascript/issues/1359)) ([7795975](https://github.com/hyperledger/aries-framework-javascript/commit/779597563a4236fdab851df9e102dca18ce2d4e4)), closes [hyperledger#1353](https://github.com/hyperledger/issues/1353)

## [0.3.3](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.2...v0.3.3) (2023-01-18)

### Bug Fixes

- fix typing issues with typescript 4.9 ([#1214](https://github.com/hyperledger/aries-framework-javascript/issues/1214)) ([087980f](https://github.com/hyperledger/aries-framework-javascript/commit/087980f1adf3ee0bc434ca9782243a62c6124444))

## [0.3.2](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.1...v0.3.2) (2023-01-04)

### Bug Fixes

- **credentials:** typing if no modules provided ([#1188](https://github.com/hyperledger/aries-framework-javascript/issues/1188)) ([541356e](https://github.com/hyperledger/aries-framework-javascript/commit/541356e866bcd3ce06c69093d8cb6100dca4d09f))

## [0.3.1](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.0...v0.3.1) (2022-12-27)

**Note:** Version bump only for package @credo-ts/tenants

# [0.3.0](https://github.com/hyperledger/aries-framework-javascript/compare/v0.2.5...v0.3.0) (2022-12-22)

**Note:** Version bump only for package @credo-ts/tenants
