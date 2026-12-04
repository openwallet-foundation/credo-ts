import {
  AgentContext,
  CredoError,
  DidCommV1Service,
  DidCommV2Service,
  DidKey,
  DidRecord,
  DidRepository,
  DidResolverService,
  didToNumAlgo2DidDocument,
  didToNumAlgo4DidDocument,
  findMatchingEd25519Key,
  getPublicJwkFromVerificationMethod,
  IndyAgentService,
  injectable,
  Kms,
  NewDidCommV2Service,
  parseDid,
  RecordNotFoundError,
  type ResolvedDidCommService,
  verkeyToPublicJwk,
} from '@credo-ts/core'
import { getServiceEndpointEntries, toAbsoluteDidUrl } from '../modules/connections/services/helpers'
import type { DidCommVersion } from '../util/didcommVersion'

export interface GetSupportedDidCommVersionsFromDidDocResult {
  /** All DIDComm versions advertised by the DID document (v1, v2, or both). */
  versions: DidCommVersion[]
}

@injectable()
export class DidCommDocumentService {
  private didResolverService: DidResolverService
  private didRepository: DidRepository

  public constructor(didResolverService: DidResolverService, didRepository: DidRepository) {
    this.didResolverService = didResolverService
    this.didRepository = didRepository
  }

  /**
   * Returns all DIDComm envelope versions advertised by the DID document for the given DID.
   * Uses the same service filtering and fragment logic as {@link resolveServicesFromDid}.
   *
   * - **v1 family**: IndyAgent, did-communication (DidCommV1Service)
   * - **v2 family**: DIDComm, DIDCommMessaging (legacy + W3C)
   *
   * Callers should intersect this with their agent's supported versions and pick the most
   * suitable one (e.g. prefer v2 when both are supported).
   *
   * @throws CredoError when no DIDComm services are in scope, or when the DID fragment
   *   references a service id that does not exist.
   */
  public async getSupportedDidCommVersionsFromDidDoc(
    agentContext: AgentContext,
    did: string
  ): Promise<GetSupportedDidCommVersionsFromDidDocResult> {
    const didDocument = await this.didResolverService.resolveDidDocument(agentContext, did)

    // The DIDComm v1 services first, in priority order, then the DIDComm v2 services
    const allDidCommServices = [...didDocument.didCommServices, ...didDocument.didCommV2Services]

    const didCommServices = filterServicesByDidUrl(did, allDidCommServices)

    if (parseDid(did).fragment && didCommServices.length === 0) {
      throw new CredoError(
        `No DIDComm service found for DID URL ${did}. The fragment may reference a non-existent or non-DIDComm service.`
      )
    }

    if (didCommServices.length === 0) {
      throw new CredoError(
        `No DIDComm-compatible services found for ${did}. Add a DIDCommMessaging or did-communication service to the DID document.`
      )
    }

    const hasV1 = didCommServices.some((s) => s.type === IndyAgentService.type || s.type === DidCommV1Service.type)
    const hasV2 = didCommServices.some((s) => s.type === DidCommV2Service.type || s.type === NewDidCommV2Service.type)

    const versions: DidCommVersion[] = []
    if (hasV1) versions.push('v1')
    if (hasV2) versions.push('v2')

    return { versions }
  }

  /**
   * Resolve DIDComm v1-style routing key references (VM ids / did#fragment) to public JWKs for Forward / packV2WithForward.
   */
  private async resolveRoutingKeyReferences(
    agentContext: AgentContext,
    routingKeyRefs: string[]
  ): Promise<Kms.PublicJwk<Kms.Ed25519PublicJwk>[]> {
    const routingKeys: Kms.PublicJwk<Kms.Ed25519PublicJwk>[] = []
    for (const routingKey of routingKeyRefs) {
      // routingKeys entries are commonly bare did:key DIDs, which dereferenceKey cannot resolve
      let publicJwk: Kms.PublicJwk
      if (routingKey.startsWith('did:key:') && !routingKey.includes('#')) {
        publicJwk = DidKey.fromDid(routingKey).publicJwk
      } else {
        const routingDidDocument = await this.didResolverService.resolveDidDocument(agentContext, routingKey)
        const verificationMethod = routingDidDocument.dereferenceKey(routingKey, ['authentication', 'keyAgreement'])
        publicJwk = getPublicJwkFromVerificationMethod(verificationMethod)
        if (!publicJwk.is(Kms.Ed25519PublicJwk)) {
          publicJwk.keyId = toAbsoluteDidUrl(routingDidDocument.id, verificationMethod.id)
        }
      }
      if (!publicJwk.is(Kms.Ed25519PublicJwk, Kms.X25519PublicJwk, Kms.P256PublicJwk, Kms.P384PublicJwk)) {
        throw new CredoError(`Unsupported routing key type ${publicJwk.JwkClass.name}`)
      }
      routingKeys.push(publicJwk as Kms.PublicJwk<Kms.Ed25519PublicJwk>)
    }
    return routingKeys
  }

  /**
   * When a v2 service endpoint is a nested `did:` (common for did:peer mediation), expand to the transport URI and
   * mediator keys. Returns undefined when the DID can not be parsed.
   *
   * For mediator routing DIDs (did:peer:2 E<X25519>.V<Ed25519>), only the keyAgreement keys take part
   * in the forward. The Ed25519 authentication key serves DIDComm v1 and MUST NOT become a second hop,
   * otherwise the sender would wrap the Forward twice and the innermost wrap (addressed to the mediator)
   * would be delivered to the recipient, who cannot decrypt it.
   */
  public expandV2EndpointIfRoutingDid(
    agentContext: AgentContext,
    endpoint: string,
    routingKeysFromRefs: Kms.PublicJwk<Kms.Ed25519PublicJwk>[],
    singleHop = false
  ): { endpoint: string; routingKeys: Kms.PublicJwk<Kms.Ed25519PublicJwk>[] } | undefined {
    if (!endpoint.startsWith('did:')) {
      return { endpoint, routingKeys: routingKeysFromRefs }
    }
    try {
      const routingDoc = endpoint.startsWith('did:peer:4')
        ? didToNumAlgo4DidDocument(endpoint)
        : didToNumAlgo2DidDocument(endpoint)

      // Forwards encrypt to the keyAgreement keys of the routing DID. The authentication keys are only a
      // fallback for a mediator that publishes no keyAgreement key, since the KMS does not derive an X25519
      // key from an Ed25519 key.
      const keyAgreementRefs = routingDoc.keyAgreement ?? []
      const keyRefs = keyAgreementRefs.length > 0 ? keyAgreementRefs : (routingDoc.authentication ?? [])
      const routingKeysByFingerprint = new Map<string, Kms.PublicJwk<Kms.Ed25519PublicJwk>>()
      for (const keyRef of keyRefs) {
        const vm = typeof keyRef === 'string' ? routingDoc.dereferenceVerificationMethod(keyRef) : keyRef
        const publicJwk = getPublicJwkFromVerificationMethod(vm)
        if (!publicJwk.is(Kms.Ed25519PublicJwk, Kms.X25519PublicJwk, Kms.P256PublicJwk, Kms.P384PublicJwk)) continue
        if (routingKeysByFingerprint.has(publicJwk.fingerprint)) continue
        if (!publicJwk.is(Kms.Ed25519PublicJwk)) {
          publicJwk.keyId = toAbsoluteDidUrl(routingDoc.id, vm.id)
        }
        routingKeysByFingerprint.set(publicJwk.fingerprint, publicJwk as Kms.PublicJwk<Kms.Ed25519PublicJwk>)
      }

      // A DID endpoint adds one hop: https://identity.foundation/didcomm-messaging/spec/v2.1/#using-a-did-as-an-endpoint
      const nestedRoutingKeys = Array.from(routingKeysByFingerprint.values()).slice(0, singleHop ? 1 : undefined)
      if (singleHop && nestedRoutingKeys[0]?.is(Kms.Ed25519PublicJwk)) {
        agentContext.config.logger.warn(
          `Mediator DID ${endpoint} has no keyAgreement key. The DIDComm v2 forward is addressed to its Ed25519 key as a did:key, which a mediator outside Credo may not resolve.`
        )
      }

      let resolvedEndpoint = endpoint
      const firstSvc = routingDoc.service?.[0]
      if (firstSvc) {
        const resolved =
          typeof firstSvc.serviceEndpoint === 'string'
            ? firstSvc.serviceEndpoint
            : ((firstSvc.serviceEndpoint as { uri?: string; s?: string })?.uri ??
              (firstSvc.serviceEndpoint as { uri?: string; s?: string })?.s)
        if (resolved) resolvedEndpoint = resolved
      }
      return {
        endpoint: resolvedEndpoint,
        routingKeys: [...nestedRoutingKeys, ...routingKeysFromRefs],
      }
    } catch {
      return undefined
    }
  }

  public async resolveServicesFromDid(agentContext: AgentContext, did: string): Promise<ResolvedDidCommService[]> {
    const didDocument = await this.didResolverService.resolveDidDocument(agentContext, did)

    const resolvedServices: ResolvedDidCommService[] = []

    // The DIDComm v1 services first, in priority order, then the DIDComm v2 services
    const allDidCommServices = [...didDocument.didCommServices, ...didDocument.didCommV2Services]
    const didCommServices = filterServicesByDidUrl(did, allDidCommServices)

    // FIXME: we currently retrieve did documents for all didcomm services in the did document, and we don't have caching
    // yet so this will re-trigger ledger resolves for each one. Should we only resolve the first service, then the second service, etc...?
    for (const didCommService of didCommServices) {
      if (didCommService.type === IndyAgentService.type) {
        const indyService = didCommService as IndyAgentService
        // IndyAgentService (DidComm v0) has keys encoded as raw publicKeyBase58 (verkeys)
        resolvedServices.push({
          id: indyService.id,
          recipientKeys: indyService.recipientKeys.map(verkeyToPublicJwk),
          routingKeys: indyService.routingKeys?.map(verkeyToPublicJwk) || [],
          serviceEndpoint: indyService.serviceEndpoint,
        })
      } else if (didCommService.type === DidCommV1Service.type) {
        const v1Service = didCommService as DidCommV1Service
        // Resolve dids to DIDDocs to retrieve routingKeys
        const routingKeys: Kms.PublicJwk<Kms.Ed25519PublicJwk>[] = []
        for (const routingKey of v1Service.routingKeys ?? []) {
          const routingDidDocument = await this.didResolverService.resolveDidDocument(agentContext, routingKey)
          const publicJwk = getPublicJwkFromVerificationMethod(
            routingDidDocument.dereferenceKey(routingKey, ['authentication', 'keyAgreement'])
          )

          // FIXME: we should handle X25519 here as well
          if (!publicJwk.is(Kms.Ed25519PublicJwk)) {
            throw new CredoError(`Expected Ed25519PublicJwk but found ${publicJwk.JwkClass.name}`)
          }

          routingKeys.push(publicJwk)
        }

        // DidCommV1Service has keys encoded as key references

        // Dereference recipientKeys
        const recipientKeys = v1Service.recipientKeys.map((recipientKeyReference: string) => {
          // FIXME: we allow authentication keys as historically ed25519 keys have been used in did documents
          // for didcomm. In the future we should update this to only be allowed for IndyAgent and DidCommV1 services
          // as didcomm v2 doesn't have this issue anymore
          const publicJwk = getPublicJwkFromVerificationMethod(
            didDocument.dereferenceKey(recipientKeyReference, ['authentication', 'keyAgreement'])
          )

          // try to find the Ed25519 key that the X25519 key agreement key was derived from (https://hyperledger.github.io/indy-did-method/#diddoc-assembly-rules)
          // FIXME: Now that indy-sdk is deprecated, we should look into the possiblty of using the X25519 key directly
          // removing the need to also include the Ed25519 key in the did document.
          if (publicJwk.is(Kms.X25519PublicJwk)) {
            const matchingEd25519Key = findMatchingEd25519Key(publicJwk, didDocument)
            if (matchingEd25519Key) return matchingEd25519Key.publicJwk
          }

          if (!publicJwk.is(Kms.Ed25519PublicJwk)) {
            throw new CredoError(`Expected Ed25519PublicJwk but found ${publicJwk.JwkClass.name}`)
          }

          return publicJwk
        })

        // Expand DID-as-endpoint (e.g. when v2 mediation grant embeds a routing DID
        // into a v1 peer DID service). Without this, the raw did:peer:2 would be passed
        // as serviceEndpoint and no transport can handle the "did:" scheme.
        let serviceEndpoint = v1Service.serviceEndpoint
        let expandedRoutingKeys = routingKeys
        if (typeof serviceEndpoint === 'string' && serviceEndpoint.startsWith('did:')) {
          const expanded = this.expandV2EndpointIfRoutingDid(agentContext, serviceEndpoint, routingKeys) ?? {
            endpoint: serviceEndpoint,
            routingKeys,
          }
          serviceEndpoint = expanded.endpoint
          // For v1 Forward, only use Ed25519 routing keys. The v1 envelope packing
          // sets kid = base58(raw_public_key) and the mediator looks up keys assuming
          // Ed25519. Using X25519 keys here would produce a kid the mediator can't match.
          expandedRoutingKeys = expanded.routingKeys.filter((k) => k.is(Kms.Ed25519PublicJwk))
          // If no Ed25519 keys found, fall back to all keys (v2-only mediator routing DID)
          if (expandedRoutingKeys.length === 0) {
            expandedRoutingKeys = expanded.routingKeys
          }
        }

        resolvedServices.push({
          id: v1Service.id,
          recipientKeys,
          routingKeys: expandedRoutingKeys,
          serviceEndpoint,
        })
      } else if (didCommService.type === DidCommV2Service.type || didCommService.type === NewDidCommV2Service.type) {
        // DIDComm v2: recipient keys come exclusively from keyAgreement VMs (X25519).
        // We must NOT use getRecipientKeysWithVerificationMethod() here because it
        // accumulates keys from ALL services (v1 + v2), which would mix Ed25519
        // authentication keys from v1 services into v2 encryption — causing the
        // recipient kid to point to an authentication VM instead of keyAgreement.
        const recipientKeys: Kms.PublicJwk[] = []
        for (const keyRef of didDocument.keyAgreement ?? []) {
          const verificationMethod =
            typeof keyRef === 'string' ? didDocument.dereferenceVerificationMethod(keyRef) : keyRef
          const publicJwk = getPublicJwkFromVerificationMethod(verificationMethod)
          if (!publicJwk.is(Kms.X25519PublicJwk, Kms.P256PublicJwk, Kms.P384PublicJwk)) {
            continue
          }
          publicJwk.keyId = toAbsoluteDidUrl(didDocument.id, verificationMethod.id)
          recipientKeys.push(publicJwk)
        }

        // Every serviceEndpoint entry becomes a service to try, in order of preference, so the sender can
        // fail over between them. An entry whose routing keys do not resolve is skipped, since the other
        // entries may still work; the error is thrown only when no entry resolves.
        const entries = getServiceEndpointEntries(didCommService)
        let lastError: unknown
        let resolvedEntries = 0
        for (const [index, { uri, routingKeys: routingKeyRefs }] of entries.entries()) {
          if (!uri) continue
          try {
            const routingKeys = await this.resolveRoutingKeyReferences(agentContext, routingKeyRefs ?? [])
            const expanded = this.expandV2EndpointIfRoutingDid(agentContext, uri, routingKeys, true) ?? {
              endpoint: uri,
              routingKeys,
            }
            resolvedServices.push({
              id: didCommService.id,
              recipientKeys: recipientKeys as Kms.PublicJwk<Kms.Ed25519PublicJwk>[],
              routingKeys: expanded.routingKeys,
              serviceEndpoint: expanded.endpoint,
            })
            resolvedEntries += 1
          } catch (error) {
            lastError = error
            agentContext.config.logger.warn(
              `Skipping serviceEndpoint entry ${index + 1} of ${entries.length} of service '${didCommService.id}': its routing keys could not be resolved`,
              { uri, error }
            )
          }
        }
        if (resolvedEntries === 0 && lastError !== undefined) throw lastError
      }
    }

    return resolvedServices
  }

  public async resolveCreatedDidDocumentWithKeysByRecipientKey(agentContext: AgentContext, publicJwk: Kms.PublicJwk) {
    let didRecord = await this.didRepository.findCreatedDidByRecipientKey(agentContext, publicJwk)

    // DIDComm v1 messages are sent with the Ed25519 key. However a did document may contain the X25519 key
    // In that case we transform it to an X25519 key.
    // The conversion fails when the bytes are not a valid Ed25519 point, for example X25519 bytes that a
    // legacy ~service decorator presents as an Ed25519 verkey. The key is then not one of ours, so the
    // caller must continue with the other lookups instead of failing on the conversion.
    if (!didRecord && publicJwk.is(Kms.Ed25519PublicJwk)) {
      let x25519PublicJwk: Kms.PublicJwk<Kms.X25519PublicJwk> | undefined
      try {
        x25519PublicJwk = publicJwk.convertTo(Kms.X25519PublicJwk)
      } catch {
        // Not a valid Ed25519 point, so there is no X25519 counterpart to look up
      }

      if (x25519PublicJwk) {
        didRecord = await this.didRepository.findCreatedDidByRecipientKey(agentContext, x25519PublicJwk)
      }
    }

    if (!didRecord) {
      throw new RecordNotFoundError(`Created did for public jwk ${publicJwk.jwkTypeHumanDescription} not found`, {
        recordType: DidRecord.type,
      })
    }

    // The resolver of the method decides whether a stored document can be used instead of resolving the did
    if (didRecord.didDocument && this.didResolverService.allowsLocalDidRecord(didRecord.did)) {
      return {
        keys: didRecord.keys,
        didDocument: didRecord.didDocument,
      }
    }

    const didDocument = await this.didResolverService.resolveDidDocument(agentContext, didRecord.did)

    return {
      keys: didRecord.keys,
      didDocument,
    }
  }

  /**
   * Get DIDs we created (peer method) for resolving relative kid (e.g. #key-1).
   */
  public async getCreatedPeerDidStrings(agentContext: AgentContext): Promise<string[]> {
    const created = await this.didRepository.getCreatedDids(agentContext, { method: 'peer' })
    const dids = new Set<string>()
    for (const rec of created) {
      dids.add(rec.did)
      for (const alt of rec.getTags().alternativeDids ?? []) {
        dids.add(alt)
      }
    }
    return [...dids]
  }

  /**
   * Resolve our created DID by did string (e.g. from v2 OOB recipientDid).
   * Used when findCreatedDidByRecipientKey fails (e.g. storage tag matching) but we know the did.
   */
  public async resolveCreatedDidDocumentWithKeysByDid(
    agentContext: AgentContext,
    did: string,
    publicJwk: Kms.PublicJwk
  ): Promise<{ didDocument: import('@credo-ts/core').DidDocument; keys?: import('@credo-ts/core').DidDocumentKey[] }> {
    const didRecord = await this.didRepository.findCreatedDid(agentContext, did)
    if (!didRecord) {
      throw new RecordNotFoundError(`Created did for ${did} not found`, { recordType: DidRecord.type })
    }
    const didDocument =
      didRecord.didDocument && didRecord.did === did && this.didResolverService.allowsLocalDidRecord(did)
        ? didRecord.didDocument
        : await this.didResolverService.resolveDidDocument(agentContext, did)
    didDocument.findVerificationMethodByPublicKey(publicJwk)
    return { didDocument, keys: didRecord.keys }
  }
}

/**
 * The services a DID URL with a fragment names, or all services when it has none.
 *
 * Relative service ids are resolved against the requested DID rather than the document id, because a short-form
 * did:peer:4 resolves to a document whose id is the long form.
 */
function filterServicesByDidUrl<Service extends { id: string }>(did: string, services: Service[]): Service[] {
  const parsedDid = parseDid(did)
  if (!parsedDid.fragment) return services

  return services.filter((service) => toAbsoluteDidUrl(parsedDid.did, service.id) === did)
}
