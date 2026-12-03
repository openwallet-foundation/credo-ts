# @credo-ts/drizzle-storage

## 0.8.0

### Minor Changes

- 8db1587: `@credo-ts/anoncreds`, `@credo-ts/didcomm`, `@credo-ts/openid4vc` and `@credo-ts/tenants` are now optional peer dependencies instead of dependencies, so installing `@credo-ts/drizzle-storage` no longer installs all of them. Install the module package for every bundle you register in the `DrizzleStorageModule` or pass to the `drizzle-storage` CLI with `--bundle`. For example, `--bundle anoncreds` fails with `Unable to resolve bundle anoncreds` until `@credo-ts/anoncreds` is installed next to `@credo-ts/drizzle-storage`. The bundles now use the module packages installed by your app, instead of a separate copy under `@credo-ts/drizzle-storage`.
- 526a989: Drop support for Node.js 20, which reached end-of-life. The minimum supported Node.js version is now 22.
- 6d68bfa: Remove the `action-menu`, `drpc`, and `question-answer` drizzle record bundles. The Action Menu, DRPC, and Question Answer modules moved to the [Credo DIDComm extensions repository](https://github.com/openwallet-foundation/credo-ts-didcomm-ext) as `@credo-ts/didcomm-action-menu`, `@credo-ts/didcomm-drpc`, and `@credo-ts/didcomm-question-answer`. Each package provides its bundle under the `/drizzle` subpath, for example `didcommActionMenuBundle` from `@credo-ts/didcomm-action-menu/drizzle`. The bundle names, the table names, and the migrations did not change, so existing databases keep working. Pass the subpath to the CLI, for example `--bundle @credo-ts/didcomm-action-menu/drizzle` instead of `--bundle action-menu`.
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

- 3985e5b: Add the columns for DIDComm v2 support: `didcomm_version` on the `DidcommConnection` table (with the handshake protocol value `None`), `routing_did`, `recipient_dids` and `protocol_version` on the `DidcommMediation` table (with the pickup strategies `PickUpV4` and `PickUpV4LiveMode`), and `protocol_version` on the `DidcommBasicMessage` table. Make sure to run the migrations for the `didcomm` bundle. All columns are nullable and existing rows read as v1.
- 357a5da: The `batchCredentialIssuance` of an OpenID4VC issuer is now stored as JSON. Saving an issuer with `batchCredentialIssuance` failed on SQLite, and on PostgreSQL it was loaded as a string. The new `0010_batch_credential_issuance_json` migration of the `openid4vc` bundle converts the PostgreSQL column to `jsonb`. Run the migrations after upgrading.
- b4143b7: Add a `credential_request_encryption` column to the `OpenId4VcIssuer` table for the issuer's `credentialRequestEncryption` configuration. Make sure to run the migrations for the `openid4vc` bundle.
- 77fe670: The drizzle record adapters now map records to columns using the record's `encodingSchema`, instead of a hand-written mapping per record. A column with the name of a record property stores the encoded property, other columns store the tag with that name, and the remaining tags are stored in `customTags`. `getValues` and `toRecord` are no longer abstract in `BaseDrizzleRecordAdapter`, so custom adapters that implement them keep working. Records without an `encodingSchema` still need to implement them. Adapters that use the default mapping are validated when the `DrizzleStorageModule` is created: the record must define an `encodingSchema`, every record property must have a column, and the sqlite and postgres tables must have the same columns. Adapters that implement `getValues` and `toRecord` themselves are not validated. See the README for how to write adapters.
  
  This fixes several issues with records stored using drizzle:
  
  - OpenID4VC issuance sessions with holder binding keys in `transactions` could not be loaded, as the keys were not stored as JWKs. Sessions that were stored this way can be loaded again.
  - The `openId4VciVersion` of issuance sessions and the `openId4VpVersion` of verification sessions were not stored. The new `0009_add_openid4vc_versions` migration of the `openid4vc` bundle adds the columns, and restores the `openId4VpVersion` of existing verification sessions from their tags. Run the migrations after upgrading. Issuance sessions without a version now return a batch credential response in the format of the credential request: the v1 format for a request with `credential_configuration_id`, the draft 11-14 format otherwise.
  - AnonCreds credential definition private, key correctness proof and revocation registry definition records lost their `credentialDefinitionId` when loaded.
  - Custom tags of SD-JWT VC records were not restored when loaded.
  - Clearing an optional property (for example `errorMessage`) was not persisted on update.
  
  `AnonCredsLinkSecretRecord` and `AnonCredsRevocationRegistryDefinitionPrivateRecord` now set `createdAt` when they are created.
  
  `getRecordPropertyNames` is added to `@credo-ts/core`, to get the property names of a record that defines its `encodingSchema` with `createRecordEncodingSchema`. It also works for schemas from a different zod instance.
- dd653b6: Add the `notifications` and `notification_ids` columns to the `OpenId4VcIssuanceSession` table, for the OpenID4VCI notification endpoint. Make sure to run the migrations for the `openid4vc` bundle.
- 4fc9f29: Adds the `session_key` column to `MdocVerificationSession`. The `session_key_id` column is no longer written and becomes nullable, and rows that only have it still load. Adds the `access_token_key` and `previous_access_token_keys` columns to `Openid4vcIssuer` and the `response_encryption_key` column to `OpenId4VcVerificationSession`.
- e336427: The storage logs an error when a database operation fails. A failed query error now has the database error as its `cause`.
- 8db34ec: Added indexes for the lookups that run for each received DIDComm message. Before, these lookups read all the rows of the tenant in the table, so their time increased with the number of connections and DIDs. The new migrations add these indexes:
  
  - `DidcommConnection`: `did` and `their_did`
  - `Did`: `did`, and `recipient_key_fingerprints` (PostgreSQL only)
  - `DidcommMediation`: `connection_id`, and `recipient_keys` and `recipient_dids` (PostgreSQL only)
  - `DidcommOutOfBand`: `recipient_routing_key_fingerprint`, and `recipient_key_fingerprints` (PostgreSQL only)
  
  The migrations create the indexes on the existing rows. During the creation, PostgreSQL blocks writes to the table. On large tables, run the migrations at a time with little traffic.
- 3979194: Custom tag names and array tag values in Postgres queries are now passed as query parameters. Tag values containing a single quote no longer cause a query error.
- 3979194: Postgres queries on custom tags now compare values with their type, like the SQLite backend already did. A query for the string `'true'` no longer matches a tag stored as the boolean `true`, and the other way around.
- d865973: Fixed storing DIDComm proof exchange records in Postgres. The `state` column of the `DidcommProofExchange` table used the role enum, so every insert was rejected. A new migration changes the column to the state enum, apply it with the drizzle storage migrations. SQLite was not affected.
- 4a8f28b: Added `sortAdaptersByForeignKeys`, which sorts record adapters so that an adapter comes after the adapters whose tables its table references. Added `getAdapterForeignKeys`, which returns the foreign keys of the table of an adapter, with the columns in the values of the adapter. The Askar to Drizzle migration uses them to insert parent records before child records, and to find child records whose parent record does not exist.
  
  `BaseDrizzleRecordAdapter.insert` accepts the values from `getValuesWithBase` as an optional third argument, so a caller that already has them does not encode the record again.
- 46700e9: Add a `status` column to the `Tenant` table for the new tenant status (active/inactive) feature. Make sure to run the migrations for the `tenants` bundle, existing tenants are set to active.
- 82a6efd: Update the TypeScript development dependency to TypeScript 7 (`typescript@^7.0.2`, installed as `@typescript/native`) for type checking. The `typescript` package is now an alias of `@typescript/typescript6@^6.0.2`, so tools that use the TypeScript compiler API, such as `tsdown` when generating declaration files, keep working.
  
  This has no effect on runtime behaviour. `getPublicJwkFromDid` in `@credo-ts/openid4vc` now declares its `Promise<PublicJwk>` return type, which is the type it already returned.
- f87b6bb: The issuer now supports credential response encryption (OID4VCI §8.3). When a wallet includes `credential_response_encryption` in its credential or deferred credential request, the issuer encrypts the response body as a compact JWE and returns it with `Content-Type: application/jwt`. Requests without encryption continue to work unchanged.
  
  The issuer metadata advertises `credential_response_encryption` when credential request encryption is configured (see `credentialRequestEncryption`), as OID4VCI §8.2 requires an encrypted credential request when response encryption is used. By default encryption is optional and all algorithms supported by Credo are listed (`alg_values_supported: ["ECDH-ES"]`, `enc_values_supported: ["A128GCM", "A256GCM", "A128CBC-HS256"]`). Use the new `credentialResponseEncryption` option when creating or updating an issuer to require encryption or restrict the supported `alg` and `enc` values. Requests that omit required encryption or use an unsupported `alg` or `enc` are rejected with `invalid_encryption_parameters`.
  
  The drizzle storage stores the issuer's `credentialResponseEncryption` configuration in a new `credential_response_encryption` column; run the drizzle migrations when upgrading.
- de1c035: Add `issuerInfo` to `createIssuer` and `updateIssuerMetadata`, published as `issuer_info` (ETSI TS 119 472-3) in the JSON and signed credential issuer metadata. The `Openid4vcIssuer` table gets an `issuer_info` column, so make sure to run the migrations for the `openid4vc` bundle.
- 526a989: feat: support node 26
- c705815: Implement `deleteByQuery` in the `DrizzleStorageService`, which deletes all records matching a query with a single `DELETE` statement.
- eaa2283: Add a `failed_tx_code_attempts` column to the `OpenId4VcIssuanceSession` table for the new `tx_code` attempt limit. Make sure to run the migrations for the `openid4vc` bundle.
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
- Updated dependencies [4fc9f29]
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
- Updated dependencies [1689ee4]
- Updated dependencies [81d1096]
- Updated dependencies [4281228]
- Updated dependencies [0a8066d]
- Updated dependencies [3f1151e]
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
- Updated dependencies [a362176]
- Updated dependencies [0a8066d]
- Updated dependencies [da2a293]
- Updated dependencies [a362176]
- Updated dependencies [46700e9]
- Updated dependencies [4500aca]
- Updated dependencies [8bd6914]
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
- Updated dependencies [4b55457]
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
- Updated dependencies [6eae20c]
- Updated dependencies [620afe7]
- Updated dependencies [b4143b7]
- Updated dependencies [f87b6bb]
- Updated dependencies [b473230]
- Updated dependencies [0906f8a]
- Updated dependencies [6127175]
- Updated dependencies [aadabc9]
- Updated dependencies [8abea64]
- Updated dependencies [7c4ed20]
- Updated dependencies [b4143b7]
- Updated dependencies [a6f9a5a]
- Updated dependencies [6127175]
- Updated dependencies [e930e66]
- Updated dependencies [28bc709]
- Updated dependencies [6b037bd]
- Updated dependencies [fb968ea]
- Updated dependencies [b4143b7]
- Updated dependencies [6eae20c]
- Updated dependencies [5c1a5b8]
- Updated dependencies [cdb0105]
- Updated dependencies [d80bc49]
- Updated dependencies [de1c035]
- Updated dependencies [42f56a2]
- Updated dependencies [42f56a2]
- Updated dependencies [6e3f28d]
- Updated dependencies [de1c035]
- Updated dependencies [dd653b6]
- Updated dependencies [42f56a2]
- Updated dependencies [42f56a2]
- Updated dependencies [42f56a2]
- Updated dependencies [42f56a2]
- Updated dependencies [52d3782]
- Updated dependencies [ae0fe8e]
- Updated dependencies [0bbfed8]
- Updated dependencies [52d3782]
- Updated dependencies [809e3a5]
- Updated dependencies [ee69f9d]
- Updated dependencies [ee69f9d]
- Updated dependencies [357a5da]
- Updated dependencies [0814729]
- Updated dependencies [705ddec]
- Updated dependencies [2e13dd1]
- Updated dependencies [fb99743]
- Updated dependencies [b9c051d]
- Updated dependencies [d93f2c5]
- Updated dependencies [526a989]
- Updated dependencies [25199e8]
- Updated dependencies [4fc9f29]
- Updated dependencies [7e4863f]
- Updated dependencies [1bdf6f1]
- Updated dependencies [ef2502c]
- Updated dependencies [144ca38]
- Updated dependencies [1689ee4]
- Updated dependencies [9bc0ebd]
- Updated dependencies [4c379c8]
- Updated dependencies [d086b7a]
- Updated dependencies [3678fb3]
- Updated dependencies [c705815]
- Updated dependencies [620afe7]
- Updated dependencies [28bc709]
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
- Updated dependencies [75fdfd0]
- Updated dependencies [c452dfc]
- Updated dependencies [8178149]
- Updated dependencies [b1090de]
- Updated dependencies [78d5cfb]
- Updated dependencies [7ba15bc]
- Updated dependencies [8da7870]
- Updated dependencies [0a8066d]
- Updated dependencies [eaa2283]
- Updated dependencies [194cf1e]
- Updated dependencies [ac3b95b]
- Updated dependencies [3d4b386]
- Updated dependencies [ae0fe8e]
- Updated dependencies [c1aec02]
- Updated dependencies [c1aec02]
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
  - @credo-ts/openid4vc@0.8.0
  - @credo-ts/anoncreds@0.8.0
  - @credo-ts/didcomm@0.8.0
  - @credo-ts/core@0.8.0
  - @credo-ts/tenants@0.8.0

## 0.7.1

### Patch Changes

- d86e941: Allow selecting and persisting the KMS backend used for OpenID4VC issuer access-token signing keys. Key rotation defaults to the issuer's current backend, supports moving to another backend, and deletes the previous key through its owning backend. Existing issuers continue to use the default KMS backend.
- bc4638e: Add support for the ISO/IEC TS 18013-7:2025 Annex C (`org-iso-mdoc`) Digital Credentials API.
  
  - KMS: HPKE (RFC 9180) key agreement algorithms `HPKE-0`, `HPKE-3` and `HPKE-7`, following the naming of draft-ietf-jose-hpke-encrypt. These are integrated-encryption algorithms, so `encryption`/`decryption` must be omitted and `encrypt` returns an `encapsulatedKey`. Implemented in the askar backend (the recipient private key stays inside askar; only the Diffie-Hellman output leaves it) and in the node backend.
  - Mdoc module: `createDcApiVerificationSession` / `verifyDcApiResponse` for verifiers and `resolveDcApiRequest` / `createDcApiResponse` for wallets, backed by a new `MdocVerificationSessionRecord`.
  - `verifyDcApiResponse` matches the response against the device request of the session and throws a `MdocDeviceRequestNotSatisfiedError` when a doc request is not satisfied. By default every requested element must be disclosed and issuer signed; in the `docRequests` passed to `createDcApiVerificationSession`, pass `{ intentToRetain, optional, source }` instead of the `intentToRetain` boolean to mark an element as optional or as device signed. The match is returned as `deviceRequestMatch`, with per doc request the valid and failed documents, and per document the result of the `docType` and `claims` checks.
  - `resolveDcApiRequest` matches the stored mdocs with the same rules and returns the same structure (through `Holder.matchDeviceRequest` of `@owf/mdoc`): per doc request the `validCredentials` and `failedCredentials`, each with its `record` and the `docType` and `claims` checks, so a wallet can show an mdoc of the requested doctype together with the requested claims it is missing. An `age_over_NN` request is answered with the age attestation the mdoc has (18013-5 7.2.5). A requested element that is not issuer signed, but that the device key is authorized for in the MSO, is matched as device signed when its value is passed in `deviceNameSpaces` to `resolveDcApiRequest`: pass the same value in the `deviceNameSpaces` of the credential to `createDcApiResponse`. A credential can also pass `elements` to disclose only some of the requested elements.
  - Reader authentication on an incoming request is resolved through the same trust layers as credential verification: the certificates passed to `resolveDcApiRequest`, then the global `getTrustedIssuersForVerification` callback (with the new `mdocReaderAuth` verification type, called per doc request), then the deprecated `getTrustedCertificatesForVerification` callback, then the statically configured trusted certificates. Resolving a reader authenticated request throws when none of these are configured. Return the leaf certificate from the callback to trust a reader on the certificate it presented itself.
- 60efbe0: feat(openid4vc): support the Client Attestation PoP challenge and DPoP-bound method (draft 09 of OAuth 2.0 Attestation-Based Client Authentication)
  
  - The issuer can require a fresh, server-issued client attestation PoP `challenge` (enabled through the new `clientAttestationPopChallengeRequired` issuer config option). When enabled it advertises a `challenge_endpoint` and, at the token endpoint, uses the reactive `use_attestation_challenge` flow (returning the challenge in the `OAuth-Client-Attestation-Challenge` header) so clients retry automatically. The holder additionally fetches a challenge proactively from the `challenge_endpoint` for the pushed authorization request and authorization challenge endpoints.
  - Support for the DPoP-bound client attestation method (`attest_jwt_client_auth_dpop`), where a single DPoP proof signed with the client instance key serves as both the DPoP proof and the client attestation PoP. Used automatically when the authorization server advertises it, in both the pre-authorized code flow and the authorization code flow. For the authorization code flow the whole interaction is bound to the client instance key: the authorization request commits the instance key as the DPoP key (`dpop_jkt`, with the issuer enforcing that the client attestation confirmation key matches the DPoP key), and the token endpoint uses the combined DPoP proof with that same key.
  - The issuer now advertises the new `client_attestation_signing_alg_values_supported` / `client_attestation_pop_signing_alg_values_supported` metadata (configurable per issuer, stored as two nullable columns on the issuer record). Client attestation client authentication is advertised in `token_endpoint_auth_methods_supported` based on those signing algorithms being configured (matching how DPoP support is enabled via `dpop_signing_alg_values_supported`): `attest_jwt_client_auth` when the client attestation and pop signing algs are set, and the DPoP-bound `attest_jwt_client_auth_dpop` when the client attestation and DPoP signing algs are set.
- cfe86fa: X509 trusted certificates now can be provided in a new format. Previously it was a list of base64/pem/der encoded certificates, but now you can _also_ provide a list of objects in the format `[{issuance: string[], status? :string[]}]`. This is used for the new status indicator on mdoc. First, it looks for the used `issuance` trusted certificates and then validates the `status`, if available, with the `status` trusted certificates associated with the `issuance` property.
- 121dd14: feat(vc2): implement W3C Verifiable Credentials 2.0 support including JWT, SD-JWT, and Data Integrity proof formats
- cfe86fa: TokenStatusList is a new standard module on the agent. It allows you to create/update/fetch token status lists. It is up to the user to host this, this can be easily done with the `statusList` you receive from the `agent.tokenStatusList.createTokenStatusList(...)` function. Updating the statuslist allows you to change the status list credential state from valid to invalid, but also update the expiry time, rotate certificates, change signing algorithm, etc. Signatures are the default and mac should only be used if the user is aware of the security implications and has good reason to do so.
- Updated dependencies [d86e941]
- Updated dependencies [9f4278b]
- Updated dependencies [bd17194]
- Updated dependencies [2fa6955]
- Updated dependencies [f127ff5]
- Updated dependencies [5cfcadb]
- Updated dependencies [84dfcf4]
- Updated dependencies [b75467c]
- Updated dependencies [e80900a]
- Updated dependencies [5f1c572]
- Updated dependencies [8ded8d2]
- Updated dependencies [fd5016d]
- Updated dependencies [1d0c05d]
- Updated dependencies [1a6562c]
- Updated dependencies [117931c]
- Updated dependencies [a5719ae]
- Updated dependencies [e18d2cf]
- Updated dependencies [d45aec0]
- Updated dependencies [3f2bef1]
- Updated dependencies [5cfcadb]
- Updated dependencies [097c831]
- Updated dependencies [20d6ab1]
- Updated dependencies [ab90ba7]
- Updated dependencies [bc4638e]
- Updated dependencies [bc4638e]
- Updated dependencies [bc4638e]
- Updated dependencies [907f12f]
- Updated dependencies [bc4638e]
- Updated dependencies [96dc69b]
- Updated dependencies [7dfafeb]
- Updated dependencies [0c8138e]
- Updated dependencies [60efbe0]
- Updated dependencies [4f8bc6f]
- Updated dependencies [bc4638e]
- Updated dependencies [3a3eb03]
- Updated dependencies [23c354e]
- Updated dependencies [907cc54]
- Updated dependencies [339f4cc]
- Updated dependencies [9b64ef6]
- Updated dependencies [bc4638e]
- Updated dependencies [5cfcadb]
- Updated dependencies [f127ff5]
- Updated dependencies [cfe86fa]
- Updated dependencies [e1ddb2e]
- Updated dependencies [e97c18b]
- Updated dependencies [9b64ef6]
- Updated dependencies [121dd14]
- Updated dependencies [b75467c]
- Updated dependencies [e2871bb]
- Updated dependencies [cfe86fa]
- Updated dependencies [0a58888]
- Updated dependencies [1e2088f]
  - @credo-ts/openid4vc@0.7.1
  - @credo-ts/core@0.7.1
  - @credo-ts/anoncreds@0.7.1
  - @credo-ts/didcomm@0.7.1
  - @credo-ts/question-answer@0.7.1
  - @credo-ts/action-menu@0.7.1
  - @credo-ts/drpc@0.7.1
  - @credo-ts/tenants@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [5056b97]
- Updated dependencies [b75f0bf]
- Updated dependencies [e0c829e]
- Updated dependencies [120cee8]
- Updated dependencies [a5d1dae]
- Updated dependencies [944358e]
- Updated dependencies [c1ab9be]
- Updated dependencies [10a3ce5]
- Updated dependencies [10a3ce5]
- Updated dependencies [0bd4bd0]
- Updated dependencies [cc65c27]
- Updated dependencies [1a652e3]
- Updated dependencies [b7aec4e]
- Updated dependencies [366e9b7]
  - @credo-ts/core@0.7.0
  - @credo-ts/anoncreds@0.7.0
  - @credo-ts/action-menu@0.7.0
  - @credo-ts/openid4vc@0.7.0
  - @credo-ts/didcomm@0.7.0
  - @credo-ts/tenants@0.7.0
  - @credo-ts/drpc@0.7.0
  - @credo-ts/question-answer@0.7.0

## 0.6.3

### Patch Changes

- 73d2d59: Introduced cursor-based pagination for Drizzle-backed storage with support for before and after cursors. This ensures stable ordering using (createdAt, id) and enables efficient bidirectional pagination for large number of records.
- Updated dependencies [d7c08a1]
- Updated dependencies [8f1b343]
- Updated dependencies [e2cbb15]
- Updated dependencies [73d2d59]
- Updated dependencies [7a79b99]
- Updated dependencies [55389c4]
- Updated dependencies [7f24d03]
- Updated dependencies [5358453]
- Updated dependencies [020c864]
  - @credo-ts/openid4vc@0.6.3
  - @credo-ts/core@0.6.3
  - @credo-ts/action-menu@0.6.3
  - @credo-ts/anoncreds@0.6.3
  - @credo-ts/didcomm@0.6.3
  - @credo-ts/drpc@0.6.3
  - @credo-ts/question-answer@0.6.3
  - @credo-ts/tenants@0.6.3

## 0.6.2

### Patch Changes

- 620bb38: feat: resolve, merge and store type metadata chain for SD-JWT VC
- Updated dependencies [df82d40]
- Updated dependencies [b9bd214]
- Updated dependencies [69acbc3]
- Updated dependencies [4a4473c]
- Updated dependencies [2c15356]
- Updated dependencies [4989dd9]
- Updated dependencies [0f7171a]
- Updated dependencies [e441cc1]
- Updated dependencies [657ec73]
- Updated dependencies [8f63ac3]
- Updated dependencies [1969c67]
- Updated dependencies [620bb38]
- Updated dependencies [2073110]
- Updated dependencies [620bb38]
  - @credo-ts/openid4vc@0.6.2
  - @credo-ts/core@0.6.2
  - @credo-ts/action-menu@0.6.2
  - @credo-ts/anoncreds@0.6.2
  - @credo-ts/didcomm@0.6.2
  - @credo-ts/drpc@0.6.2
  - @credo-ts/question-answer@0.6.2
  - @credo-ts/tenants@0.6.2

## 0.6.1

### Patch Changes

- Updated dependencies [173ed6d]
- Updated dependencies [8156e6e]
- Updated dependencies [9f60e1b]
- Updated dependencies [251cbe5]
- Updated dependencies [8156e6e]
- Updated dependencies [a27de81]
  - @credo-ts/openid4vc@0.6.1
  - @credo-ts/core@0.6.1
  - @credo-ts/didcomm@0.6.1
  - @credo-ts/action-menu@0.6.1
  - @credo-ts/anoncreds@0.6.1
  - @credo-ts/drpc@0.6.1
  - @credo-ts/question-answer@0.6.1
  - @credo-ts/tenants@0.6.1

## 0.6.0

### Minor Changes

- cd6c836: Adds support for chained authorization code flows within the OpenID4VCI credential issuance. This means that external authorization servers can be leveraged to authenticate or identify the user. The access token from this external authorization server can be then used during the issuance process in order to, for example, fetch credential data from an external resource server.
- 6cb8d27: feat: add support for new SQLite and PostgreSQL storage based on Drizzle.

  The Drizzle Storage Module is an additional storage implementation for Credo which natively integrates with PostgreSQL and SQLite. It can be combined with Aries Askar as the KMS.

  The Drizzle Storage Module does not introduce any breaking chnages to how the storage APIs works in Credo, and for new projects you only have to configure the Drizzle module to connect to your database.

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

- bc6f0c7: Add support for ESM module syntax.

  - Use `tsdown` to bundle for ESM -> tsdown is based on rust, so it should help with performance
  - Update to `vitest` since jest doesn't work well with ESM -> this should also help with performance
  - Simplify type checking -> just a single type check script instead of one for all packages. This should help with performance.

  NOTE: Since React Native bundles your code, the update to ESM should not cause issues. In addition all latest minor releases of Node 20 and 22 now support requiring ESM modules. This means that even if you project is still a CommonJS project, it can now depend on ESM modules. For this reason Credo is now fully an ESM module.

  Initially we added support for both CJS and ESM in parallel. However this caused issues with some libraries requiring the CJS output, and other the ESM output. Since Credo is only meant to be installed a single time for the dependency injection to work correctly, this resulted in unexpected behavior.

### Patch Changes

- 7fb0092: fix: throw RecordDuplicateError when record already exists in Drizzle storage
- 645363d: feat: add support for creating and hosting signed credential issuer metadata
- Updated dependencies [55318b2]
- Updated dependencies [e936068]
- Updated dependencies [43148b4]
- Updated dependencies [8dc1156]
- Updated dependencies [a888c97]
- Updated dependencies [2d10ec3]
- Updated dependencies [6d83136]
- Updated dependencies [cd6c836]
- Updated dependencies [312a7b2]
- Updated dependencies [1495177]
- Updated dependencies [1810764]
- Updated dependencies [2cace9c]
- Updated dependencies [66d3384]
- Updated dependencies [879ed2c]
- Updated dependencies [a64ada0]
- Updated dependencies [8a816d8]
- Updated dependencies [297d209]
- Updated dependencies [2312bb8]
- Updated dependencies [11827cc]
- Updated dependencies [81dbbec]
- Updated dependencies [9f78a6e]
- Updated dependencies [297d209]
- Updated dependencies [652ade8]
- Updated dependencies [0500765]
- Updated dependencies [568cc13]
- Updated dependencies [2cace9c]
- Updated dependencies [bea846b]
- Updated dependencies [13cd8cb]
- Updated dependencies [6f3f621]
- Updated dependencies [2cace9c]
- Updated dependencies [15acc49]
- Updated dependencies [df7580c]
- Updated dependencies [95e9f32]
- Updated dependencies [e936068]
- Updated dependencies [16f109f]
- Updated dependencies [7e6e8f0]
- Updated dependencies [e936068]
- Updated dependencies [617b523]
- Updated dependencies [90caf61]
- Updated dependencies [b5fc7a6]
- Updated dependencies [1f74337]
- Updated dependencies [589a16e]
- Updated dependencies [e936068]
- Updated dependencies [dca4fdf]
- Updated dependencies [17ec6b8]
- Updated dependencies [fccb5ab]
- Updated dependencies [9f78a6e]
- Updated dependencies [14673b1]
- Updated dependencies [0c274fe]
- Updated dependencies [2cace9c]
- Updated dependencies [607659a]
- Updated dependencies [9f78a6e]
- Updated dependencies [fee0260]
- Updated dependencies [44b1866]
- Updated dependencies [5f08bc6]
- Updated dependencies [27f971d]
- Updated dependencies [9f78a6e]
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
- Updated dependencies [9f78a6e]
- Updated dependencies [e936068]
- Updated dependencies [290ff19]
- Updated dependencies [0500765]
- Updated dependencies [8baa7d7]
- Updated dependencies [17ec6b8]
- Updated dependencies [decbcac]
- Updated dependencies [c57cece]
- Updated dependencies [9df09fa]
- Updated dependencies [2cace9c]
- Updated dependencies [9f78a6e]
- Updated dependencies [70c849d]
- Updated dependencies [0c274fe]
- Updated dependencies [8baa7d7]
- Updated dependencies [897c834]
- Updated dependencies [468e9b4]
- Updated dependencies [cfc2ac4]
- Updated dependencies [5ff7bba]
- Updated dependencies [a53fc54]
- Updated dependencies [81e3571]
- Updated dependencies [9ef54ba]
- Updated dependencies [a4bdf6d]
- Updated dependencies [17ec6b8]
- Updated dependencies [8533cd6]
- Updated dependencies [e936068]
- Updated dependencies [edd2edc]
- Updated dependencies [e296877]
- Updated dependencies [9f78a6e]
- Updated dependencies [9f78a6e]
- Updated dependencies [9f78a6e]
- Updated dependencies [428fadd]
- Updated dependencies [1f74337]
- Updated dependencies [494c499]
- Updated dependencies [c5e2a21]
- Updated dependencies [d59e889]
- Updated dependencies [e936068]
- Updated dependencies [11545ce]
- Updated dependencies [645363d]
- Updated dependencies [e80794b]
- Updated dependencies [27f971d]
- Updated dependencies [9f78a6e]
- Updated dependencies [645363d]
- Updated dependencies [6b2a0fc]
- Updated dependencies [9f78a6e]
- Updated dependencies [8baa7d7]
- Updated dependencies [d06669c]
- Updated dependencies [decbcac]
- Updated dependencies [9befbcb]
- Updated dependencies [6c8ab94]
- Updated dependencies [bc6f0c7]
- Updated dependencies [676af7f]
- Updated dependencies [d9e04db]
- Updated dependencies [d6086e9]
- Updated dependencies [8be3d67]
- Updated dependencies [ebdc7bb]
- Updated dependencies [1f74337]
- Updated dependencies [9f78a6e]
- Updated dependencies [bd28bba]
- Updated dependencies [885030a]
- Updated dependencies [0d49804]
- Updated dependencies [27f971d]
  - @credo-ts/core@0.6.0
  - @credo-ts/openid4vc@0.6.0
  - @credo-ts/didcomm@0.6.0
  - @credo-ts/tenants@0.6.0
  - @credo-ts/drpc@0.6.0
  - @credo-ts/question-answer@0.6.0
  - @credo-ts/action-menu@0.6.0
  - @credo-ts/anoncreds@0.6.0
