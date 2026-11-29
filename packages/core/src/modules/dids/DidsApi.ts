import { AgentContext } from '../../agent'
import { CredoError, RecordNotFoundError } from '../../error'
import { injectable } from '../../plugins'
import type { Query, QueryOptions } from '../../storage/StorageService'
import { checkKmsKeyReferences, KeyManagementApi } from '../kms'
import type { ImportDidOptions } from './DidsApiOptions'
import { DidsModuleConfig } from './DidsModuleConfig'
import {
  type DidPurpose,
  getDidDocumentKeyForVerificationMethod,
  getPublicJwkFromVerificationMethod,
  parseDid,
} from './domain'
import { getAlternativeDidsForPeerDid, isValidPeerDid } from './methods'
import { isShortFormDidPeer4 } from './methods/peer/peerDidNumAlgo4'
import { DidRecord, DidRepository } from './repository'
import { DidRegistrarService, DidResolverService } from './services'
import type {
  DidCreateOptions,
  DidCreateResult,
  DidDeactivateOptions,
  DidDeactivateResult,
  DidDereferenceVerificationMethodOptions,
  DidDereferencingOptions,
  DidResolutionOptions,
  DidUpdateOptions,
  DidUpdateResult,
} from './types'

@injectable()
export class DidsApi {
  public config: DidsModuleConfig

  private didResolverService: DidResolverService
  private didRegistrarService: DidRegistrarService
  private didRepository: DidRepository
  private agentContext: AgentContext

  public constructor(
    didResolverService: DidResolverService,
    didRegistrarService: DidRegistrarService,
    didRepository: DidRepository,
    agentContext: AgentContext,
    config: DidsModuleConfig,
    _keyManagement: KeyManagementApi
  ) {
    this.didResolverService = didResolverService
    this.didRegistrarService = didRegistrarService
    this.didRepository = didRepository
    this.agentContext = agentContext
    this.config = config
  }

  /**
   * Resolve a did to a did document.
   *
   * Follows the interface as defined in https://w3c-ccg.github.io/did-resolution/
   */
  public resolve(didUrl: string, options?: DidResolutionOptions) {
    return this.didResolverService.resolve(this.agentContext, didUrl, options)
  }

  /**
   * Create, register and store a did and did document.
   *
   * Follows the interface as defined in https://identity.foundation/did-registration
   */
  public create<CreateOptions extends DidCreateOptions = DidCreateOptions>(
    options: CreateOptions
  ): Promise<DidCreateResult> {
    return this.didRegistrarService.create<CreateOptions>(this.agentContext, options)
  }

  /**
   * Update an existing did document.
   *
   * Follows the interface as defined in https://identity.foundation/did-registration
   */
  public update<UpdateOptions extends DidUpdateOptions = DidUpdateOptions>(
    options: UpdateOptions
  ): Promise<DidUpdateResult> {
    return this.didRegistrarService.update(this.agentContext, options)
  }

  /**
   * Deactivate an existing did.
   *
   * Follows the interface as defined in https://identity.foundation/did-registration
   */
  public deactivate<DeactivateOptions extends DidDeactivateOptions = DidDeactivateOptions>(
    options: DeactivateOptions
  ): Promise<DidDeactivateResult> {
    return this.didRegistrarService.deactivate(this.agentContext, options)
  }

  /**
   * Resolve a did to a did document. This won't return the associated metadata as defined
   * in the did resolution specification, and will throw an error if the did document could not
   * be resolved.
   */
  public resolveDidDocument(didUrl: string) {
    return this.didResolverService.resolveDidDocument(this.agentContext, didUrl)
  }

  /**
   * Dereference a did url to the verification method or service its did document lists under that id. Use
   * {@link DidsApi.resolve} for a did document. Errors are returned in the metadata. The DID Core parameters `versionId`,
   * `versionTime`, `service`, `relativeRef` and `hl` are not supported yet.
   *
   * Follows the interface as defined in https://www.w3.org/TR/did-1.0/#did-url-dereferencing
   */
  public dereference(didUrl: string, options?: DidDereferencingOptions) {
    return this.didResolverService.dereference(this.agentContext, didUrl, options)
  }

  /**
   * Dereference a did url to a verification method, listed under one of `allowedPurposes` when given, and its did
   * document. Throws when the did can not be resolved or the method is not found.
   */
  public dereferenceVerificationMethod(didUrl: string, options?: DidDereferenceVerificationMethodOptions) {
    return this.didResolverService.dereferenceVerificationMethod(this.agentContext, didUrl, options)
  }

  /**
   * Get a list of all dids created by the agent. This will return a list of {@link DidRecord} objects.
   * Each document will have an id property with the value of the did. Optionally, it will contain a did document,
   * but this is only for documents that can't be resolved from the did itself or remotely.
   *
   * You can call `${@link DidsModule.resolve} to resolve the did document based on the did itself.
   */
  public getCreatedDids({ method, did }: { method?: string; did?: string } = {}) {
    return this.didRepository.getCreatedDids(this.agentContext, { method, did })
  }

  /**
   * Find all did records by query.
   */
  public async findAllByQuery(query: Query<DidRecord>, queryOptions?: QueryOptions): Promise<Array<DidRecord>> {
    return await this.didRepository.findByQuery(this.agentContext, query, queryOptions)
  }

  /**
   * Import an existing did that was created outside of the DidsApi. This will create a `DidRecord` for the did
   * and will allow the did to be used in other parts of the agent. If you need to create a new did document,
   * you can use the {@link DidsApi.create} method to create and register the did.
   *
   * If no `didDocument` is provided, the did document will be resolved using the did resolver. You can optionally provide a list
   * of private key buffer with the respective private key bytes. These keys will be stored in the wallet, and allows you to use the
   * did for other operations. Providing keys that already exist in the wallet is allowed, and those keys will be skipped from being
   * added to the wallet.
   *
   * By default, this method will throw an error if the did already exists in the wallet. You can override this behavior by setting
   * the `overwrite` option to `true`. This will update the did document in the record, and allows you to update the did over time.
   *
   * A short form did:peer:4 cannot be imported, as it can only be checked against its long form. Import the long form.
   *
   * For a method whose resolver does not set `allowsLocalDidRecord`, such as did:key, did:jwk and did:peer, a supplied
   * `didDocument` is only used when the did does not resolve without its record, like a did:peer numalgo 1. Otherwise
   * the resolved document is stored instead, and `keys` must be in it.
   */
  public async import({ did, didDocument, keys = [], overwrite }: ImportDidOptions) {
    if (isShortFormDidPeer4(did)) {
      throw new CredoError(
        `Short form did:peer:4 ${did} cannot be imported, as it can only be checked against its long form. Import the long form instead.`
      )
    }

    if (didDocument && didDocument.id !== did) {
      throw new CredoError(`Did document id ${didDocument.id} does not match did ${did}`)
    }

    const existingDidRecord = await this.didRepository.findCreatedDid(this.agentContext, did)
    // findCreatedDid also matches the alternativeDids tag (used for did:peer:4 short form), so overwriting would change the record of another did
    if (existingDidRecord && existingDidRecord.did !== did) {
      throw new CredoError(
        `Did ${did} is another form of the created did ${existingDidRecord.did}. Import ${existingDidRecord.did} instead.`
      )
    }
    if (existingDidRecord && !overwrite) {
      throw new CredoError(
        `A created did ${did} already exists. If you want to override the existing did, set the 'overwrite' option to update the did.`
      )
    }

    // When the resolver of the method does not allow a stored document, the resolved document is the one the did has.
    // A supplied document is only used when the did does not resolve without its record, like a did:peer numalgo 1.
    if (!this.didResolverService.allowsLocalDidRecord(did)) {
      const { didDocument: resolvedDidDocument } = await this.resolve(did)
      if (resolvedDidDocument) didDocument = resolvedDidDocument
    }

    if (!didDocument) {
      didDocument = await this.resolveDidDocument(did)
    }

    for (const key of keys) {
      // Make sure the keys exists in the did document
      didDocument.dereferenceKey(key.didDocumentRelativeKeyId)
    }
    checkKmsKeyReferences(
      this.agentContext,
      keys.map((key) => ({ keyId: key.kmsKeyId, backend: key.kmsBackend }))
    )

    // Update existing did record
    if (existingDidRecord) {
      existingDidRecord.didDocument = didDocument
      existingDidRecord.keys = keys
      existingDidRecord.setTags({
        alternativeDids: isValidPeerDid(didDocument.id)
          ? getAlternativeDidsForPeerDid(existingDidRecord.did)
          : undefined,
      })

      await this.didRepository.update(this.agentContext, existingDidRecord)
      return
    }

    // Create new did record
    await this.didRepository.storeCreatedDid(this.agentContext, {
      did,
      didDocument,
      keys,
      tags: {
        alternativeDids: isValidPeerDid(didDocument.id) ? getAlternativeDidsForPeerDid(did) : undefined,
      },
    })
  }

  public async resolveCreatedDidDocumentWithKeys(did: string) {
    const [didRecord] = await this.didRepository.getCreatedDids(this.agentContext, { did })

    if (!didRecord) {
      throw new RecordNotFoundError(`Created did '${did}' not found`, { recordType: DidRecord.type })
    }

    // A stored document is in the form of the record, and the resolver of the method decides whether it can be used
    if (didRecord.didDocument && didRecord.did === did && this.didResolverService.allowsLocalDidRecord(didRecord.did)) {
      return {
        keys: didRecord.keys,
        didDocument: didRecord.didDocument,
      }
    }

    const didDocument = await this.didResolverService.resolveDidDocument(this.agentContext, did)

    return {
      keys: didRecord.keys,
      didDocument,
    }
  }

  public async resolveVerificationMethodFromCreatedDidRecord(
    didUrl: string,
    allowedPurposes?: Array<DidPurpose | 'verificationMethod'>
  ) {
    const parsedDid = parseDid(didUrl)
    const { didDocument, keys } = await this.resolveCreatedDidDocumentWithKeys(parsedDid.did)

    const verificationMethod = didDocument.dereferenceKey(didUrl, allowedPurposes)
    const publicJwk = getPublicJwkFromVerificationMethod(verificationMethod)
    const key = getDidDocumentKeyForVerificationMethod(verificationMethod, keys)
    publicJwk.keyId = key?.kmsKeyId ?? publicJwk.legacyKeyId
    publicJwk.kmsBackend = key?.kmsBackend

    return {
      verificationMethod,
      publicJwk,
    }
  }

  public get supportedResolverMethods() {
    return this.didResolverService.supportedMethods
  }

  public get supportedRegistrarMethods() {
    return this.didRegistrarService.supportedMethods
  }
}
