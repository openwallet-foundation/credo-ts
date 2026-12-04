import type { AgentContext } from '../../../../agent'
import type { DidDocument } from '../../domain'
import type { DidResolver } from '../../domain/DidResolver'
import { DidRepository } from '../../repository'
import type { DidResolutionResult } from '../../types'

import { getNumAlgoFromPeerDid, isValidPeerDid, PeerDidNumAlgo } from './didPeer'
import { PeerDidResolutionError } from './PeerDidResolutionError'
import { didToNumAlgo0DidDocument } from './peerDidNumAlgo0'
import { didToNumAlgo2DidDocument } from './peerDidNumAlgo2'
import { didToNumAlgo4DidDocument, isShortFormDidPeer4 } from './peerDidNumAlgo4'

export class PeerDidResolver implements DidResolver {
  public readonly supportedMethods = ['peer']

  /**
   * No remote resolving done, did document is fetched from storage. To not pollute the cache we don't allow caching
   */
  public readonly allowsCaching = false

  /**
   * Did peer records are often server from local did doucment, but it's easier to handle it in
   * the peer did resolver.
   */
  public readonly allowsLocalDidRecord = false

  public async resolve(agentContext: AgentContext, did: string): Promise<DidResolutionResult> {
    const didDocumentMetadata = {}

    try {
      const didDocument = await this.resolveDidDocument(agentContext, did)

      return {
        didDocument,
        didDocumentMetadata,
        didResolutionMetadata: { contentType: 'application/did+ld+json' },
      }
    } catch (error) {
      const code = error instanceof PeerDidResolutionError ? error.code : 'internalError'
      // A peer can send a DID that is malformed or that we have not stored, which is no fault of this agent
      const log =
        code === 'notFound'
          ? agentContext.config.logger.debug
          : code === 'internalError'
            ? agentContext.config.logger.error
            : agentContext.config.logger.warn
      log.call(agentContext.config.logger, `Error resolving did '${did}'`, { error })

      return {
        didDocument: null,
        didDocumentMetadata,
        didResolutionMetadata: {
          error: code,
          message: `resolver_error: Unable to resolve did '${did}': ${error}`,
        },
      }
    }
  }

  private async resolveDidDocument(agentContext: AgentContext, did: string): Promise<DidDocument> {
    const didRepository = agentContext.dependencyManager.resolve(DidRepository)

    if (!isValidPeerDid(did)) {
      throw new PeerDidResolutionError(`did ${did} is not a valid peer did`, 'invalidDid')
    }

    const numAlgo = getNumAlgoFromPeerDid(did)

    // For method 0, generate from did
    if (numAlgo === PeerDidNumAlgo.InceptionKeyWithoutDoc) {
      return decodeDid(did, didToNumAlgo0DidDocument)
    }

    // For Method 1, retrieve from storage
    if (numAlgo === PeerDidNumAlgo.GenesisDoc) {
      // We can have multiple did document records stored for a single did (one created and one received). In this case it
      // doesn't matter which one we use, and they should be identical. So we just take the first one.
      const [didDocumentRecord] = await didRepository.findAllByDid(agentContext, did)

      if (!didDocumentRecord) {
        throw new PeerDidResolutionError(`No did record found for peer did ${did}.`, 'notFound')
      }

      if (!didDocumentRecord.didDocument) {
        throw new PeerDidResolutionError(
          `Found did record for method 1 peer did (${did}), but no did document.`,
          'notFound'
        )
      }

      return didDocumentRecord.didDocument
    }

    // For Method 2, generate from did
    if (numAlgo === PeerDidNumAlgo.MultipleInceptionKeyWithoutDoc) {
      return decodeDid(did, didToNumAlgo2DidDocument)
    }

    // For Method 4, a short form resolves only from its long form, which must have been stored beforehand
    // https://identity.foundation/peer-did-method-spec/#short-form
    if (numAlgo === PeerDidNumAlgo.ShortFormAndLongForm) {
      if (!isShortFormDidPeer4(did)) return didToNumAlgo4DidDocument(did)

      // A short form is only a tag of the record of its long form, and one tag is faster to query than `$or`. A record
      // keyed by a short form has no long form to decode, so it never resolved, also when `did` was queried too.
      const [didRecord] = await didRepository.findByQuery(agentContext, { alternativeDids: [did] }, { limit: 1 })

      if (!didRecord) {
        throw new PeerDidResolutionError(`No did record found for peer did ${did}.`, 'notFound')
      }
      return didToNumAlgo4DidDocument(didRecord.did, did)
    }

    throw new PeerDidResolutionError(`did ${did} has an unsupported peer did numalgo ${numAlgo}`, 'invalidDid')
  }
}

/** Decode a peer did that holds its document, where any failure means the did is invalid */
function decodeDid(did: string, decode: (did: string) => DidDocument): DidDocument {
  try {
    return decode(did)
  } catch (error) {
    throw new PeerDidResolutionError(`did ${did} is not a valid peer did: ${error}`, 'invalidDid', {
      cause: error instanceof Error ? error : undefined,
    })
  }
}
