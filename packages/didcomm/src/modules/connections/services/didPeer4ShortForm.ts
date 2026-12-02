import {
  type AgentContext,
  areEquivalentDidPeer4Forms,
  DidDocumentRole,
  DidRecord,
  DidRepository,
  DidResolverService,
  getAlternativeDidsForPeerDid,
  getDidPeer4ShortFormForEquivalence,
  isShortFormDidPeer4,
  RecordDuplicateError,
  utils,
} from '@credo-ts/core'
import type { DidCommConnectionRecord } from '../repository'
import { DidCommConnectionMetadataKeys } from '../repository/DidCommConnectionMetadataTypes'

const RECEIVED_DID_RECORD_ID_NAMESPACE = 'a2f0c6f4-0f4c-4d5e-9d53-6a1c2d0f7b11'

/**
 * A did:peer:4 has a long form, which holds its document, and a short form, which is its hash. The long
 * form goes to the peer first. After the peer has stored it, the short form is enough:
 * https://identity.foundation/peer-did-method-spec/#generating-a-didpeer4
 *
 * A long form is about 1 kB and a DIDComm v2 message names the two DIDs of a connection several times,
 * so the short form makes a message several times smaller.
 *
 * The method does not say how an agent learns that the peer has stored its DID. A peer that cannot resolve
 * a short form drops the message, and the sender gets no error. That a message of the peer arrived is not
 * enough to know it:
 *
 * - A peer can read the long form and not keep it, or not support the short form at all.
 * - Messages cross. After a rotation, a message that the peer sent before can arrive when our DID is new.
 *
 * So the peer acknowledges our DID in the messages themselves, and each side changes in two steps:
 *
 * 1. We store the DID of the peer. From then on we can resolve its short form, and `to` gets the short
 *    form of the peer as a second entry. A peer that does not know the short form ignores that entry.
 * 2. The peer names our current DID by its short form in `to`. That is its acknowledgement: it has stored
 *    our DID and reads short forms. From then on `from`, `skid`, `kid` and `to` have only the short form.
 *
 * A peer can lose our DID after its acknowledgement, for example when it restores an earlier copy of its
 * storage. It then names our DID by only the long form again, and we go back to step 1.
 *
 * @returns the forms that a message for the peer of the connection uses. A field that is not there keeps
 * the form that the message has without this function.
 */
export function getDidPeer4Addressing(connection?: DidCommConnectionRecord): {
  /** Our DID, for `from` and `skid` */
  ourDid?: string
  /** The DID of the peer, for `kid` */
  theirDid?: string
  /** The DID of the peer, for `to` */
  to?: string[]
} {
  const state = connection?.metadata.get(DidCommConnectionMetadataKeys.DidPeer4ShortForm)
  const { did, theirDid } = connection ?? {}

  // A rotation of the DID of the peer or of our DID makes the state stale, until the two steps happen again
  const theirShortDid =
    theirDid && state?.theirDid === theirDid ? getDidPeer4ShortFormForEquivalence(theirDid) : undefined
  if (!theirDid || !theirShortDid || theirShortDid === theirDid) return {}

  const ourShortDid = did && state?.ourDid === did ? getDidPeer4ShortFormForEquivalence(did) : undefined
  // `to` MUST have the DID of each recipient kid, so the short form is a second entry while the kid is long
  if (!ourShortDid) return { to: [theirDid, theirShortDid] }

  return { ourDid: ourShortDid, theirDid: theirShortDid, to: [theirShortDid] }
}

/**
 * Update the short form state of a connection after an authenticated DIDComm v2 message of its peer.
 * The state names the DIDs that it is about, so it stops to apply when one of them rotates.
 *
 * @returns whether the metadata of the connection changed. The caller stores the connection.
 */
export async function updateDidPeer4ShortFormState(
  agentContext: AgentContext,
  connection: DidCommConnectionRecord,
  /** `to` of the message, as the peer wrote it */
  wireTo?: string[]
): Promise<boolean> {
  const { did, theirDid } = connection
  if (!theirDid || !getDidPeer4ShortFormForEquivalence(theirDid) || isShortFormDidPeer4(theirDid)) return false

  const state = connection.metadata.get(DidCommConnectionMetadataKeys.DidPeer4ShortForm) ?? {}
  const next = { ...state }

  if (state.theirDid !== theirDid) {
    await storeReceivedPeerDid(agentContext, theirDid)
    next.theirDid = theirDid
  }
  // The acknowledgement is the short form of our current DID in `to`. A message that the peer sent before a
  // rotation of our DID names the earlier DID, so it changes nothing.
  const forms = did ? (wireTo ?? []).filter((to) => areEquivalentDidPeer4Forms(to, did)) : []
  if (forms.some(isShortFormDidPeer4)) {
    next.ourDid = did
  } else if (forms.length > 0 && state.ourDid === did) {
    // Only the long form: the peer does not hold our DID now, and it drops a message with our short form.
    // A message that the peer sent before its acknowledgement has the same effect when it arrives late.
    // That costs only the long form until the next message of the peer.
    next.ourDid = undefined
  }

  if (next.theirDid === state.theirDid && next.ourDid === state.ourDid) return false

  connection.metadata.set(DidCommConnectionMetadataKeys.DidPeer4ShortForm, next)
  return true
}

/**
 * Store the long form did:peer:4 of a peer, so that its short form resolves. The record has an id that
 * follows from the DID, so two messages that arrive at the same time store one record.
 */
async function storeReceivedPeerDid(agentContext: AgentContext, did: string): Promise<void> {
  const didRepository = agentContext.dependencyManager.resolve(DidRepository)

  try {
    if (await didRepository.findReceivedDid(agentContext, did)) return
  } catch (error) {
    // More than one record is there already
    if (error instanceof RecordDuplicateError) return
    throw error
  }

  const didDocument = await agentContext.dependencyManager
    .resolve(DidResolverService)
    .resolveDidDocument(agentContext, did)

  try {
    await didRepository.save(
      agentContext,
      new DidRecord({
        id: utils.uuidFromName(did, RECEIVED_DID_RECORD_ID_NAMESPACE),
        did: didDocument.id,
        didDocument,
        role: DidDocumentRole.Received,
        tags: { alternativeDids: getAlternativeDidsForPeerDid(didDocument.id) },
      })
    )
  } catch (error) {
    if (!(error instanceof RecordDuplicateError)) throw error
  }
}
