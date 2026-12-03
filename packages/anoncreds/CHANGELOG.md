# Changelog

## 0.8.0

### Minor Changes

- b77a2c3: The storage migration from version 0.4 to 0.5 does not resolve the `did:sov` DID of an issuer anymore to find the indy namespace of a credential with unqualified identifiers. The migration reads the namespace from the cache that the indy-vdr pool service wrote when the credential was issued, and it fails for the credential when the namespace is not cached.
- 457f5a6: Make DIDComm an optional peer of AnonCreds. Supply the Data Integrity link-secret binding provider explicitly through the format service's linkSecretBinding option instead of the removed DI token. Move auto-accept helpers to the DIDComm subpath. Legacy storage migrations preserve the existing upgrade sequence without statically or dynamically importing DIDComm from the AnonCreds root. Only users upgrading from a version of Credo TS before v0.5.x whose stores still need migration to storage version 0.5 need the new migration provider to preserve historical DIDComm exchange links: explicitly configure `migrationProvider: new AnonCredsDidCommMigrationProvider()` from `@credo-ts/anoncreds/didcomm` and register the DIDComm credentials module. Stores created with v0.5.x or later, and older stores already migrated to storage version 0.5, do not need the provider. Without this integration, the AnonCreds 0.3.1→0.4 migration skips exchange-record updates with a warning. The 0.4→0.5 migration continues converting credentials without relinking exchange records, with warnings; the credentials remain usable independently. Skipped exchange updates are not retried automatically if DIDComm is enabled later. Unexpected migration failures stop the storage update.
- 798c401: Remove deprecated AnonCreds Data Integrity compatibility aliases. Use the canonical AnonCreds W3C credential APIs and `DidCommDataIntegrityCredentialFormatService` from `@credo-ts/didcomm` instead.
- 1c18cf8: Expose the canonical AnonCreds W3C proof APIs from `@credo-ts/anoncreds`, as established by the v0.7.x API migration. Remove the deprecated AnonCreds DIDComm formats and protocols from the package root and expose them through `@credo-ts/anoncreds/didcomm`, while keeping DIDComm as a required AnonCreds dependency. Make AnonCreds an optional peer dependency of WebVH and expose its registry only through its `/anoncreds` subpath. Consumers using that registry must install `@credo-ts/anoncreds` explicitly.
- dbde0f1: Remove the deprecated DIDComm v1 protocols: Connection (RFC 0160), Issue Credential v1 (RFC 0036) and Present Proof v1 (RFC 0037).
  
  `@credo-ts/didcomm`:
  
  - The agent does not register or advertise the `https://didcomm.org/connections/1.0` protocol anymore. Use the DID Exchange protocol (`DidCommHandshakeProtocol.DidExchange`) to create connections.
  - The `DidCommConnectionInvitationMessage`, `DidCommConnectionRequestMessage`, `DidCommConnectionResponseMessage` and `DidCommConnectionProblemReportMessage` classes, their handlers, the `DidCommConnectionRole` and `DidCommConnectionState` enums, `DidCommHandshakeProtocol.Connections` and `DidCommInvitationType.Connection` are removed.
  - The `createLegacyInvitation` method is removed from the out of band API. `receiveInvitation` only accepts a `DidCommOutOfBandInvitation`. The agent does not parse invitation URLs with a `c_i` query parameter anymore. Legacy connectionless invitations (`d_m` query parameter) are still supported.
  - The `imageUrl` option is removed from the receive and accept invitation methods of the out of band API. Only the connection protocol used this value.
  - The `rfc0160State` getter is removed from `DidCommConnectionRecord`.
  - The `DidCommConnectionService` does not contain the `createRequest`, `processRequest`, `createResponse`, `processResponse`, `processAck` and `processProblemReport` methods anymore.
  - The storage migration from version 0.1 to 0.2 still migrates connection records that were created with the connection protocol.
  
  `@credo-ts/anoncreds`:
  
  - The `DidCommCredentialV1Protocol` and `DidCommProofV1Protocol` classes and their messages are removed from `@credo-ts/anoncreds/didcomm`. Use `DidCommCredentialV2Protocol` and `DidCommProofV2Protocol` from `@credo-ts/didcomm` instead. The `LegacyIndyDidCommCredentialFormatService` and `LegacyIndyDidCommProofFormatService` can still be used with the v2 protocols.
- 526a989: Drop support for Node.js 20, which reached end-of-life. The minimum supported Node.js version is now 22.
- eb5b763: Keep Revocation Notification V2 in DIDComm and make credential identifier handling configurable through
  `DidCommCredentialsModuleConfig.revocationNotificationFormats`. Export an AnonCreds format service for
  `anoncreds` and `indy-anoncreds`, with registry-aware identifier variant lookup; retire the AnonCreds-only
  Revocation Notification V1 protocol.
  
  Migration: `revocationNotificationFormats` defaults to an empty list. To continue receiving AnonCreds
  Revocation Notification V2 messages after upgrading, explicitly register the AnonCreds format service
  in your DIDComm credentials configuration. Registering `AnonCredsModule` alone does not enable these
  notifications. The format service supports both `anoncreds` and `indy-anoncreds` identifiers:
  
  ```ts
  import { AnonCredsDidCommRevocationNotificationFormatService } from '@credo-ts/anoncreds/didcomm'
  import { DidCommModule } from '@credo-ts/didcomm'
  
  const didcomm = new DidCommModule({
    credentials: {
      revocationNotificationFormats: [new AnonCredsDidCommRevocationNotificationFormatService()],
    },
  })
  ```
  
  Without a configured format service, the V2 handler and feature are not registered.
- 1bdf6f1: Move did:indy identifier utilities into `@credo-ts/indy-vdr` and make its AnonCreds registry optional.
  
  - Import `IndyVdrAnonCredsRegistry` from `@credo-ts/indy-vdr/anoncreds` instead of `@credo-ts/indy-vdr`.
  - Import `IndyVdrRegisterSchema`, `IndyVdrRegisterSchemaInternalOptions`, `IndyVdrRegisterSchemaExternalCreateOptions`, `IndyVdrRegisterSchemaExternalSubmitOptions`, `IndyVdrRegisterSchemaReturnStateAction`, `IndyVdrRegisterSchemaReturn`, and `IndyVdrRegisterSchemaOptions` from `@credo-ts/indy-vdr/anoncreds` instead of `@credo-ts/indy-vdr`.
  - Import `IndyVdrRegisterCredentialDefinition`, `IndyVdrRegisterCredentialDefinitionInternalOptions`, `IndyVdrRegisterCredentialDefinitionExternalCreateOptions`, `IndyVdrRegisterCredentialDefinitionExternalSubmitOptions`, `IndyVdrRegisterCredentialDefinitionReturnStateAction`, `IndyVdrRegisterCredentialDefinitionReturn`, and `IndyVdrRegisterCredentialDefinitionOptions` from `@credo-ts/indy-vdr/anoncreds` instead of `@credo-ts/indy-vdr`.
  - Import `IndyVdrRegisterRevocationRegistryDefinition`, `IndyVdrRegisterRevocationRegistryDefinitionInternalOptions`, `IndyVdrRegisterRevocationRegistryDefinitionExternalCreateOptions`, `IndyVdrRegisterRevocationRegistryDefinitionExternalSubmitOptions`, `IndyVdrRegisterRevocationRegistryDefinitionReturnStateAction`, `IndyVdrRegisterRevocationRegistryDefinitionReturn`, and `IndyVdrRegisterRevocationRegistryDefinitionOptions` from `@credo-ts/indy-vdr/anoncreds` instead of `@credo-ts/indy-vdr`.
  - Import `IndyVdrRegisterRevocationStatusList`, `IndyVdrRegisterRevocationStatusListInternalOptions`, `IndyVdrRegisterRevocationStatusListExternalCreateOptions`, `IndyVdrRegisterRevocationStatusListExternalSubmitOptions`, `IndyVdrRegisterRevocationStatusListReturnStateAction`, `IndyVdrRegisterRevocationStatusListReturn`, and `IndyVdrRegisterRevocationStatusListOptions` from `@credo-ts/indy-vdr/anoncreds` instead of `@credo-ts/indy-vdr`.
  - Import `didIndyRegex`, `parseIndyDid`, `isIndyDid`, and `getIndyNamespaceFromIndyDid` from `@credo-ts/indy-vdr` instead of `@credo-ts/anoncreds`.
  - `getIndyNamespaceFromIndyDid` now accepts only bare did:indy DIDs and throws for AnonCreds object IDs or other DID URLs. For AnonCreds object IDs, use the corresponding `parseIndySchemaId`, `parseIndyCredentialDefinitionId`, or `parseIndyRevocationRegistryId` from `@credo-ts/indy-vdr/anoncreds` and read its `namespace` property.
  - Import `didIndySchemaIdRegex`, `didIndyCredentialDefinitionIdRegex`, `didIndyRevocationRegistryIdRegex`, `isDidIndySchemaId`, `isDidIndyCredentialDefinitionId`, `isDidIndyRevocationRegistryId`, `parseIndySchemaId`, `parseIndyCredentialDefinitionId`, `parseIndyRevocationRegistryId`, and the `ParsedIndySchemaId`, `ParsedIndyCredentialDefinitionId`, and `ParsedIndyRevocationRegistryId` types from `@credo-ts/indy-vdr/anoncreds` instead of `@credo-ts/anoncreds`.
  - `@credo-ts/indy-vdr` no longer requires `@credo-ts/anoncreds` unless its `./anoncreds` subpath is used.
- 144ca38: Fix issuance of revocable AnonCreds credentials with Indy VDR, including registries created before this fix, and report causes when revocation status list resolution fails.
- 3678fb3: Remove support for unqualified (legacy) AnonCreds identifiers. All AnonCreds identifiers must be fully qualified. Use `did:indy` identifiers for objects on an indy ledger.
  
  `@credo-ts/anoncreds`:
  
  - The `LegacyIndyDidCommCredentialFormatService` and `LegacyIndyDidCommProofFormatService` classes are removed, together with the `LegacyIndyCredentialFormat` and `LegacyIndyDidCommProofFormat` types. The `hlindy/*` DIDComm formats only work with unqualified identifiers. Use the `AnonCredsDidCommCredentialFormatService` and `AnonCredsDidCommProofFormatService` classes instead.
  - The `useLegacyProverDid` option of `createCredentialRequest` is removed from the holder service. A credential request always contains an `entropy` value.
  - The `useUnqualifiedIdentifiers` option of `createProof` and the `useUnqualifiedIdentifiersIfPresent` option of `getCredential` are removed from the holder service.
  - The unqualified identifier helpers are removed: `unqualifiedSchemaIdRegex`, `unqualifiedSchemaVersionRegex`, `unqualifiedIndyDidRegex`, `unqualifiedCredentialDefinitionIdRegex`, `unqualifiedRevocationRegistryIdRegex`, `getUnqualifiedSchemaId`, `getUnqualifiedCredentialDefinitionId`, `getUnqualifiedRevocationRegistryDefinitionId`, `isUnqualifiedIndyDid`, `isUnqualifiedSchemaId`, `isUnqualifiedCredentialDefinitionId`, `isUnqualifiedRevocationRegistryId`, `getQualifiedDidIndyDid`, `getUnQualifiedDidIndyDid`, the `(get|is)(Qualified|Unqualified)DidIndy(Schema|CredentialDefinition|RevocationRegistryDefinition)` helpers and `generateLegacyProverDidLikeString`.
  - The `parseIndySchemaId`, `parseIndyCredentialDefinitionId` and `parseIndyRevocationRegistryId` functions only accept `did:indy` identifiers. The `namespace` property of the parsed result is always present.
  - The `AnonCredsSchemaRecord` and `AnonCredsCredentialDefinitionRecord` classes do not have the `unqualifiedSchemaId` and `unqualifiedCredentialDefinitionId` tags anymore. The repositories only query by the qualified identifier.
  - The W3C credential records of AnonCreds credentials do not get the `anonCredsUnqualifiedIssuerId`, `anonCredsUnqualifiedSchemaId`, `anonCredsUnqualifiedSchemaIssuerId`, `anonCredsUnqualifiedCredentialDefinitionId` and `anonCredsUnqualifiedRevocationRegistryId` tags anymore. Proof request restrictions only match the qualified identifiers.
  - The storage migration from version 0.4 to 0.5 still migrates credentials that use unqualified identifiers. When the indy namespace of the issuer is not in the cache, the migration resolves the `did:sov` DID of the issuer to find the namespace. This requires the `IndyVdrSovDidResolver` and an `IndyVdrModule` that is configured with the ledger of the issuer.
  
  `@credo-ts/indy-vdr`:
  
  - The `IndyVdrAnonCredsRegistry` only resolves `did:indy` schema, credential definition and revocation registry identifiers. Unqualified identifiers are not supported anymore.
  
  `@credo-ts/didcomm`:
  
  - The revocation notification service only finds credential exchange records by the qualified revocation registry id. A revocation notification that contains an unqualified revocation registry id does not match a record anymore.
  
  `@credo-ts/drizzle-storage`:
  
  - The `unqualified_schema_id` column of the `AnonCredsSchema` table and the `unqualified_credential_definition_id` column of the `AnonCredsCredentialDefinition` table are removed. Run the database migrations to apply this change.

### Patch Changes

- d490104: Fixed native memory leaks in the AnonCreds module. Creating a schema now frees the schema object. Issuing a revocable credential frees the revocation registry definition, its private part and the status list it loads. Creating a proof frees the revocation status list. Converting, processing and storing W3C credentials, and creating and verifying W3C presentations, now free the native credentials, proof details and revocation objects they create, also when a step fails. Verifying a W3C presentation no longer creates a revocation state for each credential, which it didn't use.
- 61d7d0f: The `anoncreds` option of the `AnonCredsModule` now also accepts the `NativeAnoncreds` class exported by `@hyperledger/anoncreds-shared` (and the platform packages) in addition to an `Anoncreds` instance. When `NativeAnoncreds` is passed the registered native binding is resolved on each access, so it no longer matters whether the platform package (`anoncreds-nodejs` / `anoncreds-react-native`) was imported before Credo. The `AnonCredsRsHolderService` also no longer uses the deprecated global `anoncreds` export, and uses the instance configured on the module instead.
  
  Passing the (deprecated) `anoncreds` export keeps working.
  
  ```ts
  import { NativeAnoncreds } from '@hyperledger/anoncreds-nodejs'
  
  new AnonCredsModule({
    anoncreds: NativeAnoncreds,
    registries: [/* ... */],
  })
  ```
- 0d82593: Added support for `@hyperledger/anoncreds-shared` 0.6. Older versions stay supported.
- da782ba: Added support for `@openwallet-foundation/askar-shared` 0.7 and `@hyperledger/anoncreds-shared` 0.5. Older versions stay supported. The new versions are ESM only, and their Node.js packages require Node.js 22.12 or newer.
- 626b919: Holders of a revocable data integrity credential with an AnonCreds link secret now store the revocation ids as tags on the credential exchange record, so revocation notifications for the credential are found.
- 49d40bc: AnonCreds registries can return every form of an id with the new optional `getIdentifierVariants` method, such as did:indy ids with and without percent-encoding. Credo treats these forms as the same id everywhere it looks up or compares ids: records, credential queries, proof request restrictions, proof verification and auto accept.
- 77fe670: The drizzle record adapters now map records to columns using the record's `encodingSchema`, instead of a hand-written mapping per record. A column with the name of a record property stores the encoded property, other columns store the tag with that name, and the remaining tags are stored in `customTags`. `getValues` and `toRecord` are no longer abstract in `BaseDrizzleRecordAdapter`, so custom adapters that implement them keep working. Records without an `encodingSchema` still need to implement them. Adapters that use the default mapping are validated when the `DrizzleStorageModule` is created: the record must define an `encodingSchema`, every record property must have a column, and the sqlite and postgres tables must have the same columns. Adapters that implement `getValues` and `toRecord` themselves are not validated. See the README for how to write adapters.
  
  This fixes several issues with records stored using drizzle:
  
  - OpenID4VC issuance sessions with holder binding keys in `transactions` could not be loaded, as the keys were not stored as JWKs. Sessions that were stored this way can be loaded again.
  - The `openId4VciVersion` of issuance sessions and the `openId4VpVersion` of verification sessions were not stored. The new `0009_add_openid4vc_versions` migration of the `openid4vc` bundle adds the columns, and restores the `openId4VpVersion` of existing verification sessions from their tags. Run the migrations after upgrading. Issuance sessions without a version now return a batch credential response in the format of the credential request: the v1 format for a request with `credential_configuration_id`, the draft 11-14 format otherwise.
  - AnonCreds credential definition private, key correctness proof and revocation registry definition records lost their `credentialDefinitionId` when loaded.
  - Custom tags of SD-JWT VC records were not restored when loaded.
  - Clearing an optional property (for example `errorMessage`) was not persisted on update.
  
  `AnonCredsLinkSecretRecord` and `AnonCredsRevocationRegistryDefinitionPrivateRecord` now set `createdAt` when they are created.
  
  `getRecordPropertyNames` is added to `@credo-ts/core`, to get the property names of a record that defines its `encodingSchema` with `createRecordEncodingSchema`. It also works for schemas from a different zod instance.
- 82a6efd: Update the TypeScript development dependency to TypeScript 7 (`typescript@^7.0.2`, installed as `@typescript/native`) for type checking. The `typescript` package is now an alias of `@typescript/typescript6@^6.0.2`, so tools that use the TypeScript compiler API, such as `tsdown` when generating declaration files, keep working.
  
  This has no effect on runtime behaviour. `getPublicJwkFromDid` in `@credo-ts/openid4vc` now declares its `Promise<PublicJwk>` return type, which is the type it already returned.
- 526a989: feat: support node 26
- 3d4b386: fix: store the proposal and offer messages in the Issue Credential V1 protocol before emitting the state changed event, so event handlers can find them.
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
- b75467c: Move the W3C Data Integrity credential attachment format (Aries RFC 0809) out of `@credo-ts/anoncreds` and into `@credo-ts/didcomm`, where the rest of the format already lived. The format is not anoncreds specific: binding a credential to an anoncreds link secret is one of its binding methods, next to the didcomm signed attachment method and to not binding the credential at all. Issuing a plain W3C credential over this format no longer requires depending on `@credo-ts/anoncreds`.
  
  - Added `DidCommDataIntegrityCredentialFormatService` to `@credo-ts/didcomm`. `DataIntegrityDidCommCredentialFormatService` in `@credo-ts/anoncreds` is now a deprecated alias for it and will be removed in the next major version.
  - Added the `DidCommDataIntegrityLinkSecretBindingProvider` interface and its injection token, implementing the `anoncreds_link_secret` binding method. `@credo-ts/anoncreds` provides `AnonCredsLinkSecretBindingProvider` and the `AnonCredsModule` registers it, so agents using anoncreds keep the binding method with no changes. Using the binding method without the `AnonCredsModule` registered now fails with an explanatory error rather than an unresolved dependency.
  - Fixed `deleteCredentialById` deleting every credential of this format through the anoncreds holder service. Credentials that were not bound to a link secret are now removed as the plain `W3cCredentialRecord` or `W3cV2CredentialRecord` they are stored as.
- fd5016d: feat: the `Cache` interface `get`, `set` and `remove` methods now accept a `CacheOptions` parameter with a `scope` that is either `'context'` (default) or `'global'`, allowing globally reusable data to be shared across agent contexts. The X.509 CRL summary cache, the Indy VDR pool lookup cache and the AnonCreds registry cache use the global scope, as they only hold publicly anchored data. The DID resolver caches documents of public did methods in the global scope, and documents of other did methods per agent context; the list of public did methods can be configured with the new `publicDidMethods` option of the dids module (default `['web', 'indy', 'sov', 'cheqd', 'hedera', 'webvh']`).
  
  Behavior changes to be aware of:
  
  - `InMemoryLruCache` now namespaces keys by `contextCorrelationId` by default. This fixes potential cross-context sharing of context-scoped entries (e.g. records cached by `CachedStorageService`) in multi-tenant setups. Single-context agents are not affected.
  - `RedisCache` stores global-scope entries under a `global:` key prefix. Existing context-scoped Redis entries for the caches that moved to the global scope become cache misses after upgrading and expire through their TTL, causing a one-time refetch.
- 907cc54: refactor(vc): rename anoncreds Data Integrity bridge APIs to W3C credential namespace. Replaces Data Integrity-specific symbols and types (`IAnonCredsDataIntegrityService`, `AnonCredsDataIntegrityServiceSymbol`, `ANONCREDS_DATA_INTEGRITY_CRYPTOSUITE`, `DataIntegrityProof`, `dataIntegrityCryptosuites`) with W3C credential equivalents. Generic JSON-LD verification now rejects anoncreds-2023 proofs and requires anoncreds W3C credential path. Introduces `shouldSignWithAnonCredsW3cService()` and `shouldVerifyWithAnonCredsW3cService()` to clarify service responsibilities.
- cfe86fa: X509 trusted certificates now can be provided in a new format. Previously it was a list of base64/pem/der encoded certificates, but now you can _also_ provide a list of objects in the format `[{issuance: string[], status? :string[]}]`. This is used for the new status indicator on mdoc. First, it looks for the used `issuance` trusted certificates and then validates the `status`, if available, with the `status` trusted certificates associated with the `issuance` property.
- b75467c: Support issuing Verifiable Credentials Data Model 2.0 credentials over the W3C Data Integrity credential attachment format (Aries RFC 0809). The format previously advertised `data_model_versions_supported: ['1.1']` and rejected a data model 2.0 credential, even though the agent was already able to secure one with a `DataIntegrityProof`.
  
  The data model version is negotiated on the wire as the RFC describes: the offer advertises the version of the credential it carries, and the holder echoes its choice as `data_model_version` on the request. Which cryptosuite secures the credential is not negotiated, as RFC 0809 leaves that choice to the issuer.
  
  - The base JSON-LD context of the offered credential now determines the advertised `data_model_versions_supported`, so offering a credential in the `https://www.w3.org/ns/credentials/v2` context works without further configuration. Offers for data model 1.1 credentials are unaffected.
  - Added the `cryptosuite` data integrity credential format option, naming the Data Integrity cryptosuite used to secure a data model 2.0 credential, for example `eddsa-jcs-2022`. When omitted, the first registered cryptosuite supporting the key type of the issuer verification method is used. It is ignored for data model 1.1, which is secured with a linked data signature suite instead. The `anoncreds-2023` cryptosuite is rejected, as it is only produced through the anoncreds link secret binding method.
  - `W3cDataIntegrityApi.getSupportedCryptosuites` accepts an optional public JWK type, returning only the cryptosuites that support that key type.
  - A received data model 2.0 credential is verified and stored as a `W3cV2CredentialRecord`. Deleting a credential of this format looks the record up in both the data model 1.1 and 2.0 stores, so the record type on the credential exchange record stays `'w3c'` for both versions.
  - The anoncreds link secret binding method is rejected for data model 2.0 credentials, both when creating an offer and when issuing, as that binding method is defined for data model 1.1 and the `anoncredsvc-2023` cryptosuite only.
  - Fixed the comparison of the offered and the received credential subject, which rejected any claim with a falsy value: a credential carrying a claim such as `0`, `false` or `''` was refused by the holder as not matching the offer. Claims are now compared by presence.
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

- e0c829e: feat(anoncreds): allow caller-supplied nonce in proof requests
- 1a652e3: Updated anoncreds to 0.4.0, which uses koffi instead of ffi-napi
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
- 297d209: - Rely on Uint8Array instead of Buffer for internal key bytes representation
  - Remove dependency on external Big Number libraries
  - Default to use of uncompressed keys for Secp256k1, Secp256r1, Secp384r1 and Secp521r1
- 2cace9c: refactor: remove support for DIDComm linked attachments. The functionality was not working correctly anymore, and only supported for the deprecated v1 issuance protocol
- b5fc7a6: - All `didcomm` package modules, APIs, models and services that are used for dependency injection now are prefixed with `DidComm` in its naming
  - DIDComm-related events have also changed their text string to make it possible to distinguish them from events triggered by other protocols
  - DIDComm credentials module API has been updated to use the term `credentialExchangeRecord` instead of `credentialRecord`, since it is usually confused with W3cCredentialRecords (and potentially other kind of credential records we might have). I took this opportunity to also update `declineOffer` options structure to match DIDComm proofs module API
  - DIDComm-related records were renamed, but their type is still the original one (e.g. `CredentialRecord`, `BasicMessageRecord`). Probably it's worth to take this major release to do the migration, but I'm afraid that it will be a bit risky, so I'm hesitating to do so or leaving it for some other major upgrade (if we think it's actually needed)
- e936068: when signing in Credo, it is now required to always reference a key id. For DIDs this is extracted from the DidRecord, and for JWKs (e.g. in holder binding) this is extracted form the `kid` of the JWK. For X509 certificates you need to make sure there is a key id attached to the certificate manually for now, since we don't have a X509 record like we have a DidRecord. For x509 certificates created before 0.6 you can use the legacy key id (`certificate.keyId = certificate.publicJwk.legacyKeyId`), for certificates created after 0.6 you need to manually store the key id and set it on the certificate after decoding.

  For this reason, we now require instances of X509 certificates where we used to require encoded certificates, to allow you to set the keyId on the certificate beforehand.

- 9f78a6e: upgrade anoncreds wrapper to 0.3
- 2cace9c: The following modules are marked as deprecated and will be removed in version 0.7 of Credo:
  - DIDComm Connection Protocol V1 - Update to the DID Exchange protocol instead.
  - DIDComm V1 Credential Protocol - Update to the DIDComm V2 Credential Protocol instead.
  - DIDComm Legacy Indy Credential Format - Update to the DIDComm AnonCreds Credential Format.
  - DIDComm V1 Proof Protocol - Update to the DIDComm V2 Proof Protocol instead.
  - DIDComm Legacy Indy Proof Format - Update to the DIDComm AnonCreds Proof Format.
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

- e936068: The wallet API has been completely rewritten to be more generic, support multiple backends at the same time, support generic encrypting and decryption, support symmetric keys, and enable backends that use key ids rather than the public key to identify a key. This has resulted in significant breaking changes, and all usages of the wallet api should be updated to use the new `agent.kms` APIs. In addition the wallet is not available anymore on the agentContext. If you used this, instead inject the KMS API using `agentContext.resolve(Kms.KeyManagementApi)`.
- 9df09fa: - messagehandler should return undefined if it doesn't want to response with a message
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

- 297d209: - Remove usage of Big Number libraries and rely on native implementations
  - By default rely on uncompressed keys instead of compressed (for P256, P384, P521 and K256)
  - Utilze Uint8Array more instead of Buffer (i.e. for internally representing a key)
- 13cd8cb: feat: support node 22
- 5ff7bba: feat(didcomm): allow sending revocation notifications without the need of keeping the related Credential Exchange record
- d06669c: feat: support DIDComm Out of Band proof proposals
- 9befbcb: chore: update anoncreds library to support 16KB page size on Android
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

- 1044c9d: make credential_preview optional on V2CredentialOfferMessage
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

### Bug Fixes

- **anoncreds:** migration script credential id ([#1849](https://github.com/openwallet-foundation/credo-ts/issues/1849)) ([e58ec5b](https://github.com/openwallet-foundation/credo-ts/commit/e58ec5bd97043d57fcc3c5a4aee926943e6c5326))

## [0.5.2](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.1...v0.5.2) (2024-04-26)

### Bug Fixes

- **anoncreds:** credential exchange record migration ([#1844](https://github.com/openwallet-foundation/credo-ts/issues/1844)) ([93b3986](https://github.com/openwallet-foundation/credo-ts/commit/93b3986348a86365c3a2faf8023a51390528df93))
- **anoncreds:** unqualified revocation registry processing ([#1833](https://github.com/openwallet-foundation/credo-ts/issues/1833)) ([edc5735](https://github.com/openwallet-foundation/credo-ts/commit/edc5735ccb663acabe8b8480f36cc3a72a1cf63d))
- node-ffi-napi compatibility ([#1821](https://github.com/openwallet-foundation/credo-ts/issues/1821)) ([81d351b](https://github.com/openwallet-foundation/credo-ts/commit/81d351bc9d4d508ebfac9e7f2b2f10276ab1404a))

### Features

- sort requested credentials ([#1839](https://github.com/openwallet-foundation/credo-ts/issues/1839)) ([b46c7fa](https://github.com/openwallet-foundation/credo-ts/commit/b46c7fa459d7e1a81744353bf595c754fad1b3a1))

## [0.5.1](https://github.com/openwallet-foundation/credo-ts/compare/v0.5.0...v0.5.1) (2024-03-28)

### Bug Fixes

- anoncreds w3c migration metadata ([#1803](https://github.com/openwallet-foundation/credo-ts/issues/1803)) ([069c9c4](https://github.com/openwallet-foundation/credo-ts/commit/069c9c4fe362ee6c8af233df154d2d9b2c0f2d44))

### Features

- **anoncreds:** expose methods and metadata ([#1797](https://github.com/openwallet-foundation/credo-ts/issues/1797)) ([5992c57](https://github.com/openwallet-foundation/credo-ts/commit/5992c57a34d3b48dfa86cb659c77af498b6e8708))

# [0.5.0](https://github.com/openwallet-foundation/credo-ts/compare/v0.4.2...v0.5.0) (2024-03-13)

### Bug Fixes

- abandon proof protocol if presentation fails ([#1610](https://github.com/openwallet-foundation/credo-ts/issues/1610)) ([b2ba7c7](https://github.com/openwallet-foundation/credo-ts/commit/b2ba7c7197139e780cbb95eed77dc0a2ad3b3210))
- **anoncreds:** allow for zero idx to be used for revocation ([#1742](https://github.com/openwallet-foundation/credo-ts/issues/1742)) ([a1b9901](https://github.com/openwallet-foundation/credo-ts/commit/a1b9901b8bb232560118c902d86464e28d8a73fa))
- **anoncreds:** only store the revocation registry definition when the state is finished ([#1735](https://github.com/openwallet-foundation/credo-ts/issues/1735)) ([f7785c5](https://github.com/openwallet-foundation/credo-ts/commit/f7785c52b814dfa01c6d16dbecfcc937d533b710))
- **anoncreds:** pass along options for registry and status list ([#1734](https://github.com/openwallet-foundation/credo-ts/issues/1734)) ([e4b99a8](https://github.com/openwallet-foundation/credo-ts/commit/e4b99a86c76a1a4a41aebb94da0b57f774dd6aaf))
- **core:** query credential and proof records by correct DIDComm role ([#1780](https://github.com/openwallet-foundation/credo-ts/issues/1780)) ([add7e09](https://github.com/openwallet-foundation/credo-ts/commit/add7e091e845fdaddaf604335f19557f47a31079))
- presentation submission format ([#1792](https://github.com/openwallet-foundation/credo-ts/issues/1792)) ([1a46e9f](https://github.com/openwallet-foundation/credo-ts/commit/1a46e9f02599ed8b2bf36f5b9d3951d143852f03))
- query the record by credential and proof role ([#1784](https://github.com/openwallet-foundation/credo-ts/issues/1784)) ([d2b5cd9](https://github.com/openwallet-foundation/credo-ts/commit/d2b5cd9cbbfa95cbdcde9a4fed3305bab6161faf))
- save AnonCredsCredentialRecord createdAt ([#1603](https://github.com/openwallet-foundation/credo-ts/issues/1603)) ([a1942f8](https://github.com/openwallet-foundation/credo-ts/commit/a1942f8a8dffb11558dcbb900cbeb052e7d0227e))
- w3c anoncreds ([#1791](https://github.com/openwallet-foundation/credo-ts/issues/1791)) ([913596c](https://github.com/openwallet-foundation/credo-ts/commit/913596c4e843855f77a490428c55daac220bc8c6))

### Features

- anoncreds w3c migration ([#1744](https://github.com/openwallet-foundation/credo-ts/issues/1744)) ([d7c2bbb](https://github.com/openwallet-foundation/credo-ts/commit/d7c2bbb4fde57cdacbbf1ed40c6bd1423f7ab015))
- **anoncreds:** issue revocable credentials ([#1427](https://github.com/openwallet-foundation/credo-ts/issues/1427)) ([c59ad59](https://github.com/openwallet-foundation/credo-ts/commit/c59ad59fbe63b6d3760d19030e0f95fb2ea8488a))
- **indy-vdr:** register revocation registry definitions and status list ([#1693](https://github.com/openwallet-foundation/credo-ts/issues/1693)) ([ee34fe7](https://github.com/openwallet-foundation/credo-ts/commit/ee34fe71780a0787db96e28575eeedce3b4704bd))
- **openid4vc:** persistance and events ([#1793](https://github.com/openwallet-foundation/credo-ts/issues/1793)) ([f4c386a](https://github.com/openwallet-foundation/credo-ts/commit/f4c386a6ccf8adb829cad30b81d524e6ffddb029))
- optional backup on storage migration ([#1745](https://github.com/openwallet-foundation/credo-ts/issues/1745)) ([81ff63c](https://github.com/openwallet-foundation/credo-ts/commit/81ff63ccf7c71eccf342899d298a780d66045534))
- sped up lookup for revocation registries ([#1605](https://github.com/openwallet-foundation/credo-ts/issues/1605)) ([32ef8c5](https://github.com/openwallet-foundation/credo-ts/commit/32ef8c5a002c2cfe209c72e01f95b43337922fc6))

## [0.4.2](https://github.com/hyperledger/aries-framework-javascript/compare/v0.4.1...v0.4.2) (2023-10-05)

### Bug Fixes

- **oob:** support oob with connection and messages ([#1558](https://github.com/hyperledger/aries-framework-javascript/issues/1558)) ([9732ce4](https://github.com/hyperledger/aries-framework-javascript/commit/9732ce436a0ddee8760b02ac5182e216a75176c2))

## [0.4.1](https://github.com/hyperledger/aries-framework-javascript/compare/v0.4.0...v0.4.1) (2023-08-28)

### Bug Fixes

- **anoncreds:** wrong key name for predicates in proof object ([#1517](https://github.com/hyperledger/aries-framework-javascript/issues/1517)) ([d895c78](https://github.com/hyperledger/aries-framework-javascript/commit/d895c78e0e02954a95ad1fd7e2251ee9a02445dc))

### Features

- **anoncreds:** auto create link secret ([#1521](https://github.com/hyperledger/aries-framework-javascript/issues/1521)) ([c6f03e4](https://github.com/hyperledger/aries-framework-javascript/commit/c6f03e49d79a33b1c4b459cef11add93dee051d0))
- oob without handhsake improvements and routing ([#1511](https://github.com/hyperledger/aries-framework-javascript/issues/1511)) ([9e69cf4](https://github.com/hyperledger/aries-framework-javascript/commit/9e69cf441a75bf7a3c5556cf59e730ee3fce8c28))

# [0.4.0](https://github.com/hyperledger/aries-framework-javascript/compare/v0.3.3...v0.4.0) (2023-06-03)

### Bug Fixes

- add reflect-metadata ([#1409](https://github.com/hyperledger/aries-framework-javascript/issues/1409)) ([692defa](https://github.com/hyperledger/aries-framework-javascript/commit/692defa45ffcb4f36b0fa36970c4dc27aa75317c))
- **anoncreds:** Buffer not imported from core ([#1367](https://github.com/hyperledger/aries-framework-javascript/issues/1367)) ([c133538](https://github.com/hyperledger/aries-framework-javascript/commit/c133538356471a6a0887322a3f6245aa5193e7e4))
- **anoncreds:** include prover_did for legacy indy ([#1342](https://github.com/hyperledger/aries-framework-javascript/issues/1342)) ([d38ecb1](https://github.com/hyperledger/aries-framework-javascript/commit/d38ecb14cb58f1eb78e01c91699bb990d805dc08))
- **anoncreds:** make revocation status list inline with the spec ([#1421](https://github.com/hyperledger/aries-framework-javascript/issues/1421)) ([644e860](https://github.com/hyperledger/aries-framework-javascript/commit/644e860a05f40166e26c497a2e8619c9a38df11d))
- **askar:** anoncrypt messages unpacking ([#1332](https://github.com/hyperledger/aries-framework-javascript/issues/1332)) ([1c6aeae](https://github.com/hyperledger/aries-framework-javascript/commit/1c6aeae31ac57e83f4059f3dba35ccb1ca36926e))
- incorrect type for anoncreds registration ([#1396](https://github.com/hyperledger/aries-framework-javascript/issues/1396)) ([9f0f8f2](https://github.com/hyperledger/aries-framework-javascript/commit/9f0f8f21e7436c0a422d8c3a42a4cb601bcf7c77))
- issuance with unqualified identifiers ([#1431](https://github.com/hyperledger/aries-framework-javascript/issues/1431)) ([de90caf](https://github.com/hyperledger/aries-framework-javascript/commit/de90cafb8d12b7a940f881184cd745c4b5043cbc))
- migration of link secret ([#1444](https://github.com/hyperledger/aries-framework-javascript/issues/1444)) ([9a43afe](https://github.com/hyperledger/aries-framework-javascript/commit/9a43afec7ea72a6fa8c6133f0fad05d8a3d2a595))
- various anoncreds revocation fixes ([#1416](https://github.com/hyperledger/aries-framework-javascript/issues/1416)) ([d9cfc7d](https://github.com/hyperledger/aries-framework-javascript/commit/d9cfc7df6679d2008d66070a6c8a818440d066ab))

- feat!: add data, cache and temp dirs to FileSystem (#1306) ([ff5596d](https://github.com/hyperledger/aries-framework-javascript/commit/ff5596d0631e93746494c017797d0191b6bdb0b1)), closes [#1306](https://github.com/hyperledger/aries-framework-javascript/issues/1306)

### Features

- 0.4.0 migration script ([#1392](https://github.com/hyperledger/aries-framework-javascript/issues/1392)) ([bc5455f](https://github.com/hyperledger/aries-framework-javascript/commit/bc5455f7b42612a2b85e504bc6ddd36283a42bfa))
- add anoncreds-rs package ([#1275](https://github.com/hyperledger/aries-framework-javascript/issues/1275)) ([efe0271](https://github.com/hyperledger/aries-framework-javascript/commit/efe0271198f21f1307df0f934c380f7a5c720b06))
- **anoncreds:** add anoncreds API ([#1232](https://github.com/hyperledger/aries-framework-javascript/issues/1232)) ([3a4c5ec](https://github.com/hyperledger/aries-framework-javascript/commit/3a4c5ecd940e49d4d192eef1d41f2aaedb34d85a))
- **anoncreds:** add AnonCreds format services ([#1385](https://github.com/hyperledger/aries-framework-javascript/issues/1385)) ([5f71dc2](https://github.com/hyperledger/aries-framework-javascript/commit/5f71dc2b403f6cb0fc9bb13f35051d377c2d1250))
- **anoncreds:** add getCredential(s) methods ([#1386](https://github.com/hyperledger/aries-framework-javascript/issues/1386)) ([2efc009](https://github.com/hyperledger/aries-framework-javascript/commit/2efc0097138585391940fbb2eb504e50df57ec87))
- **anoncreds:** add legacy indy credential format ([#1220](https://github.com/hyperledger/aries-framework-javascript/issues/1220)) ([13f3740](https://github.com/hyperledger/aries-framework-javascript/commit/13f374079262168f90ec7de7c3393beb9651295c))
- **anoncreds:** legacy indy proof format service ([#1283](https://github.com/hyperledger/aries-framework-javascript/issues/1283)) ([c72fd74](https://github.com/hyperledger/aries-framework-javascript/commit/c72fd7416f2c1bc0497a84036e16adfa80585e49))
- **anoncreds:** store method name in records ([#1387](https://github.com/hyperledger/aries-framework-javascript/issues/1387)) ([47636b4](https://github.com/hyperledger/aries-framework-javascript/commit/47636b4a08ffbfa9a3f2a5a3c5aebda44f7d16c8))
- **anoncreds:** support credential attribute value and marker ([#1369](https://github.com/hyperledger/aries-framework-javascript/issues/1369)) ([5559996](https://github.com/hyperledger/aries-framework-javascript/commit/555999686a831e6988564fd5c9c937fc1023f567))
- **anoncreds:** use legacy prover did ([#1374](https://github.com/hyperledger/aries-framework-javascript/issues/1374)) ([c17013c](https://github.com/hyperledger/aries-framework-javascript/commit/c17013c808a278d624210ce9e4333860cd78fc19))
- default return route ([#1327](https://github.com/hyperledger/aries-framework-javascript/issues/1327)) ([dbfebb4](https://github.com/hyperledger/aries-framework-javascript/commit/dbfebb4720da731dbe11efdccdd061d1da3d1323))
- **indy-vdr:** schema + credential definition endorsement ([#1451](https://github.com/hyperledger/aries-framework-javascript/issues/1451)) ([25b981b](https://github.com/hyperledger/aries-framework-javascript/commit/25b981b6e23d02409e90dabdccdccc8904d4e357))
- outbound message send via session ([#1335](https://github.com/hyperledger/aries-framework-javascript/issues/1335)) ([582c711](https://github.com/hyperledger/aries-framework-javascript/commit/582c711728db12b7d38a0be2e9fa78dbf31b34c6))

### BREAKING CHANGES

- Agent-produced files will now be divided in different system paths depending on their nature: data, temp and cache. Previously, they were located at a single location, defaulting to a temporary directory.

If you specified a custom path in `FileSystem` object constructor, you now must provide an object containing `baseDataPath`, `baseTempPath` and `baseCachePath`. They can point to the same path, although it's recommended to specify different path to avoid future file clashes.
