import type { AgentContext } from '@credo-ts/core'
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
