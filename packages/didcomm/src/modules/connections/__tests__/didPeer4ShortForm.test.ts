import {
  type AgentContext,
  createPeerDidDocumentFromServices,
  getAlternativeDidsForNumAlgo4Did,
  Kms,
  PeerDidNumAlgo,
  type PeerDidNumAlgo4CreateOptions,
} from '@credo-ts/core'
import { Agent } from '../../../../../core/src/agent/Agent'
import { getAgentOptions } from '../../../../../core/tests/helpers'
import { type DidCommV2EncryptedMessage, DidCommV2KeyResolver } from '../../../v2'
import { DidCommDidExchangeRole, DidCommDidExchangeState } from '../models'
import { DidCommConnectionRecord } from '../repository'
import { DidCommConnectionMetadataKeys } from '../repository/DidCommConnectionMetadataTypes'
import { getDidPeer4Addressing, updateDidPeer4ShortFormState } from '../services/didPeer4ShortForm'

const shortDid = (character: string) => `did:peer:4z${character.repeat(46)}`
const longDid = (character: string) => `${shortDid(character)}:z${character.repeat(20)}`

// The DID of the peer is in the state already, so the storage is not used
const agentContext = {} as AgentContext

const createConnection = (state: { theirDid?: string; ourDid?: string } = { theirDid: longDid('b') }) => {
  const connection = new DidCommConnectionRecord({
    did: longDid('a'),
    theirDid: longDid('b'),
    role: DidCommDidExchangeRole.Responder,
    state: DidCommDidExchangeState.Completed,
  })
  connection.metadata.set(DidCommConnectionMetadataKeys.DidPeer4ShortForm, state)
  return connection
}

describe('did:peer:4 short form state', () => {
  const step1 = { to: [longDid('b'), shortDid('b')] }
  const step2 = { ourDid: shortDid('a'), theirDid: shortDid('b'), to: [shortDid('b')] }

  test('the short form of the peer is a second entry of `to` after its DID is stored', () => {
    expect(getDidPeer4Addressing(createConnection({}))).toEqual({})
    expect(getDidPeer4Addressing(createConnection())).toEqual(step1)
  })

  test('the short form of our DID in `to` enables the short form for each field', async () => {
    for (const wireTo of [[shortDid('a')], [longDid('a'), shortDid('a')]]) {
      const connection = createConnection()

      expect(await updateDidPeer4ShortFormState(agentContext, connection, wireTo)).toBe(true)
      expect(getDidPeer4Addressing(connection)).toEqual(step2)
      // No change the second time, so the caller does not store the connection again
      expect(await updateDidPeer4ShortFormState(agentContext, connection, wireTo)).toBe(false)
    }
  })

  test.each([
    { name: 'no `to`', wireTo: undefined },
    { name: 'only the long form of our DID', wireTo: [longDid('a')] },
    { name: 'the short form of an earlier DID of ours', wireTo: [shortDid('c')] },
  ])('a message with $name is not an acknowledgement', async ({ wireTo }) => {
    const connection = createConnection()

    expect(await updateDidPeer4ShortFormState(agentContext, connection, wireTo)).toBe(false)
    expect(getDidPeer4Addressing(connection)).toEqual(step1)
  })

  test('a message that names our DID by only the long form takes the acknowledgement back', async () => {
    const connection = createConnection({ theirDid: longDid('b'), ourDid: longDid('a') })

    // No `to`, or the long form of an earlier DID of ours, tells nothing about our current DID
    expect(await updateDidPeer4ShortFormState(agentContext, connection, undefined)).toBe(false)
    expect(await updateDidPeer4ShortFormState(agentContext, connection, [longDid('c')])).toBe(false)
    expect(getDidPeer4Addressing(connection)).toEqual(step2)

    expect(await updateDidPeer4ShortFormState(agentContext, connection, [longDid('a')])).toBe(true)
    expect(getDidPeer4Addressing(connection)).toEqual(step1)

    // The peer stores our DID again and acknowledges it
    expect(await updateDidPeer4ShortFormState(agentContext, connection, [longDid('a'), shortDid('a')])).toBe(true)
    expect(getDidPeer4Addressing(connection)).toEqual(step2)
  })

  test('a rotation of one of the DIDs makes the state stale', () => {
    const connection = createConnection({ theirDid: longDid('b'), ourDid: longDid('a') })
    expect(getDidPeer4Addressing(connection)).toEqual(step2)

    connection.did = longDid('c')
    expect(getDidPeer4Addressing(connection)).toEqual(step1)

    connection.theirDid = longDid('d')
    expect(getDidPeer4Addressing(connection)).toEqual({})
  })

  test('a peer DID that is not a long form did:peer:4 has no state', async () => {
    const connection = createConnection({})
    connection.theirDid = 'did:web:example.com'

    expect(await updateDidPeer4ShortFormState(agentContext, connection, [shortDid('a')])).toBe(false)
    expect(getDidPeer4Addressing(connection)).toEqual({})
  })
})

describe('did:peer:4 short form in DIDComm v2 key resolution', () => {
  const agent = new Agent(
    getAgentOptions('did:peer:4 short form', undefined, undefined, undefined, { requireDidcomm: true })
  )

  beforeAll(async () => {
    await agent.initialize()
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  const createPeerDid4 = async () => {
    const key = await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const { didDocument, keys } = createPeerDidDocumentFromServices(
      [
        {
          id: '#inline-0',
          serviceEndpoint: 'https://example.com',
          recipientKeys: [Kms.PublicJwk.fromPublicJwk(key.publicJwk) as Kms.PublicJwk<Kms.Ed25519PublicJwk>],
          routingKeys: [],
        },
      ],
      true
    )
    const { didState } = await agent.dids.create<PeerDidNumAlgo4CreateOptions>({
      method: 'peer',
      didDocument,
      options: { numAlgo: PeerDidNumAlgo.ShortFormAndLongForm, keys },
    })

    const longFormDid = didState.did as string
    const [shortFormDid] = getAlternativeDidsForNumAlgo4Did(longFormDid) ?? []
    return { longFormDid, shortFormDid }
  }

  const getKeyAgreementFragment = async (did: string) => {
    const [keyAgreement] = (await agent.dids.resolveDidDocument(did)).keyAgreement ?? []
    const keyAgreementId = typeof keyAgreement === 'string' ? keyAgreement : keyAgreement.id
    return keyAgreementId.slice(keyAgreementId.indexOf('#'))
  }

  test('a message to the short form of our did names the long form as its recipient did', async () => {
    const { longFormDid, shortFormDid } = await createPeerDid4()
    const fragment = await getKeyAgreementFragment(longFormDid)

    const resolved = await agent.context.resolve(DidCommV2KeyResolver).resolveRecipientKey(agent.context, {
      recipients: [{ header: { kid: `${shortFormDid}${fragment}` } }],
    } as DidCommV2EncryptedMessage)

    expect(resolved?.matchedKid).toBe(`${shortFormDid}${fragment}`)
    expect(resolved?.recipientDid).toBe(longFormDid)
  })

  test('a sender named by the short form of a stored did resolves to the long form', async () => {
    const { longFormDid, shortFormDid } = await createPeerDid4()
    const fragment = await getKeyAgreementFragment(longFormDid)
    const keyResolver = agent.context.resolve(DidCommV2KeyResolver)

    const sender = await keyResolver.resolveSender(agent.context, `${shortFormDid}${fragment}`)
    expect(sender?.did).toBe(longFormDid)
    expect(sender?.publicJwk.keyId).toBe(`${longFormDid}${fragment}`)

    expect(await keyResolver.toRecordFormDid(agent.context, shortFormDid)).toBe(longFormDid)
    // A short form without a stored long form stays as it is
    expect(await keyResolver.toRecordFormDid(agent.context, shortDid('c'))).toBe(shortDid('c'))
  })
})
