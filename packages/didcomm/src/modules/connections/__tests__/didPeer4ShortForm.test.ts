import type { AgentContext } from '@credo-ts/core'
import { DidCommDidExchangeRole, DidCommDidExchangeState } from '../models'
import { DidCommConnectionRecord } from '../repository'
import { DidCommConnectionMetadataKeys } from '../repository/DidCommConnectionMetadataTypes'
import { getDidPeer4ShortFormUse, updateDidPeer4ShortFormState } from '../services/didPeer4ShortForm'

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
  test('the short form of the peer goes in `to` after its DID is stored', () => {
    expect(getDidPeer4ShortFormUse(createConnection({}))).toEqual({ to: false, keys: false })
    expect(getDidPeer4ShortFormUse(createConnection())).toEqual({ to: true, keys: false })
  })

  test('the acknowledgement of our DID in either form enables the short form for the keys', async () => {
    for (const acknowledgedDid of [shortDid('a'), longDid('a')]) {
      const connection = createConnection()

      expect(await updateDidPeer4ShortFormState(agentContext, connection, acknowledgedDid)).toBe(true)
      expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: true, keys: true })
      // No change the second time, so the caller does not store the connection again
      expect(await updateDidPeer4ShortFormState(agentContext, connection, acknowledgedDid)).toBe(false)
    }
  })

  test('a message without an acknowledgement changes nothing', async () => {
    const connection = createConnection()

    expect(await updateDidPeer4ShortFormState(agentContext, connection, undefined)).toBe(false)
    expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: true, keys: false })
  })

  test('the acknowledgement of an earlier DID of ours does not count for the current DID', async () => {
    const connection = createConnection()

    expect(await updateDidPeer4ShortFormState(agentContext, connection, shortDid('c'))).toBe(false)
    expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: true, keys: false })
  })

  test('a rotation of one of the DIDs makes the state stale', () => {
    const connection = createConnection({ theirDid: longDid('b'), ourDid: longDid('a') })
    expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: true, keys: true })

    connection.did = longDid('c')
    expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: true, keys: false })

    connection.theirDid = longDid('d')
    expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: false, keys: false })
  })

  test('a peer DID that is not a long form did:peer:4 has no state', async () => {
    const connection = createConnection({})
    connection.theirDid = 'did:web:example.com'

    expect(await updateDidPeer4ShortFormState(agentContext, connection, shortDid('a'))).toBe(false)
    expect(getDidPeer4ShortFormUse(connection)).toEqual({ to: false, keys: false })
  })
})
