# @credo-ts/didcomm

## 0.8.0

### Minor Changes

- 457f5a6: Make DIDComm an optional peer of AnonCreds. Supply the Data Integrity link-secret binding provider explicitly through the format service's linkSecretBinding option instead of the removed DI token. Move auto-accept helpers to the DIDComm subpath. Legacy storage migrations preserve the existing upgrade sequence without statically or dynamically importing DIDComm from the AnonCreds root. Only users upgrading from a version of Credo TS before v0.5.x whose stores still need migration to storage version 0.5 need the new migration provider to preserve historical DIDComm exchange links: explicitly configure `migrationProvider: new AnonCredsDidCommMigrationProvider()` from `@credo-ts/anoncreds/didcomm` and register the DIDComm credentials module. Stores created with v0.5.x or later, and older stores already migrated to storage version 0.5, do not need the provider. Without this integration, the AnonCreds 0.3.1→0.4 migration skips exchange-record updates with a warning. The 0.4→0.5 migration continues converting credentials without relinking exchange records, with warnings; the credentials remain usable independently. Skipped exchange updates are not retried automatically if DIDComm is enabled later. Unexpected migration failures stop the storage update.
- 63f8684: Add the DCQL proof format for present-proof v2 (Aries RFC 0882). `DidCommDcqlProofFormatService` requests and presents `dc+sd-jwt` and `vc+sd-jwt` credentials with a DCQL query, over a connection, out of band without a handshake, or connectionless with a `~service`. The format is experimental and could have unexpected breaking changes. The holder checks that the request `audience` names the verifier it answers to.
  
  A request received without a connection that fails these checks is rejected without a problem report, because there is no connection to send it over.
  
  The verifier rejects a KB-JWT or `vp+sd-jwt` whose `iat` is older than the `maxPresentationAgeSeconds` constructor option (default 300) plus `validitySkewSeconds`.
  
  Two limits come from core. A `vc+sd-jwt` with a `credentialStatus` is rejected, because Credo can't check W3C VC 2.0 status yet. A `vc+sd-jwt` can only be presented when the agent created the DID it signs with (its `credentialSubject.id`, or its `cnf.kid` DID when it has no subject).
  
  `DidCommProofFormatService.processRequest` now takes `DidCommProofFormatProcessRequestOptions`, which adds a required `requestMessage`. Custom proof protocols that call `processRequest` on a format service must pass the request message.
- 9a6bbdb: A connection that is hung up now moves to the `abandoned` state and emits a `DidCommConnectionStateChanged` event, on both sides. This applies to the DID Rotate 1.0 `hangup` message and to the DIDComm v2 rotation to nothing. The `errorMessage` of the connection says which party hung up, as a `DidCommConnectionHangupReason`. Before, the connection stayed `completed` and only lost its `did` or `theirDid`.
  
  An abandoned connection is not ready, so a message that arrives on it after the hang-up is no longer processed, also on the side that hung up. The DIDComm v2 message that carries the termination is still processed.
  
  Connections that were hung up before this change are read as `abandoned`. Their stored `state` tag changes when the record is saved again, so a query on `state` can return them as `completed` until then.
- b77a2c3: Remove support for the legacy `did:sov:BzCbsNYhMrjHiqZDTUASHg;spec` message type prefix (Aries RFC 0348). The agent only accepts and sends message types with the `https://didcomm.org` prefix.
  
  - The `useDidSovPrefixWhereAllowed` option is removed from the DIDComm module config. The `allowDidSovPrefix` property is removed from `DidCommMessage`, and `toJSON` does not take options anymore.
  - The `replaceLegacyDidSovPrefix` function is removed. The `supportsIncomingMessageType` and `supportsIncomingDidCommProtocolUri` functions do not take the `allowLegacyDidSovPrefixMismatch` option anymore.
  - Incoming messages, out of band invitations, credential previews and signature decorators with the legacy prefix are rejected.
  - Stored out of band records that contain an invitation with the legacy prefix are still read. The record converts the prefix when it is loaded.
  
  Credo / AFJ 0.1.0 and later and ACA-Py 0.11.0 and later send the `https://didcomm.org` prefix by default. ACA-Py 0.5.5 to 0.10.x need the `--emit-new-didcomm-prefix` flag. Agents configured with `useLegacyDidSovPrefix` or `useDidSovPrefixWhereAllowed` set to `true` must turn it off.
- 7f0b154: The `didcomm_signed_attachment` binding method types now have neutral names, such as `DidCommSignedAttachmentBindingMethods` and `DidCommSignedAttachmentOfferBindingMethod`, shared by the W3C VC SD-JWT and `dc+sd-jwt` credential formats. This is a breaking change, the old `W3cV2SdJwt` names (such as `W3cV2SdJwtBindingMethods` and `W3cV2SdJwtDidCommSignedAttachmentBindingProof`) are removed.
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
- 4dd128a: Emit `DidCommMessageProcessingFailed` when an inbound message received through the DIDComm event path cannot be processed.
  
  ```ts
  agent.events.on<DidCommMessageProcessingFailedEvent>(
    DidCommEventTypes.DidCommMessageProcessingFailed,
    ({ payload }) => {
      // payload.error, payload.message, payload.connection, payload.contextCorrelationId, payload.receivedAt
    }
  )
  ```
- 4fc9f29: Records now store KMS keys as a `KmsKeyReference` (`{ keyId, kmsBackend }`), so key operations no longer search every backend. Older records still work. Storing a key without its backend logs a warning. Create keys you pass to Credo with `PublicJwk.fromKmsKey(await agent.kms.createKey(...))` to keep the backend. The did:key, did:jwk and did:peer registrars accept a `backend` in `createKey`, and the chained authorization server takes `dpop.kmsBackend`.
  
  Breaking changes:
  
  - `JwsService` and `DidCommV2Signer` take `key` instead of `keyId`, and `JweService` takes `recipientKey` instead of `recipientKeyId`. With a `PublicJwk` the KMS checks that it matches the signing key, so a JWT signed with a DID whose record points at another key now fails.
  - `MdocVerificationSessionRecord.sessionKeyId` is now `sessionKey`.
  - `agent.sdJwtVc.store` and `agent.mdoc.store` throw for a jwk-bound SD-JWT VC or an mdoc without `kmsKeyId` on its credential instances. To keep using the legacy key id, set it as `kmsKeyId`.
  - `createIssuer` and `rotateAccessTokenSigningKey` take `accessTokenSigner` (a `PublicJwk`, a `KmsKeyReference` or `{ createKey }`) instead of `accessTokenSignerKeyType` and `accessTokenSignerKmsBackend`. The issuer stores it in `accessTokenKey`. Older issuers move to it when the key is rotated.
  - Wallet attestations take their key as `walletAttestationKey`, and key attestation bindings require the attested keys as `keys`.
  - Credo no longer sends KMS key ids as `kid` in JWT `jwk` headers, mdoc and DC API structures. Encryption keys in issuer, holder and verifier metadata use the JWK thumbprint as `kid`. Responses to existing verification sessions still decrypt.
- c25a507: Live mode delivery of a forwarded message now delivers only that message, on the transport session of the live mode session, instead of the pending messages of the connection. When sending a live delivery fails, `deliverMessages` and `deliverMessagesFromQueue` end the live mode session and close its transport, and still throw the error.
  
  `deliverMessagesFromQueue` and `takeFromQueue` accept a `messageIds` filter. `DidCommQueueTransportRepository` implementations must honor `messageIds` in `takeFromQueue`, otherwise live mode delivers other pending messages too.
  
  `DidCommMessagePickupApi.queueMessage` now returns `{ messageId }` instead of `undefined` (`QueueMessageReturnType`), which affects implementations and mocks of `DidCommMessagePickupApi`.
- 1689ee4: Fix replies going to the wrong transport session when one connection has several requests open at the same time, for example a wallet that sends two message pickup requests with `return_route` over HTTP while `processDidCommMessagesConcurrently` is enabled. One of the requests was answered with the reply to the other and the other request failed with a 500 response.
  
  `DidCommTransportService.saveSession` no longer removes the open single response sessions of the connection, so each request keeps its own session. A new long-lived session still replaces an open long-lived session of the same type, which may be half open after the client reconnected. A reply to an inbound message is sent over the session that message came in on. If that session is gone, for example because a WebSocket client reconnected, the reply goes over another open session of the connection, but never over a session that answers a single request, such as an HTTP session. Without such a session it goes to a service endpoint or the queue.
  
  `DidCommTransportSession` has two new optional properties for this, which the sessions of `@credo-ts/node` implement: `isClosed` and `isSingleResponse`. `findSessionByConnectionId` returns the most recently saved session and skips closed ones. It returns a single request session only when the connection has no other open session. `DidCommMessageSender.sendPackage` never uses a single request session, so a forwarded message no longer takes the response of an open HTTP request. A custom inbound transport should remove its sessions when they end. `transportSessionTable` is now a `Map`, so the most recently saved session is found for any session id.
  
  Live delivery of message pickup 2.0 and 4.0 is now refused for a single request session, as it is gone after the status reply.
  
  The HTTP inbound transport now removes a session when the client closes the connection. It listened on the request, which closes as soon as the body is read. The polling pickup loop of the mediation recipient no longer starts a round while the previous one is still sending and keeps polling after a failed round.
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
- b1090de: Remove duplicate error-level logging at throw sites that already chain the original error as `cause`.
- 78d5cfb: Log key fingerprints instead of full `PublicJwk` objects.
- 194cf1e: Make published TypeScript declarations resolvable without development dependencies. Move `@types/events` to dependencies in `@credo-ts/core`, and `@types/node` and `@types/ws` to dependencies in `@credo-ts/node`. Replace non-portable and self-referential imports in core, and use `AgentDependencies` for the WebSocket type in `@credo-ts/didcomm` instead of importing from undeclared `ws`.

### Patch Changes

- c2bb4d5: Validate JSON-LD credential signing readiness before accepting a proposal or creating a direct or negotiated offer. The preflight checks that the issuer verification method belongs to a DID created by the agent and is compatible with the requested proof type. This requires a created DID record and a resolvable issuer DID document earlier in the exchange, at offer creation or proposal acceptance, rather than waiting until request acceptance. For example, a `did:web` issuer is now resolved at offer time. Capability failures use the typed `W3cJsonLdCredentialSigningNotSupportedError`, allowing callers to choose a negotiation or rejection flow. Signing-time checks also use this error for the same capability failures. When a created DID or verification method cannot be found, the typed error wraps the original error as its cause.
- 0b9531a: Added Aries RFC 881 (vc+sd-jwt) format handler
  
  `@credo-ts/core` now exports `validateW3cV2SdJwtDisclosureFrame` and `NON_DISCLOSEABLE_FIELDS`, so that
  a disclosure frame can be validated before it is used to sign a credential.
  
  The `didcomm_signed_attachment` binding method is now implemented by a helper shared with the data
  integrity format. As a result the data integrity format also accepts a binding proof whose attachment
  payload is base64url encoded, in addition to base64. Signed attachments are still produced as base64,
  so this only widens what is accepted from other agents.
- 1689ee4: Fix `newest_received_time` and `oldest_received_time` of the message pickup 2.0 `status` message being set to the current time when no value was given. They are now left out.
- 1689ee4: `MessageSendingError` now has a `reason` with a `category` and the `attempts` that were made: the transport session, each service endpoint and the queue, each with a result (`MessageSendingSessionResult`, `MessageSendingServiceResult`, `MessageSendingQueueResult`). The error message still lists the reasons in readable form. Code that creates a `MessageSendingError` itself now has to pass a `reason`.
  
  An undeliverable message is no longer always logged as an error. The log level follows the category: `RecipientUnreachable` is logged at info level (the recipient has no reachable endpoint and no usable queue, or closed its session), `RemoteError` as a warning (an endpoint of the recipient failed or their DID document could not be used) and `InternalError` as an error (no outbound transport, a packing or key problem, or a session that was already used for another message). The log entry only has the ids of the connection and message, the reason and the error message. The message, connection record and full error are logged separately at debug level. Errors are thrown as before. Hosts that log or report these errors themselves can use the category to choose their own level.
  
  ```ts
  try {
    await agent.didcomm.basicMessages.sendMessage(connectionId, 'Hello')
  } catch (error) {
    if (error instanceof MessageSendingError && error.reason.category === MessageSendingErrorCategory.RecipientUnreachable) {
      // the recipient is offline, not something to alert on
    }
  }
  ```
  
  `DidCommMessageSender.sendPackage` no longer drops a message without an error when no outbound transport supports the scheme of a service. It tries the next service or the queue.
- ed4a10d: Accept a revocation notification for a credential received through a connection-less exchange. Without a connection, the holder now looks up the credential by its revocation registry id and credential revocation id, and checks the notification the same way the credential protocol checks connection-less messages. It must be authcrypted, sent to the key from the holder's own `~service` in that exchange, and sent from a key in the `~service` of the stored credential message. A credential received over a connection still needs its notification over that connection.
  
  The notification is trusted as coming from the holder's counterpart in that exchange, the same as over a connection. Treat `revocationNotification` as a hint and check the revocation status list before acting on it.
- ed4a10d: Fixed sending a connection-less message on a new thread, such as `sendRevocationNotification` for a credential issued through an out-of-band invitation with `handshake: false`. It failed with `Unable to determine keyId for jwk`, because the `~service` of the last sent message has no kms key id. The sender key id is now taken from the out-of-band record that was created with that key, or from our did record when the invitation used `invitationDid`.
- 0627b6a: `offerCredential`, `createOffer` and `proposeCredential` of the credentials module take an optional `parentThreadId`. It is stored on the credential exchange record and sent as the parent thread (`pthid`) of the offer or proposal, so that an issuance that is a step of an enclosing exchange can name that exchange, as `requestProof` and `proposeProof` already allow.
  
  `createInvitation` of the out-of-band module now throws when an attached message has a parent thread id. The response to an invitation uses the invitation id as its parent thread, so a holder rejected such an invitation. This also applies to a proof request created with a `parentThreadId`. A legacy connectionless invitation sends no invitation id, so its message keeps its parent thread id, and the receiver accepts it.
- 34e21e6: `DidCommInboundMessageContext.assertReadyConnection()` now also asserts that the envelope proved the sender is the peer of the connection: a DIDComm v1 authcrypt sender key, a v2 authcrypt sender or a v2 signature. A handler that accepts a plaintext message on a connection on purpose passes `{ allowUnauthenticatedSender: true }`. Before, a plaintext message delivered through an out-of-band `requests~attach` and accepted on an existing connection reached every handler with that connection and no proven sender, so a third party who copied the services of a public invitation could rotate the DID of the peer to its own, end the relationship or change the mediator routing.
- 218237d: - `connections.deleteById` now removes the mediator routing of a connection that was hung up before. The hangup clears the `did` of the record, so the routing of its last did was never removed. `hangup({ deleteAfterHangup: true })` relies on this and no longer removes the routing itself.
  - `DidCommDocumentService.resolveCreatedDidDocumentWithKeysByRecipientKey` no longer fails when the Ed25519 recipient key of an inbound message is not a valid Ed25519 point (for example X25519 bytes in a legacy `~service` decorator). The lookup continues with the out-of-band and mediator records instead.
  - `DidCommConnectionService.returnWhenIsConnected` rejects an empty `connectionId` with a clear `CredoError` before it subscribes to connection events, instead of a `RecordNotFoundError` from the record lookup with a subscription that stays open until the timeout.
- fac9757: Invitation URLs whose `oob`, `c_i` or `d_m` parameter is encoded as padded base64url or standard base64 are now accepted, instead of failing with `Could not decode data from base64url string`. The encoded value is decoded as base64url first (with padding stripped) and falls back to standard base64, matching how signed attachment data is decoded since #2761.
- 95b0dd5: The `DidCommMessageProcessed` event payload now includes `handled`, which is `false` when no message handler ran, for example because a middleware dropped the message without calling `next`.
- 81265f5: Fixed lost did services when cloning an out-of-band record. If the record was loaded from storage or the invitation was received, a clone had an empty string for every did service of the invitation. The records in record events and out-of-band state changed events are clones, so listeners got invitations without their did services. Stored records were not affected.
- 92f08a0: Add the experimental `dc+sd-jwt` credential format for issue-credential v2 (Aries RFC 0884). `DidCommSdJwtVcCredentialFormatService` offers and issues IETF SD-JWT VCs, can bind them to the key that signed the holder's binding proof and stores them as an `SdJwtVcRecord`.
  
  The signed attachment of the `didcomm_signed_attachment` binding method now writes `data.base64` as unpadded base64url, for every format that uses it (RFC 0809, RFC 0881 and RFC 0884). Credo reads both padded and unpadded data.
  
  `SdJwtVcService` now resolves a holder `cnf.kid` in the `authentication` relationship too, when signing and verifying an SD-JWT VC. `SdJwtVcApi.fetchTypeMetadata` also takes a `vct` with an optional `vct#integrity`, to fetch Type Metadata without an SD-JWT VC.
- c0464d5: A DID URL whose fragment names a service with a relative id, such as `did:example:123#inline-0` for a service with id `#inline-0`, now finds that service. This also works for a short-form `did:peer:4`, whose resolved document has the long form as its id. This affects `DidCommDocumentService.resolveServicesFromDid` and `getSupportedDidCommVersionsFromDidDoc`. Before, they returned no services or threw, although Credo creates such ids itself.
- 3d4b386: fix: only close a transport session for the message that opened it. Previously a later message without return routing (e.g. the trust ping sent while connecting to a mediator) could close a WebSocket session that was still needed to return a response, causing intermittent mediation timeouts.
  
  `DidCommWsOutboundTransport` now also replaces sockets that are no longer open, instead of reusing them.
- 9105c2d: An invitation resolved from a shortened URL keeps the invitation type the parser determined. A legacy connectionless invitation behind a short URL was marked as an out-of-band invitation before, so the response carried a `pthid` with a locally generated id the inviter never saw.
- b51f8b5: The messages and handlers of the Routing 1.0 and Basic Message 1.0 protocols moved to `modules/routing/protocol/v1` and `modules/basic-messages/protocol/v1`, the layout that the credentials, proofs, discover-features and message-pickup modules already use. The exports of `@credo-ts/didcomm` are unchanged. A deep import of a moved file (for example `@credo-ts/didcomm/build/modules/routing/messages`) must point at the new path.
- 75f7139: A DIDComm v1 encrypted message with more recipients than `maxV1EnvelopeRecipients` in the DIDComm module config, 8 by default, is rejected before any recipient key is resolved, and resolution stops at the first key of ours. Before, every recipient cost several storage lookups with no limit, so an unauthenticated sender could keep an agent busy with one large message. A message was also rejected when our key was not the last recipient.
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
- 366120e: A DID Exchange response to a public DID invitation is signed again when the DID's `did-communication` service lists an X25519 key. The response is signed with the Ed25519 key that the X25519 key was derived from, which the receiver takes as the invitation key. Without that signature the receiver rejected the response.
- e336427: A message that fails decrypting, validating or handling is logged as a warning instead of an error. Message contents are only logged at debug, also for a received message.
- 82a6efd: Export the discover features, mediator and mediation recipient module config classes and options types, consistent with the other DIDComm modules.
- da2a293: `DidCommHttpOutboundTransport` clears its 15 second request timeout when the request fails, so a failed request no longer keeps the process alive.
- dde35e0: Fixed concurrent keylist updates to the same mediator resolving each other. `keylistUpdateAndAwait` now waits for the `KeylistUpdateResponse` threaded to its own `KeylistUpdate`, so when several connections are created at once (for example through a multi-use invitation) none of them continues before the mediator has registered its key. Unthreaded responses are still accepted.
  
  The `DidCommRecipientKeylistUpdated` event payload now includes the `threadId` of the response.
- 0a8066d: `KeyManagementApi.sign` requires a new `expectedPublicJwk` option and only returns the signature if the key and algorithm match it. Pass `null` for symmetric keys or when the public key isn't known. This breaks direct `sign` callers. Credo passes the key where the signer has it: a JWS with an `x5c` or `jwk` header, COSE Sign1, linked data proofs, Data Integrity, SD-JWT, DIDComm signature decorators, and the cheqd, Indy VDR, Hedera and webvh DID signers. An mdoc or CWT status list signed with a key that doesn't match its certificate now fails. The key is checked before it signs. If the API already read the key to find its backend, it checks it there. Otherwise it passes `expectedPublicJwk` to the backend, which must check the key before signing and return it as `publicJwk`. `KmsSignOptions` now requires `expectedPublicJwk`, which is `null` when the backend doesn't need to check. Custom backends need to add the check, for example with `assertExpectedSigningKey`. Askar, Node and the secure environment backend do. Askar no longer exports the private key when signing.
- 82a6efd: Update the TypeScript development dependency to TypeScript 7 (`typescript@^7.0.2`, installed as `@typescript/native`) for type checking. The `typescript` package is now an alias of `@typescript/typescript6@^6.0.2`, so tools that use the TypeScript compiler API, such as `tsdown` when generating declaration files, keep working.
  
  This has no effect on runtime behaviour. `getPublicJwkFromDid` in `@credo-ts/openid4vc` now declares its `Promise<PublicJwk>` return type, which is the type it already returned.
- e851280: The mediator reconnect loop no longer gives up when live mode setup fails after a reconnect. It closes the mediator socket with the new optional `closeSocketByConnectionId` outbound transport method and tries again with a jittered backoff that resets once a setup succeeds. This also applies when the queued messages cannot be fully retrieved within the pickup timeout: the socket is closed and the next attempt continues with the remaining messages. `pickupMessages` with `awaitCompletion` now only completes on its own thread (its follow-up pickup messages carry `~thread`), so it will time out against a mediator that does not thread its `status` or `batch` replies. `setLiveDeliveryMode` has an opt-in `awaitConfirmation`, and mediators only report `live_delivery` as true for the socket that holds the live session.
- c25a507: Fixed the mediator not finding the mediation record of a forward message addressed to a `did:key`.
- 3c27483: With `QueueAndLiveModeDelivery`, a failed live delivery no longer fails the forward, because the message is already queued. When sending the delivery fails, the mediator ends that live mode session and closes its transport, so the recipient reconnects and picks the message up. `InMemoryQueueTransportRepository` now puts the messages it handed out for a connection back in the queue when that connection's live mode session ends, so the next pickup delivers them. `deliverMessagesFromQueue` no longer takes messages for a live mode session that ended while it loaded the connection. `DidCommQueueTransportRepository` has an optional `start` hook that `DidCommModule` calls on initialize.
- 7fb55cc: A mediator answers `client_error` to a keylist update that adds a recipient key, or a recipient DID with Coordinate Mediation 2.0, that another mediatee already registered in either index: a v1 client registers the key and a v2 client registers its did:key, and both are checked. A v1 forward whose recipient is held by two mediation records is refused. Before, the key was added to the second mediation record too, so the first mediatee stopped receiving messages or had them delivered to the second one.
- cf46149: `Repository.updateByIdWithLock` now stores the record returned by the callback when the storage service has no lock, instead of the record it read. When two mediator instances create the routing record at the same time, the instance that loses now deletes the routing keys it created instead of leaving them in the KMS.
- 4b137e8: Receiving an out-of-band invitation with `reuseConnection: true` now looks for an existing connection for every DID in the invitation. Before, only the first one was checked, so a connection made through a later service of the invitation was not found and a new connection was created.
  
  This also finds connections again that Credo 0.5.1 or earlier created from an invitation with an inline service, or that were migrated from 0.1. They store the invitation DID in an older format, which has not been looked up since 0.5.2, also for invitations with a single service. Connections that were hung up or abandoned, that are not completed yet, or that use DIDComm v2 are now skipped, so a new connection is created. Before, reusing them failed or waited 15 seconds for the handshake reuse to time out.
- aadabc9: Add `supportedJwaSignatureAlgorithms` to the `KeyManagementApi`, which excludes symmetric (HMAC) algorithms unless `includeSymmetricAlgorithms` is set. OpenID4VC and DIDComm now use it, so symmetric algorithms are no longer advertised in metadata such as `vp_formats_supported`, `proof_signing_alg_values_supported` and `algsSupported`.
- 526a989: feat: support node 26
- 25199e8: `proofs.requestProof()` and `proofs.createRequest()` accept an optional `expiresTime`. When set, the request message carries the RFC 0032 `~timing.expires_time` decorator for present proof v2. It is set before the request is stored, so `findRequestMessage()` returns it too. The decorator is advisory: Credo does not act on it when receiving a request.
  
  ```ts
  await agent.didcomm.proofs.requestProof({
    connectionId,
    protocolVersion: 'v2',
    proofFormats: { presentationExchange: { presentationDefinition } },
    expiresTime: new Date(Date.now() + 30 * 60 * 1000),
  })
  ```
- 626b919: Revocation notifications only update the holder's credential exchange record. Before, a notification from the holder could also match the issuer's own record of the same exchange.
- 2f20e2e: Fix the 15 second timeout when resolving a shortened invitation URL. The abort signal was never passed to `fetch`, so a server that accepted the connection but never responded left `parseInvitation` pending indefinitely.
- e37b36e: Log levels follow one rule: info is for lifecycle and administrative events, and anything logged per request or per message is debug.
  
  - The `Creating agent with config` log is written at debug for tenant agents. The root agent still logs it at info.
  - The DIDComm `Automatically sending ... with autoAccept` logs are written at debug instead of info.
  - OpenID4VC error responses with a status below 500 are logged at info instead of warn. A presentation that fails verification is logged at debug, since its reason is in the error response log.
  - Deleting a tenant, updating a tenant's storage and shutting down the agent are logged at info.
- 7ba15bc: Fix JSON-LD credential exchanges failing or silently stalling when the issuer's signature suite adds its own `@context` to the credential.
  
  A signature suite must add its `@context` to the document it signs when the document does not already carry a compatible one. The holder compared the received credential to the credential request for exact equality, so this required addition was treated as a mismatch. In practice this affected `Ed25519Signature2020`, whose terms are not defined by the `credentials/v1` context, and it was not limited to a hard failure: the same check backs `shouldAutoRespondToCredential`, so with `AutoAcceptCredential.ContentApproved` the exchange stalled without an error.
  
  The holder now also accepts the requested credential with the agreed proof type's suite context appended. Any other difference is still rejected.
- 64fec67: The data integrity credential format now verifies a received VC Data Model 1.1 credential that has no AnonCreds link secret binding before storing it, including the issuer trust check. Before, only VC Data Model 2.0 credentials were verified.
- 02fb7ee: The `vc+sd-jwt` credential format (Aries RFC 0881) now applies the binding rules of the `didcomm_signed_attachment` binding method. The issuer checks that the binding proof uses an offered `alg`, a `kid` with an offered DID method that is in the `authentication` relationship, and not both `kid` and `jwk`. A failed check sends an `issuance-abandoned` problem report when the request is received, also when the issuer does not auto-accept requests. The holder only signs a binding proof the offer accepts, and rejects an issued credential whose `cnf` is not the key of its binding proof. As in the `dc+sd-jwt` format, the issuer can accept a binding proof with a bare `jwk` through the `jwkSupported` offer option, and the holder can sign one with the `jwk` accept offer option. The `holder` accept request option is only used for a request without a binding proof, and a different holder than the binding proof key is rejected.
- eab1d3b: `DidCommWsOutboundTransport` sends messages that arrive while a socket to the same endpoint and connection is still connecting over that socket, instead of opening a second one and orphaning the first. A socket opened for messages without return routing is closed after the last of them is sent, and `stop()` and `closeSocketByConnectionId` also close sockets that are still connecting and reject their pending sends.
- 8114e84: `DidCommWsOutboundTransport.stop()` no longer waits for the close handshake of its sockets. It drops them right away and emits their closed event once, so `agent.shutdown()` no longer hangs for 30 s (Node), 60 s (Android) or indefinitely (iOS) when the other agent went away silently. A send that is still connecting when `stop()` runs no longer leaves its socket open, and a socket that closes before it opens now rejects the send instead of leaving it pending.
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
- Updated dependencies [92f08a0]
- Updated dependencies [3985e5b]
- Updated dependencies [77fe670]
- Updated dependencies [526a989]
- Updated dependencies [6849789]
- Updated dependencies [6849789]
- Updated dependencies [820d809]
- Updated dependencies [c452dfc]
- Updated dependencies [5cb5e46]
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
- Updated dependencies [d086b7a]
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

- 10a3ce5: fix: do not include kid in signed attachment JWK
- Updated dependencies [5056b97]
- Updated dependencies [b75f0bf]
- Updated dependencies [120cee8]
- Updated dependencies [c1ab9be]
- Updated dependencies [10a3ce5]
- Updated dependencies [cc65c27]
- Updated dependencies [b7aec4e]
  - @credo-ts/core@0.7.0

## 0.6.3

### Patch Changes

- Updated dependencies [73d2d59]
  - @credo-ts/core@0.6.3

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

## 0.6.1

### Patch Changes

- 251cbe5: fix: allow sending Problem Report when a DIDComm proofs flow is in proposal-sent state
- Updated dependencies [9f60e1b]
  - @credo-ts/core@0.6.1

## 0.6.0

### Minor Changes

- 879ed2c: deprecate node 18
- 2cace9c: refactor: remove support for DIDComm linked attachments. The functionality was not working correctly anymore, and only supported for the deprecated v1 issuance protocol
- b5fc7a6: - All `didcomm` package modules, APIs, models and services that are used for dependency injection now are prefixed with `DidComm` in its naming
  - DIDComm-related events have also changed their text string to make it possible to distinguish them from events triggered by other protocols
  - DIDComm credentials module API has been updated to use the term `credentialExchangeRecord` instead of `credentialRecord`, since it is usually confused with W3cCredentialRecords (and potentially other kind of credential records we might have). I took this opportunity to also update `declineOffer` options structure to match DIDComm proofs module API
  - DIDComm-related records were renamed, but their type is still the original one (e.g. `CredentialRecord`, `BasicMessageRecord`). Probably it's worth to take this major release to do the migration, but I'm afraid that it will be a bit risky, so I'm hesitating to do so or leaving it for some other major upgrade (if we think it's actually needed)
- e936068: when signing in Credo, it is now required to always reference a key id. For DIDs this is extracted from the DidRecord, and for JWKs (e.g. in holder binding) this is extracted form the `kid` of the JWK. For X509 certificates you need to make sure there is a key id attached to the certificate manually for now, since we don't have a X509 record like we have a DidRecord. For x509 certificates created before 0.6 you can use the legacy key id (`certificate.keyId = certificate.publicJwk.legacyKeyId`), for certificates created after 0.6 you need to manually store the key id and set it on the certificate after decoding.

  For this reason, we now require instances of X509 certificates where we used to require encoded certificates, to allow you to set the keyId on the certificate beforehand.

- 2cace9c: The following modules are marked as deprecated and will be removed in version 0.7 of Credo:
  - DIDComm Connection Protocol V1 - Update to the DID Exchange protocol instead.
  - DIDComm V1 Credential Protocol - Update to the DIDComm V2 Credential Protocol instead.
  - DIDComm Legacy Indy Credential Format - Update to the DIDComm AnonCreds Credential Format.
  - DIDComm V1 Proof Protocol - Update to the DIDComm V2 Proof Protocol instead.
  - DIDComm Legacy Indy Proof Format - Update to the DIDComm AnonCreds Proof Format.
- 0d877f5: Now using did:peer:4 by default when creating DID Exchange Requests as response to an Out of Band invitation.

  It is possible to return to previous behaviour by manually setting `peerNumAlgoForDidExchangeRequests` option in DIDComm Connections module config.

- e936068: The `Key` and `Jwk` classes have been removed in favour of a new `PublicJwk` class, and all APIs in Credo have been updated to use the new `PublicJwk` class. Leveraging Jwk as the base for all APIs provides more flexility and makes it easier to support key types where it's not always so easy to extract the raw public key bytes. In addition all the previous Jwk relatedfunctionality has been replaced with the new KMS jwk functionalty. For example `JwaSignatureAlgorithm` is now `Kms.KnownJwaSignatureAlgorithms`.
- e936068: The wallet API has been completely rewritten to be more generic, support multiple backends at the same time, support generic encrypting and decryption, support symmetric keys, and enable backends that use key ids rather than the public key to identify a key. This has resulted in significant breaking changes, and all usages of the wallet api should be updated to use the new `agent.kms` APIs. In addition the wallet is not available anymore on the agentContext. If you used this, instead inject the KMS API using `agentContext.resolve(Kms.KeyManagementApi)`.
- 9df09fa: - messagehandler should return undefined if it doesn't want to response with a message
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

- bc6f0c7: Add support for ESM module syntax.

  - Use `tsdown` to bundle for ESM -> tsdown is based on rust, so it should help with performance
  - Update to `vitest` since jest doesn't work well with ESM -> this should also help with performance
  - Simplify type checking -> just a single type check script instead of one for all packages. This should help with performance.

  NOTE: Since React Native bundles your code, the update to ESM should not cause issues. In addition all latest minor releases of Node 20 and 22 now support requiring ESM modules. This means that even if you project is still a CommonJS project, it can now depend on ESM modules. For this reason Credo is now fully an ESM module.

  Initially we added support for both CJS and ESM in parallel. However this caused issues with some libraries requiring the CJS output, and other the ESM output. Since Credo is only meant to be installed a single time for the dependency injection to work correctly, this resulted in unexpected behavior.

- d9e04db: Update to Express JS v5. If you're using the DIDComm Http transports, or the OpenID4VC issuer and verifier packages you should update to Express v5

### Patch Changes

- 1810764: fix: incorrect key alg for didcomm. With the introduction of the new KMS API, the XC20P algorithm was used instead of the C20P. This is not resolved and tests have been added to ensure interop with previous Credo versions.
- 652ade8: feat(didcomm): emit event on hangup
- 617b523: - Added a new package to use `redis` for caching in Node.js
  - Add a new option `allowCache` to a record, which allows to CRUD the cache before calling the storage service
    - This is only set to `true` on the `connectionRecord` and mediation records for now, improving the performance of the mediation flow
- 09ea6e3: fix: correctly find did record for recieved message if didcomm service uses X25519 key as recipientKey
- a4f443b: fix: allow did URLs in thread ids
- 5ff7bba: feat(didcomm): allow sending revocation notifications without the need of keeping the related Credential Exchange record
- 11545ce: - Made the receivedAt property of a queued DIDComm message required
- d06669c: feat: support DIDComm Out of Band proof proposals
- 676af7f: feat: allow setting DIDComm transports on Agent constructor by setting `transports` in DIDComm module configuration
- d6086e9: Export a few utils used by dependents.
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
- Updated dependencies [decbcac]
- Updated dependencies [6c8ab94]
- Updated dependencies [bc6f0c7]
- Updated dependencies [8be3d67]
- Updated dependencies [bd28bba]
- Updated dependencies [0d49804]
- Updated dependencies [27f971d]
  - @credo-ts/core@0.6.0
