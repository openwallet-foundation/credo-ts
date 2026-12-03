import {
  type BaseEvent,
  type DidDocumentKey,
  DidRepository,
  getDidPeer4ShortFormForEquivalence,
  isShortFormDidPeer4,
  JsonTransformer,
  Kms,
} from '@credo-ts/core'
import { first, firstValueFrom, timeout } from 'rxjs'
import type { MockInstance } from 'vitest'
import { Agent } from '../../../../../core/src/agent/Agent'
import {
  DidCommV1Service,
  DidDocument,
  DidDocumentBuilder,
  DidDocumentService,
  DidsModule,
  getEd25519VerificationKey2018,
  getX25519KeyAgreementKey2019,
  NewDidCommV2Service,
  NewDidCommV2ServiceEndpoint,
} from '../../../../../core/src/modules/dids'
import { isValidUuid, uuid } from '../../../../../core/src/utils/uuid'
import { type EventReplaySubject, setupEventReplaySubjects, setupSubjectTransports } from '../../../../../core/tests'
import {
  getAgentOptions,
  makeConnection,
  waitForBasicMessageSubject,
  waitForConnectionRecordSubject,
  waitForDidRotateSubject,
  waitForTrustPingReceivedEventSubject,
  waitForTrustPingResponseReceivedEventSubject,
} from '../../../../../core/tests/helpers'
import { DidCommMessageSender } from '../../../DidCommMessageSender'
import { DidCommEnvelopeRegistry } from '../../../envelope'
import { DidCommV2EnvelopeService, type DidCommV2PlaintextMessage } from '../../../v2'
import { DidCommBasicMessageEventTypes } from '../../basic-messages'
import {
  DidCommConnectionEventTypes,
  DidCommDidExchangeState,
  DidCommHandshakeProtocol,
  DidCommTrustPingEventTypes,
  DidCommTrustPingV2Message,
} from '../../connections'
import { InMemoryDidRegistry } from '../../connections/__tests__/InMemoryDidRegistry'
import { DidCommConnectionMetadataKeys } from '../../connections/repository/DidCommConnectionMetadataTypes'
import { DidCommConnectionService } from '../../connections/services/DidCommConnectionService'
import { DidCommOutOfBandService } from '../DidCommOutOfBandService'
import { type DidCommHandshakeReusedEvent, DidCommOutOfBandEventTypes, DidCommOutOfBandState } from '../domain'

const inMemoryDidsRegistry = new InMemoryDidRegistry()

const faberAgentOptions = getAgentOptions(
  'Faber Agent OOB Implicit',
  {
    endpoints: ['rxjs:faber'],
    didcommVersions: ['v1', 'v2'],
    connections: { autoAcceptConnections: true, autoCreateConnectionOnFirstMessage: true },
  },
  {},
  {
    dids: new DidsModule({
      resolvers: [inMemoryDidsRegistry],
      registrars: [inMemoryDidsRegistry],
    }),
  },
  { requireDidcomm: true }
)
const aliceAgentOptions = getAgentOptions(
  'Alice Agent OOB Implicit',
  {
    endpoints: ['rxjs:alice'],
    didcommVersions: ['v1', 'v2'],
  },
  {},
  {
    dids: new DidsModule({
      resolvers: [inMemoryDidsRegistry],
      registrars: [inMemoryDidsRegistry],
    }),
  },
  { requireDidcomm: true }
)

describe('out of band implicit', () => {
  let faberAgent: Agent<typeof faberAgentOptions.modules>
  let aliceAgent: Agent<typeof aliceAgentOptions.modules>
  let faberReplay: EventReplaySubject
  let faberMessageReplay: EventReplaySubject

  beforeAll(async () => {
    faberAgent = new Agent(faberAgentOptions)
    aliceAgent = new Agent(aliceAgentOptions)

    setupSubjectTransports([faberAgent, aliceAgent])
    await faberAgent.initialize()
    await aliceAgent.initialize()

    ;[faberReplay] = setupEventReplaySubjects([faberAgent], [DidCommConnectionEventTypes.DidCommConnectionStateChanged])
    ;[faberMessageReplay] = setupEventReplaySubjects(
      [faberAgent],
      [
        DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged,
        DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged,
      ]
    )
  })

  afterAll(async () => {
    await faberAgent.shutdown()
    await aliceAgent.shutdown()
  })

  const waitForReuse = (outOfBandId: string) =>
    firstValueFrom(
      faberAgent.events.observable<DidCommHandshakeReusedEvent>(DidCommOutOfBandEventTypes.HandshakeReused).pipe(
        first((event) => event.payload.outOfBandRecord.id === outOfBandId),
        timeout(10000)
      )
    )

  afterEach(async () => {
    const connections = await faberAgent.didcomm.connections.getAll()
    for (const connection of connections) {
      await faberAgent.didcomm.connections.deleteById(connection.id)
    }

    vi.resetAllMocks()
  })

  test('v2 implicit invitation: completed connection without DID Exchange handshake', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')

    const { connectionRecord: aliceFaberConnection, outOfBandRecord } =
      await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: inMemoryDid,
        didCommVersion: 'v2',
        alias: 'Faber public',
        label: 'Custom Alice',
      })

    expect(aliceFaberConnection).toBeDefined()
    expect(aliceFaberConnection?.state).toBe(DidCommDidExchangeState.Completed)
    expect(aliceFaberConnection?.didcommVersion).toBe('v2')
    expect(aliceFaberConnection?.invitationDid).toBe(inMemoryDid)
    expect(outOfBandRecord.outOfBandInvitation.v2Invitation?.from).toBe(inMemoryDid)
    expect(outOfBandRecord.outOfBandInvitation.v2Invitation?.body?.accept).toEqual(['didcomm/v2'])
  })

  test('v2 implicit invitation: first message has no pthid', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')

    const { connectionRecord } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v2',
      label: 'Alice',
    })
    if (!connectionRecord) throw new Error('Expected connectionRecord to be defined')

    const ping = await aliceAgent.didcomm.connections.sendPing(connectionRecord.id, { responseRequested: false })
    expect(ping.thread?.parentThreadId).toBeUndefined()
  })

  test('v2 implicit invitation: first messages that arrive at the same time create one connection', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v2',
      label: 'alice',
    })
    if (!aliceFaberConnection) throw new Error('Expected a connection')
    const peerDidsBefore = await faberAgent.dids.getCreatedDids({ method: 'peer' })

    await Promise.all([
      aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'first'),
      aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'second'),
    ])
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'first' })
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'second' })

    const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: aliceFaberConnection.did })
    expect(faberConnections).toHaveLength(1)
    expect(isValidUuid(faberConnections[0].id)).toBe(true)
    expect(faberConnections[0].did).not.toBe(inMemoryDid)
    expect(
      await faberAgent.didcomm.basicMessages.findAllByQuery({ connectionId: faberConnections[0].id })
    ).toHaveLength(2)
    expect(await faberAgent.dids.getCreatedDids({ method: 'peer' })).toHaveLength(peerDidsBefore.length + 1)
  })

  test('v2 implicit invitation: first messages that use both did:peer:4 forms create one connection', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v2',
      label: 'alice',
    })
    const aliceShortDid = aliceFaberConnection?.did && getDidPeer4ShortFormForEquivalence(aliceFaberConnection.did)
    if (!aliceFaberConnection || !aliceShortDid) throw new Error('Expected a did:peer:4 connection')

    const envelope = faberAgent.dependencyManager.resolve(DidCommEnvelopeRegistry).getEnvelopeForDidCommVersion('v2')
    const unpack = envelope.unpack.bind(envelope)
    let unpacked = 0
    const spy = vi.spyOn(envelope, 'unpack').mockImplementation(async (context, message) => {
      const decrypted = await unpack(context, message)
      return ++unpacked === 2 ? { ...decrypted, authenticatedSenderDid: aliceShortDid } : decrypted
    })

    try {
      await Promise.all([
        aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'mixed forms 1'),
        aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'mixed forms 2'),
      ])
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'mixed forms 1' })
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'mixed forms 2' })
    } finally {
      spy.mockRestore()
    }

    const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: inMemoryDid })
    expect(faberConnections).toHaveLength(1)
    expect(
      await faberAgent.didcomm.basicMessages.findAllByQuery({ connectionId: faberConnections[0].id })
    ).toHaveLength(2)
  })

  test('v2 connection: the agents name each did:peer:4 by its short form after each one acknowledged the DID of the other', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const [aliceMessageReplay] = setupEventReplaySubjects(
      [aliceAgent],
      [DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged]
    )
    const aliceSent = captureAuthcryptMessages(aliceAgent)
    const faberSent = captureAuthcryptMessages(faberAgent)

    try {
      const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: publicDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!aliceFaberConnection) throw new Error('Expected a connection')

      // The inviter stores the DID of the invitee, so it adds the short form of the invitee to `to`
      await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'short form first')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'short form first' })
      const [faberAliceConnection] = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: publicDid })
      await faberAgent.didcomm.basicMessages.sendMessage(faberAliceConnection.id, 'short form second')
      await waitForBasicMessageSubject(aliceMessageReplay, { content: 'short form second' })
      expect(aliceSent.messages[0].forms).toEqual({ from: 'long', to: 'other', skid: 'long', kid: 'other' })
      expect(faberSent.messages[0].forms).toEqual({ from: 'long', to: 'long+short', skid: 'long', kid: 'long' })

      // The invitee saw its short form, so the inviter has stored its DID. From here on all DIDs are short
      await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'short form third')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'short form third' })
      await faberAgent.didcomm.basicMessages.sendMessage(faberAliceConnection.id, 'short form fourth')
      await waitForBasicMessageSubject(aliceMessageReplay, { content: 'short form fourth' })
      const allShort = { from: 'short', to: 'short', skid: 'short', kid: 'short' }
      expect(aliceSent.messages[1].forms).toEqual(allShort)
      expect(faberSent.messages[1].forms).toEqual(allShort)
      expect(faberSent.messages[1].size).toBeLessThan(faberSent.messages[0].size / 2)

      // The records keep the long form, so the lookups of a connection by its DIDs do not change
      const storedAliceConnection = await aliceAgent.didcomm.connections.getById(aliceFaberConnection.id)
      const storedFaberConnection = await faberAgent.didcomm.connections.getById(faberAliceConnection.id)
      expect(storedAliceConnection.theirDid).toBe(storedFaberConnection.did)
      expect(storedFaberConnection.theirDid).toBe(storedAliceConnection.did)
      expect(isShortFormDidPeer4(storedAliceConnection.theirDid ?? '')).toBe(false)
      expect(await faberAgent.didcomm.connections.getAll()).toHaveLength(1)
    } finally {
      aliceSent.restore()
      faberSent.restore()
    }
  })

  test('v2 connection: a peer that lost our did:peer:4 gets the long form again, and then the short form', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const [aliceMessageReplay] = setupEventReplaySubjects(
      [aliceAgent],
      [DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged]
    )
    const aliceSent = captureAuthcryptMessages(aliceAgent)
    const faberSent = captureAuthcryptMessages(faberAgent)
    const aliceSends = async (connectionId: string, content: string) => {
      await aliceAgent.didcomm.basicMessages.sendMessage(connectionId, content)
      await waitForBasicMessageSubject(faberMessageReplay, { content })
    }
    const faberSends = async (connectionId: string, content: string) => {
      await faberAgent.didcomm.basicMessages.sendMessage(connectionId, content)
      await waitForBasicMessageSubject(aliceMessageReplay, { content })
    }
    const allLong = { from: 'long', to: 'long', skid: 'long', kid: 'long' }
    const allShort = { from: 'short', to: 'short', skid: 'short', kid: 'short' }

    try {
      const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: publicDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!aliceFaberConnection) throw new Error('Expected a connection')

      await aliceSends(aliceFaberConnection.id, 'lost DID first')
      const [faberAliceConnection] = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: publicDid })
      await faberSends(faberAliceConnection.id, 'lost DID second')
      await aliceSends(aliceFaberConnection.id, 'lost DID third')
      await faberSends(faberAliceConnection.id, 'lost DID fourth')
      expect(aliceSent.messages.at(-1)?.forms).toEqual(allShort)
      expect(faberSent.messages.at(-1)?.forms).toEqual(allShort)

      // The inviter goes back to a storage that has the connection, but not the DID of the invitee
      const didRepository = faberAgent.dependencyManager.resolve(DidRepository)
      const connectionService = faberAgent.dependencyManager.resolve(DidCommConnectionService)
      const faberConnection = await faberAgent.didcomm.connections.getById(faberAliceConnection.id)
      const aliceDidRecord = await didRepository.findReceivedDid(faberAgent.context, faberConnection.theirDid as string)
      if (!aliceDidRecord) throw new Error('Expected the stored DID of the invitee')
      await didRepository.delete(faberAgent.context, aliceDidRecord)
      faberConnection.metadata.delete(DidCommConnectionMetadataKeys.DidPeer4ShortForm)
      await connectionService.update(faberAgent.context, faberConnection)

      // Its next message names the invitee by only the long form, so the invitee goes back to the long form
      await faberSends(faberAliceConnection.id, 'lost DID fifth')
      expect(faberSent.messages.at(-1)?.forms).toEqual(allLong)
      await aliceSends(aliceFaberConnection.id, 'lost DID sixth')
      expect(aliceSent.messages.at(-1)?.forms).toEqual({ ...allLong, to: 'long+short' })

      // The inviter has stored the DID again and the invitee had acknowledged the DID of the inviter
      await faberSends(faberAliceConnection.id, 'lost DID seventh')
      expect(faberSent.messages.at(-1)?.forms).toEqual(allShort)
      await aliceSends(aliceFaberConnection.id, 'lost DID eighth')
      expect(aliceSent.messages.at(-1)?.forms).toEqual(allShort)
    } finally {
      aliceSent.restore()
      faberSent.restore()
    }
  })

  test('v2 connection: a peer that does not acknowledge our DID gets the long form in from, skid and kid', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const [aliceMessageReplay] = setupEventReplaySubjects(
      [aliceAgent],
      [DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged]
    )
    // The inviter sends as an agent that does not support the short form, or has not stored our DID: it packs with no short form state
    const faberEnvelope = faberAgent.dependencyManager
      .resolve(DidCommEnvelopeRegistry)
      .getEnvelopeForDidCommVersion('v2')
    const pack = faberEnvelope.pack.bind(faberEnvelope)
    const packSpy = vi.spyOn(faberEnvelope, 'pack').mockImplementation((agentContext, message, keys, options) => {
      const connection = options?.connection?.clone()
      connection?.metadata.delete(DidCommConnectionMetadataKeys.DidPeer4ShortForm)
      return pack(agentContext, message, keys, { ...options, connection })
    })
    const aliceSent = captureAuthcryptMessages(aliceAgent)
    const faberSent = captureAuthcryptMessages(faberAgent)

    try {
      const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: publicDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!aliceFaberConnection) throw new Error('Expected a connection')

      await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'to a peer without the short form')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'to a peer without the short form' })
      const [faberAliceConnection] = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: publicDid })
      for (const content of ['second', 'third']) {
        await faberAgent.didcomm.basicMessages.sendMessage(faberAliceConnection.id, `${content} from faber`)
        await waitForBasicMessageSubject(aliceMessageReplay, { content: `${content} from faber` })
        await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, `${content} from alice`)
        await waitForBasicMessageSubject(faberMessageReplay, { content: `${content} from alice` })
      }

      const allLong = { from: 'long', to: 'long', skid: 'long', kid: 'long' }
      expect(faberSent.messages.map(({ forms }) => forms)).toEqual([allLong, allLong])
      // The invitee has stored the DID of the inviter, so only `to` gets the short form, as a second entry
      expect(aliceSent.messages.at(-1)?.forms).toEqual({ ...allLong, to: 'long+short' })
    } finally {
      packSpy.mockRestore()
      aliceSent.restore()
      faberSent.restore()
    }
  })

  test('v2 implicit invitation: a peer reusing its DID after hanging up gets one new connection', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const { connectionRecord: firstConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v2',
      label: 'alice',
    })
    if (!firstConnection?.did) throw new Error('Expected a connection')

    await aliceAgent.didcomm.basicMessages.sendMessage(firstConnection.id, 'before hangup')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'before hangup' })
    const [oldFaberConnection] = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: firstConnection.did })

    const [faberRotateReplay] = setupEventReplaySubjects(
      [faberAgent],
      [DidCommConnectionEventTypes.DidCommConnectionDidRotated]
    )
    await aliceAgent.didcomm.connections.hangup({ connectionId: firstConnection.id })
    await waitForDidRotateSubject(faberRotateReplay, {})

    const { connectionRecord: secondConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v2',
      label: 'alice',
      ourDid: firstConnection.did,
    })
    if (!secondConnection) throw new Error('Expected a connection')

    await Promise.all([
      aliceAgent.didcomm.basicMessages.sendMessage(secondConnection.id, 'after hangup 1'),
      aliceAgent.didcomm.basicMessages.sendMessage(secondConnection.id, 'after hangup 2'),
    ])
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'after hangup 1' })
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'after hangup 2' })

    const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: firstConnection.did })
    expect(faberConnections).toHaveLength(1)
    expect(faberConnections[0].id).not.toBe(oldFaberConnection.id)
    expect(
      await faberAgent.didcomm.basicMessages.findAllByQuery({ connectionId: faberConnections[0].id })
    ).toHaveLength(2)
  })

  test('v2 implicit invitation: a peer that rotated off its public DID and lost its state gets a new connection', async () => {
    const faberDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const aliceDid = await createInMemoryDid(aliceAgent, 'rxjs:alice', { withKeyAgreement: true })
    const { connectionRecord: firstConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: faberDid,
      didCommVersion: 'v2',
      label: 'alice',
      ourDid: aliceDid,
    })
    if (!firstConnection) throw new Error('Expected a connection')

    await aliceAgent.didcomm.basicMessages.sendMessage(firstConnection.id, 'before restart')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'before restart' })

    const [faberRotateReplay] = setupEventReplaySubjects(
      [faberAgent],
      [DidCommConnectionEventTypes.DidCommConnectionDidRotated]
    )
    await aliceAgent.didcomm.connections.rotate({ connectionId: firstConnection.id })
    await waitForDidRotateSubject(faberRotateReplay, {})
    const [oldFaberConnection] = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: faberDid })
    expect(oldFaberConnection.did).not.toBe(faberDid)
    expect(oldFaberConnection.previousTheirDids).toEqual([aliceDid])

    await aliceAgent.didcomm.connections.deleteById(firstConnection.id)
    const { connectionRecord: secondConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: faberDid,
      didCommVersion: 'v2',
      label: 'alice',
      ourDid: aliceDid,
    })
    if (!secondConnection) throw new Error('Expected a connection')

    await Promise.all([
      aliceAgent.didcomm.basicMessages.sendMessage(secondConnection.id, 'after restart 1'),
      aliceAgent.didcomm.basicMessages.sendMessage(secondConnection.id, 'after restart 2'),
    ])
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'after restart 1' })
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'after restart 2' })

    const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: aliceDid })
    expect(faberConnections).toHaveLength(1)
    expect(
      await faberAgent.didcomm.basicMessages.findAllByQuery({ connectionId: faberConnections[0].id })
    ).toHaveLength(2)
    expect(await faberAgent.didcomm.connections.getById(oldFaberConnection.id)).toMatchObject({
      state: DidCommDidExchangeState.Completed,
      theirDid: oldFaberConnection.theirDid,
    })
  })

  test('v2: dialing with ourDid a peer that already opened a connection to that DID reuses the connection', async () => {
    const faberDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const aliceDid = await createInMemoryDid(aliceAgent, 'rxjs:alice', { withKeyAgreement: true })
    const { connectionRecord: aliceConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: faberDid,
      didCommVersion: 'v2',
      label: 'alice',
      ourDid: aliceDid,
    })
    if (!aliceConnection) throw new Error('Expected a connection')

    await aliceAgent.didcomm.basicMessages.sendMessage(aliceConnection.id, 'opens the first-message connection')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'opens the first-message connection' })
    const [faberConnection] = await faberAgent.didcomm.connections.getAll()

    const { connectionRecord: faberDial } = await faberAgent.didcomm.oob.receiveImplicitInvitation({
      did: aliceDid,
      didCommVersion: 'v2',
      label: 'faber',
      ourDid: faberDid,
    })
    expect(faberDial?.id).toBe(faberConnection.id)

    await aliceAgent.didcomm.basicMessages.sendMessage(aliceConnection.id, 'after the dial')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'after the dial' })

    expect(await faberAgent.didcomm.connections.getAll()).toHaveLength(1)
    expect(await faberAgent.didcomm.basicMessages.findAllByQuery({ connectionId: faberConnection.id })).toHaveLength(2)
  })

  test('v2 implicit invitation to an alias of the inviter DID: the invitee follows the rotation away from the inviter DID', async () => {
    const aliasDid = `did:inmemory:${uuid()}`
    const faberDid = await createInMemoryDid(faberAgent, 'rxjs:faber', {
      withKeyAgreement: true,
      alsoKnownAs: [aliasDid],
    })
    // The resolver rejects a document whose id differs from the DID, so the alias document points back through alsoKnownAs
    const faberDidDocument = await faberAgent.dids.resolveDidDocument(faberDid)
    const resolveAlias = resolveAliasTo(
      aliasDid,
      new DidDocument({ ...faberDidDocument, id: aliasDid, alsoKnownAs: [faberDid] })
    )
    const [aliceMessageReplay] = setupEventReplaySubjects(
      [aliceAgent],
      [DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged]
    )

    try {
      const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: aliasDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!aliceFaberConnection) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'to the alias')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'to the alias' })
      const [faberAliceConnection] = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: faberDid })

      await faberAgent.didcomm.basicMessages.sendMessage(faberAliceConnection.id, 'from the rotated DID')
      await waitForBasicMessageSubject(aliceMessageReplay, { content: 'from the rotated DID' })

      expect(await aliceAgent.didcomm.connections.getById(aliceFaberConnection.id)).toMatchObject({
        theirDid: faberAliceConnection.did,
        previousTheirDids: [aliasDid, faberDid],
      })
    } finally {
      resolveAlias.mockRestore()
    }
  })

  test('v2 implicit invitation to an alternative DID with key ids of its own: the inviter finds its key', async () => {
    const aliasDid = `did:inmemory:${uuid()}`
    const faberDid = await createInMemoryDid(faberAgent, 'rxjs:faber', {
      withKeyAgreement: true,
      alsoKnownAs: [aliasDid],
    })
    // A did:webvh publishes its parallel did:web document in this way: each id names the did:web DID
    const faberDidDocument = await faberAgent.dids.resolveDidDocument(faberDid)
    const aliasDidDocument = JsonTransformer.fromJSON(
      {
        ...JSON.parse(JSON.stringify(faberDidDocument.toJSON()).replaceAll(faberDid, aliasDid)),
        alsoKnownAs: [faberDid],
      },
      DidDocument
    )
    const resolveAlias = resolveAliasTo(aliasDid, aliasDidDocument)
    const didRepository = faberAgent.dependencyManager.resolve(DidRepository)
    const faberDidRecord = await didRepository.findCreatedDid(faberAgent.context, faberDid)
    if (!faberDidRecord) throw new Error('Expected a DID record')
    faberDidRecord.setTag('alternativeDids', [aliasDid])
    await didRepository.update(faberAgent.context, faberDidRecord)
    const [aliceMessageReplay] = setupEventReplaySubjects(
      [aliceAgent],
      [DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged]
    )

    try {
      const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: aliasDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!aliceFaberConnection) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'to the alternative DID')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'to the alternative DID' })
      const [faberAliceConnection] = await faberAgent.didcomm.connections.findAllByQuery({
        theirDid: aliceFaberConnection.did,
      })

      await faberAgent.didcomm.basicMessages.sendMessage(faberAliceConnection.id, 'from the inviter')
      await waitForBasicMessageSubject(aliceMessageReplay, { content: 'from the inviter' })

      // The inviter moved to a DID for this connection, and the from_prior of its answer names the alternative DID
      expect(faberAliceConnection.previousDids).toEqual([aliasDid])
      expect(await aliceAgent.didcomm.connections.getById(aliceFaberConnection.id)).toMatchObject({
        theirDid: faberAliceConnection.did,
        previousTheirDids: [aliasDid],
      })
    } finally {
      resolveAlias.mockRestore()
    }
  })

  test('v2 implicit invitation to a DID that does not point back to the inviter DID: the invitee finds no connection for the rotated inviter', async () => {
    const aliasDid = `did:inmemory:${uuid()}`
    const faberDid = await createInMemoryDid(faberAgent, 'rxjs:faber', {
      withKeyAgreement: true,
      alsoKnownAs: [aliasDid],
    })
    const faberDidDocument = await faberAgent.dids.resolveDidDocument(faberDid)
    const resolveAlias = resolveAliasTo(
      aliasDid,
      new DidDocument({ ...faberDidDocument, id: aliasDid, alsoKnownAs: undefined })
    )

    try {
      const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: aliasDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!aliceFaberConnection) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'to the unverified alias')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'to the unverified alias' })
      const [faberAliceConnection] = await faberAgent.didcomm.connections.findAllByQuery({ invitationDid: faberDid })

      const receiveError = firstValueFrom(
        aliceAgent.events.observable<BaseEvent & { payload: Error }>('AgentReceiveMessageError').pipe(timeout(10000))
      )
      await faberAgent.didcomm.basicMessages.sendMessage(faberAliceConnection.id, 'from the rotated DID')
      expect((await receiveError).payload.message).toMatch(/No connection associated with incoming message/)

      expect(await aliceAgent.didcomm.connections.getById(aliceFaberConnection.id)).toMatchObject({
        theirDid: aliasDid,
        previousTheirDids: [],
      })
    } finally {
      resolveAlias.mockRestore()
    }
  })

  test('v2 single-use invitation: a first message racing the one that used up the invitation gets its connection', async () => {
    const outOfBandRecord = await faberAgent.didcomm.oob.createInvitation({
      didCommVersion: 'v2',
      multiUseInvitation: false,
    })
    const { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
      outOfBandRecord.outOfBandInvitation,
      { label: 'alice' }
    )
    if (!aliceFaberConnection) throw new Error('Expected a connection')

    // Both messages pass the connection lookup before either creates the connection, and the second one only
    // looks for the invitation after the first has marked it Done
    const outOfBandService = faberAgent.dependencyManager.resolve(DidCommOutOfBandService)
    const findCreatedByRecipientDid = outOfBandService.findCreatedByRecipientDid.bind(outOfBandService)
    let secondLookupStarted: () => void = () => {}
    const secondLookup = new Promise<void>((resolve) => {
      secondLookupStarted = resolve
    })
    let lookups = 0
    const spy = vi.spyOn(outOfBandService, 'findCreatedByRecipientDid').mockImplementation(async (...args) => {
      lookups++
      if (lookups === 1) {
        await secondLookup
      } else {
        secondLookupStarted()
        while ((await faberAgent.didcomm.oob.getById(outOfBandRecord.id)).state !== DidCommOutOfBandState.Done) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      }
      return findCreatedByRecipientDid(...args)
    })

    try {
      await Promise.all([
        aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'single use 1'),
        aliceAgent.didcomm.basicMessages.sendMessage(aliceFaberConnection.id, 'single use 2'),
      ])
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'single use 1' })
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'single use 2' })
    } finally {
      spy.mockRestore()
    }

    const faberConnections = await faberAgent.didcomm.connections.findAllByOutOfBandId(outOfBandRecord.id)
    expect(faberConnections).toHaveLength(1)
    expect(
      await faberAgent.didcomm.basicMessages.findAllByQuery({ connectionId: faberConnections[0].id })
    ).toHaveLength(2)
  })

  test('v2 invitations under one DID: a first message binds to the invitation its pthid names', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const older = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
    const newer = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })

    const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(older.outOfBandInvitation, {
      label: 'alice',
    })
    if (!connectionRecord) throw new Error('Expected a connection')
    await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, 'accepts the older invitation')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'accepts the older invitation' })

    expect(await faberAgent.didcomm.connections.findAllByOutOfBandId(older.id)).toHaveLength(1)
    expect((await faberAgent.didcomm.oob.getById(older.id)).state).toBe(DidCommOutOfBandState.Done)
    expect((await faberAgent.didcomm.oob.getById(newer.id)).state).toBe(DidCommOutOfBandState.AwaitResponse)
  })

  test('v2 invitations under one DID: a first message naming a used invitation gets a connection without one', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const used = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
    const live = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
    const { connectionRecord: usedConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
      used.outOfBandInvitation,
      { label: 'alice' }
    )
    if (!usedConnection) throw new Error('Expected a connection')
    await aliceAgent.didcomm.basicMessages.sendMessage(usedConnection.id, 'uses the invitation')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'uses the invitation' })

    const { connectionRecord: implicitConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: publicDid,
      didCommVersion: 'v2',
      label: 'alice',
    })
    if (!implicitConnection) throw new Error('Expected a connection')
    const warn = vi.spyOn(faberAgent.config.logger, 'warn')
    try {
      await aliceAgent.didcomm.basicMessages.sendMessage(
        implicitConnection.id,
        'names the used invitation',
        used.outOfBandInvitation.id
      )
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'names the used invitation' })
      expect(warn).toHaveBeenCalledWith(expect.any(String), {
        pthid: used.outOfBandInvitation.id,
        senderDid: implicitConnection.did,
      })
    } finally {
      warn.mockRestore()
    }

    const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: implicitConnection.did })
    expect(faberConnections).toHaveLength(1)
    expect(faberConnections[0].outOfBandId).toBeUndefined()
    expect((await faberAgent.didcomm.oob.getById(used.id)).state).toBe(DidCommOutOfBandState.Done)
    expect((await faberAgent.didcomm.oob.getById(live.id)).state).toBe(DidCommOutOfBandState.AwaitResponse)
    expect(await faberAgent.didcomm.connections.findAllByOutOfBandId(live.id)).toHaveLength(0)
  })

  test('v2 invitations under a DID that also opened a connection: a first message without pthid binds none of them', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    await faberAgent.didcomm.oob.receiveImplicitInvitation({
      did: await createInMemoryDid(aliceAgent, 'rxjs:alice', { withKeyAgreement: true }),
      ourDid: publicDid,
      didCommVersion: 'v2',
      label: 'faber',
    })
    const invitations = [
      await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid }),
      await faberAgent.didcomm.oob.createInvitation({
        didCommVersion: 'v2',
        ourDid: publicDid,
        multiUseInvitation: true,
      }),
    ]
    const { connectionRecord } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: publicDid,
      didCommVersion: 'v2',
      label: 'alice',
    })
    if (!connectionRecord) throw new Error('Expected a connection')
    await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, 'names no invitation')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'names no invitation' })

    const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: connectionRecord.did })
    expect(faberConnections).toHaveLength(1)
    expect(faberConnections[0].outOfBandId).toBeUndefined()
    for (const invitation of invitations) {
      expect((await faberAgent.didcomm.oob.getById(invitation.id)).state).toBe(DidCommOutOfBandState.AwaitResponse)
      expect(await faberAgent.didcomm.connections.findAllByOutOfBandId(invitation.id)).toHaveLength(0)
    }
  })

  test.each([
    {
      flow: 'dialed from over v2',
      useWithAlice: async (publicDid: string): Promise<void> => {
        await faberAgent.didcomm.oob.receiveImplicitInvitation({
          did: await createInMemoryDid(aliceAgent, 'rxjs:alice', { withKeyAgreement: true }),
          ourDid: publicDid,
          didCommVersion: 'v2',
          label: 'faber',
        })
      },
    },
    {
      flow: 'dialed from over DID Exchange',
      useWithAlice: async (publicDid: string): Promise<void> => {
        const [aliceReplay] = setupEventReplaySubjects(
          [aliceAgent],
          [DidCommConnectionEventTypes.DidCommConnectionStateChanged]
        )
        const { connectionRecord } = await faberAgent.didcomm.oob.receiveImplicitInvitation({
          did: await createInMemoryDid(aliceAgent, 'rxjs:alice'),
          ourDid: publicDid,
          didCommVersion: 'v1',
          handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
          label: 'faber',
        })
        if (!connectionRecord) throw new Error('Expected a connection')
        const aliceConnection = await waitForConnectionRecordSubject(aliceReplay, {
          threadId: connectionRecord.threadId,
          state: DidCommDidExchangeState.RequestReceived,
        })
        await aliceAgent.didcomm.connections.acceptRequest(aliceConnection.id)
        await faberAgent.didcomm.connections.returnWhenIsConnected(connectionRecord.id)
      },
    },
    {
      flow: 'rotated to over v2',
      useWithAlice: async (publicDid: string): Promise<void> => {
        const invitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2' })
        const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(invitation.outOfBandInvitation, {
          label: 'alice',
        })
        if (!connectionRecord) throw new Error('Expected a connection')
        await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, 'before rotating to the public DID')
        await waitForBasicMessageSubject(faberMessageReplay, { content: 'before rotating to the public DID' })
        const [faberConnection] = await faberAgent.didcomm.connections.findAllByOutOfBandId(invitation.id)

        const [aliceRotateReplay] = setupEventReplaySubjects(
          [aliceAgent],
          [DidCommConnectionEventTypes.DidCommConnectionDidRotated]
        )
        await faberAgent.didcomm.connections.rotate({ connectionId: faberConnection.id, toDid: publicDid })
        await waitForDidRotateSubject(aliceRotateReplay, {})
      },
    },
    {
      flow: 'rotated to over DID Rotate',
      useWithAlice: async (publicDid: string): Promise<void> => {
        const [faberConnection] = await makeConnection(faberAgent, aliceAgent)
        const [faberRotateReplay] = setupEventReplaySubjects(
          [faberAgent],
          [DidCommConnectionEventTypes.DidCommConnectionDidRotated]
        )
        await faberAgent.didcomm.connections.rotate({ connectionId: faberConnection.id, toDid: publicDid })
        await waitForDidRotateSubject(faberRotateReplay, {})
      },
    },
  ])(
    'v2 implicit invitation: a public DID the agent $flow still takes first messages from new peers',
    async ({ flow, useWithAlice }) => {
      const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
      await useWithAlice(publicDid)
      expect((await faberAgent.didcomm.connections.getAll()).map(({ did }) => did)).toContain(publicDid)

      const { connectionRecord } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: publicDid,
        didCommVersion: 'v2',
        label: 'alice',
      })
      if (!connectionRecord) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, `to the public DID it ${flow}`)
      await waitForBasicMessageSubject(faberMessageReplay, { content: `to the public DID it ${flow}` })

      const faberConnections = await faberAgent.didcomm.connections.findAllByQuery({ theirDid: connectionRecord.did })
      expect(faberConnections).toHaveLength(1)
      expect(faberConnections[0].invitationDid).toBe(publicDid)
    }
  )

  test.each([
    [false, DidCommOutOfBandState.Done],
    [true, DidCommOutOfBandState.AwaitResponse],
  ])(
    'v2 invitation with reuseConnection: the inviter reports the reuse (reusable %s)',
    async (multiUseInvitation, state) => {
      const reused = vi.fn()
      faberAgent.events.on(DidCommOutOfBandEventTypes.HandshakeReused, reused)
      try {
        const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
        const firstInvitation = await faberAgent.didcomm.oob.createInvitation({
          didCommVersion: 'v2',
          ourDid: publicDid,
          multiUseInvitation: true,
        })
        const { connectionRecord: existingConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
          firstInvitation.outOfBandInvitation,
          { label: 'alice' }
        )
        if (!existingConnection) throw new Error('Expected a connection')
        const [aliceReplay] = setupEventReplaySubjects(
          [aliceAgent],
          [DidCommTrustPingEventTypes.DidCommTrustPingResponseReceivedEvent]
        )
        const firstPing = await aliceAgent.didcomm.connections.sendPing(existingConnection.id, {})
        await waitForTrustPingResponseReceivedEventSubject(aliceReplay, { threadId: firstPing.threadId })
        expect((await aliceAgent.didcomm.connections.getById(existingConnection.id)).theirDid).not.toBe(publicDid)

        const secondInvitation = await faberAgent.didcomm.oob.createInvitation({
          didCommVersion: 'v2',
          ourDid: publicDid,
          multiUseInvitation,
        })
        const [faberConnection] = await faberAgent.didcomm.connections.getAll()
        const reuse = waitForReuse(secondInvitation.id)
        const { connectionRecord, outOfBandRecord } = await aliceAgent.didcomm.oob.receiveInvitation(
          secondInvitation.outOfBandInvitation,
          { label: 'alice', reuseConnection: true }
        )
        expect(connectionRecord?.id).toBe(existingConnection.id)
        expect(await aliceAgent.didcomm.connections.findByInvitationDid(publicDid)).toHaveLength(1)
        expect(outOfBandRecord.state).toBe(DidCommOutOfBandState.Done)

        // The reuse sends a trust ping with the invitation id, so the inviter does not wait for another message
        expect((await reuse).payload.connectionRecord.id).toBe(faberConnection.id)

        const [faberPingReplay] = setupEventReplaySubjects(
          [faberAgent],
          [DidCommTrustPingEventTypes.DidCommTrustPingReceivedEvent]
        )
        const ping = await aliceAgent.didcomm.connections.sendPing(existingConnection.id, {})
        const pingReceived = await waitForTrustPingReceivedEventSubject(faberPingReplay, { threadId: ping.threadId })
        await waitForTrustPingResponseReceivedEventSubject(aliceReplay, { threadId: ping.threadId })
        expect(pingReceived.thread?.parentThreadId).toBeUndefined()

        expect(await faberAgent.didcomm.connections.getAll()).toHaveLength(1)
        expect((await faberAgent.didcomm.oob.getById(secondInvitation.id)).state).toBe(state)
        expect(reused).toHaveBeenCalledTimes(1)
      } finally {
        faberAgent.events.off(DidCommOutOfBandEventTypes.HandshakeReused, reused)
      }
    }
  )

  test('v2 invitation accepted with a DID the inviter knows from another invitation: the inviter reports the reuse', async () => {
    const reused = vi.fn()
    faberAgent.events.on(DidCommOutOfBandEventTypes.HandshakeReused, reused)
    try {
      const aliceDid = await createInMemoryDid(aliceAgent, 'rxjs:alice', { withKeyAgreement: true })
      const firstInvitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2' })
      const { connectionRecord: firstConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
        firstInvitation.outOfBandInvitation,
        { label: 'alice', ourDid: aliceDid }
      )
      if (!firstConnection) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(firstConnection.id, 'accepts the first invitation')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'accepts the first invitation' })

      const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
      const secondInvitation = await faberAgent.didcomm.oob.createInvitation({
        didCommVersion: 'v2',
        ourDid: publicDid,
      })
      const { connectionRecord: secondConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
        secondInvitation.outOfBandInvitation,
        { label: 'alice', ourDid: aliceDid }
      )
      if (!secondConnection) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(secondConnection.id, 'accepts the second invitation')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'accepts the second invitation' })

      const faberConnections = await faberAgent.didcomm.connections.getAll()
      expect(faberConnections).toHaveLength(1)
      expect((await faberAgent.didcomm.oob.getById(secondInvitation.id)).state).toBe(DidCommOutOfBandState.Done)
      expect(reused).toHaveBeenCalledTimes(1)
      expect(reused.mock.calls[0][0].payload).toMatchObject({
        connectionRecord: { id: faberConnections[0].id },
        outOfBandRecord: { id: secondInvitation.id },
      })
    } finally {
      faberAgent.events.off(DidCommOutOfBandEventTypes.HandshakeReused, reused)
    }
  })

  test('v2 invitation with reuseConnection: an attached message is answered on the existing connection', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const firstInvitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
    const { connectionRecord: existingConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
      firstInvitation.outOfBandInvitation,
      { label: 'alice' }
    )
    if (!existingConnection) throw new Error('Expected a connection')
    await aliceAgent.didcomm.basicMessages.sendMessage(existingConnection.id, 'before reuse')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'before reuse' })

    const attachedPing = new DidCommTrustPingV2Message({ responseRequested: true })
    const secondInvitation = await faberAgent.didcomm.oob.createInvitation({
      didCommVersion: 'v2',
      ourDid: publicDid,
      messages: [attachedPing],
    })
    const [faberPingReplay] = setupEventReplaySubjects(
      [faberAgent],
      [DidCommTrustPingEventTypes.DidCommTrustPingResponseReceivedEvent]
    )
    const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(secondInvitation.outOfBandInvitation, {
      label: 'alice',
      reuseConnection: true,
    })
    expect(connectionRecord?.id).toBe(existingConnection.id)

    const reply = await waitForTrustPingResponseReceivedEventSubject(faberPingReplay, {
      threadId: attachedPing.threadId,
    })
    expect(reply.thread?.parentThreadId).toBe(secondInvitation.outOfBandInvitation.id)
    expect(await faberAgent.didcomm.connections.getAll()).toHaveLength(1)
  })

  test('v2 invitation on a shared DID: a message with its own pthid leaves the invitation id for the next message', async () => {
    const reused = vi.fn()
    faberAgent.events.on(DidCommOutOfBandEventTypes.HandshakeReused, reused)
    try {
      const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
      const invitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
      const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(invitation.outOfBandInvitation, {
        label: 'alice',
      })
      if (!connectionRecord) throw new Error('Expected a connection')

      await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, 'own pthid', 'own-pthid')
      const withOwnParent = await waitForBasicMessageSubject(faberMessageReplay, { content: 'own pthid' })
      expect(withOwnParent.thread?.parentThreadId).toBe('own-pthid')
      expect((await faberAgent.didcomm.oob.getById(invitation.id)).state).toBe(DidCommOutOfBandState.AwaitResponse)
      expect(reused).not.toHaveBeenCalled()

      const [faberPingReplay] = setupEventReplaySubjects(
        [faberAgent],
        [DidCommTrustPingEventTypes.DidCommTrustPingReceivedEvent]
      )
      const ping = await aliceAgent.didcomm.connections.sendPing(connectionRecord.id, {})
      const pingReceived = await waitForTrustPingReceivedEventSubject(faberPingReplay, { threadId: ping.threadId })
      expect(pingReceived.thread?.parentThreadId).toBe(invitation.outOfBandInvitation.id)

      const faberConnections = await faberAgent.didcomm.connections.getAll()
      expect(faberConnections).toHaveLength(1)
      expect((await faberAgent.didcomm.oob.getById(invitation.id)).state).toBe(DidCommOutOfBandState.Done)
      expect(reused).toHaveBeenCalledTimes(1)
      expect(reused.mock.calls[0][0].payload).toMatchObject({
        reuseThreadId: ping.id,
        outOfBandRecord: { id: invitation.id },
        connectionRecord: { id: faberConnections[0].id },
      })
    } finally {
      faberAgent.events.off(DidCommOutOfBandEventTypes.HandshakeReused, reused)
    }
  })

  test.each([
    { first: 'reused the connection', firstReuses: true },
    { first: 'opened the connection', firstReuses: false },
  ])(
    'v2 invitation with reuseConnection: an earlier invitation that $first still gets its id',
    async ({ first, firstReuses }) => {
      const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
      if (firstReuses) {
        const invitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
        const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(invitation.outOfBandInvitation, {
          label: 'alice',
        })
        if (!connectionRecord) throw new Error('Expected a connection')
        await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, `before it ${first}`)
        await waitForBasicMessageSubject(faberMessageReplay, { content: `before it ${first}` })
      }

      const firstInvitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
      const secondInvitation = await faberAgent.didcomm.oob.createInvitation({
        didCommVersion: 'v2',
        ourDid: publicDid,
      })
      const { connectionRecord: firstConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
        firstInvitation.outOfBandInvitation,
        { label: 'alice', reuseConnection: firstReuses }
      )
      const { connectionRecord: secondConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
        secondInvitation.outOfBandInvitation,
        { label: 'alice', reuseConnection: true }
      )
      if (!firstConnection || !secondConnection) throw new Error('Expected a connection')
      expect(secondConnection.id).toBe(firstConnection.id)

      await aliceAgent.didcomm.basicMessages.sendMessage(secondConnection.id, `after it ${first}`)
      await waitForBasicMessageSubject(faberMessageReplay, { content: `after it ${first}` })

      await vi.waitFor(
        async () => {
          expect((await faberAgent.didcomm.oob.getById(firstInvitation.id)).state).toBe(DidCommOutOfBandState.Done)
          expect((await faberAgent.didcomm.oob.getById(secondInvitation.id)).state).toBe(DidCommOutOfBandState.Done)
        },
        { timeout: 10000 }
      )
      expect(await faberAgent.didcomm.connections.getAll()).toHaveLength(1)
    }
  )

  test('v2 invitation with reuseConnection: the next message carries the id when the trust ping is not sent', async () => {
    const reused = vi.fn()
    faberAgent.events.on(DidCommOutOfBandEventTypes.HandshakeReused, reused)
    try {
      const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
      const firstInvitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
      const { connectionRecord: existingConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
        firstInvitation.outOfBandInvitation,
        { label: 'alice' }
      )
      if (!existingConnection) throw new Error('Expected a connection')
      await aliceAgent.didcomm.basicMessages.sendMessage(existingConnection.id, 'before the failed ping')
      await waitForBasicMessageSubject(faberMessageReplay, { content: 'before the failed ping' })
      const [faberConnection] = await faberAgent.didcomm.connections.getAll()

      const invitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
      const sendMessage = vi
        .spyOn(aliceAgent.dependencyManager.resolve(DidCommMessageSender), 'sendMessage')
        .mockRejectedValueOnce(new Error('unreachable'))
      const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(invitation.outOfBandInvitation, {
        label: 'alice',
        reuseConnection: true,
      })
      expect(sendMessage).toHaveBeenCalledTimes(1)
      sendMessage.mockRestore()
      expect(connectionRecord?.id).toBe(existingConnection.id)

      const [faberPingReplay] = setupEventReplaySubjects(
        [faberAgent],
        [DidCommTrustPingEventTypes.DidCommTrustPingReceivedEvent]
      )
      const ping = await aliceAgent.didcomm.connections.sendPing(existingConnection.id, {})
      const pingReceived = await waitForTrustPingReceivedEventSubject(faberPingReplay, { threadId: ping.threadId })
      expect(pingReceived.thread?.parentThreadId).toBe(invitation.outOfBandInvitation.id)

      expect((await faberAgent.didcomm.oob.getById(invitation.id)).state).toBe(DidCommOutOfBandState.Done)
      expect(reused).toHaveBeenCalledTimes(1)
      expect(reused.mock.calls[0][0].payload).toMatchObject({
        reuseThreadId: ping.id,
        outOfBandRecord: { id: invitation.id },
        connectionRecord: { id: faberConnection.id },
      })
    } finally {
      faberAgent.events.off(DidCommOutOfBandEventTypes.HandshakeReused, reused)
    }
  })

  test('v2 invitation with reuseConnection: a connection the inviter hung up is not reused', async () => {
    const publicDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { withKeyAgreement: true })
    const firstInvitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
    const { connectionRecord: hungUpConnection } = await aliceAgent.didcomm.oob.receiveInvitation(
      firstInvitation.outOfBandInvitation,
      { label: 'alice' }
    )
    if (!hungUpConnection) throw new Error('Expected a connection')
    await aliceAgent.didcomm.basicMessages.sendMessage(hungUpConnection.id, 'before the inviter hangs up')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'before the inviter hangs up' })
    const [faberConnection] = await faberAgent.didcomm.connections.findAllByOutOfBandId(firstInvitation.id)
    const [aliceRotateReplay] = setupEventReplaySubjects(
      [aliceAgent],
      [DidCommConnectionEventTypes.DidCommConnectionDidRotated]
    )
    await faberAgent.didcomm.connections.hangup({ connectionId: faberConnection.id })
    await waitForDidRotateSubject(aliceRotateReplay, {})

    const secondInvitation = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', ourDid: publicDid })
    const { connectionRecord } = await aliceAgent.didcomm.oob.receiveInvitation(secondInvitation.outOfBandInvitation, {
      label: 'alice',
      reuseConnection: true,
    })
    if (!connectionRecord) throw new Error('Expected a connection')
    expect(connectionRecord.id).not.toBe(hungUpConnection.id)

    await aliceAgent.didcomm.basicMessages.sendMessage(connectionRecord.id, 'after the inviter hung up')
    await waitForBasicMessageSubject(faberMessageReplay, { content: 'after the inviter hung up' })
    expect(await faberAgent.didcomm.connections.findAllByOutOfBandId(secondInvitation.id)).toHaveLength(1)
  })

  test('v2 invitation: the record loaded from storage still gives an out-of-band 2.0 invitation', async () => {
    const domain = 'https://example.com'
    const outOfBandRecord = await faberAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2', goal: 'reload' })
    const storedRecord = await faberAgent.didcomm.oob.getById(outOfBandRecord.id)

    const invitationUrl = storedRecord.outOfBandInvitation.toUrl({ domain })
    expect(invitationUrl).toContain('?_oob=')
    expect(invitationUrl).toBe(outOfBandRecord.outOfBandInvitation.toUrl({ domain }))
  })

  test('v2 with handshakeProtocols throws', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')

    await expect(
      aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: inMemoryDid,
        didCommVersion: 'v2',
        handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
        label: 'Alice',
      })
    ).rejects.toThrow(/handshakeProtocols cannot be used with DIDComm v2/)
  })

  test('omitted didCommVersion with dual-stack DID uses v2 from doc', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')

    const { connectionRecord: aliceFaberConnection, outOfBandRecord } =
      await aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: inMemoryDid,
        alias: 'Faber public',
        label: 'Custom Alice',
      })

    expect(aliceFaberConnection).toBeDefined()
    expect(aliceFaberConnection?.state).toBe(DidCommDidExchangeState.Completed)
    expect(aliceFaberConnection?.didcommVersion).toBe('v2')
    expect(outOfBandRecord.outOfBandInvitation.v2Invitation?.from).toBe(inMemoryDid)
  })

  test(`make a connection with ${DidCommHandshakeProtocol.DidExchange} based on implicit OOB invitation`, async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')

    let { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v1',
      alias: 'Faber public',
      label: 'Custom Alice',
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
    })

    // Wait for a connection event in faber agent and accept the request
    let faberAliceConnection = await waitForConnectionRecordSubject(faberReplay, {
      threadId: aliceFaberConnection?.threadId,
      state: DidCommDidExchangeState.RequestReceived,
    })
    await faberAgent.didcomm.connections.acceptRequest(faberAliceConnection.id)
    faberAliceConnection = await faberAgent.didcomm.connections.returnWhenIsConnected(faberAliceConnection.id)
    expect(faberAliceConnection.state).toBe(DidCommDidExchangeState.Completed)

    // Alice should now be connected
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    aliceFaberConnection = await aliceAgent.didcomm.connections.returnWhenIsConnected(aliceFaberConnection?.id!)
    expect(aliceFaberConnection.state).toBe(DidCommDidExchangeState.Completed)

    expect(aliceFaberConnection).toBeConnectedWith(faberAliceConnection)
    expect(faberAliceConnection).toBeConnectedWith(aliceFaberConnection)
    expect(faberAliceConnection.theirLabel).toBe('Custom Alice')
    expect(aliceFaberConnection.theirLabel).toBe('Faber public')
    expect(aliceFaberConnection.invitationDid).toBe(inMemoryDid)

    // It is possible for an agent to check if it has already a connection to a certain public entity
    expect(await aliceAgent.didcomm.connections.findByInvitationDid(inMemoryDid)).toEqual([aliceFaberConnection])
  })

  test(`make a connection with ${DidCommHandshakeProtocol.DidExchange} based on implicit OOB invitation to a DID whose DIDComm v1 service lists an X25519 key`, async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber', { x25519DidCommV1RecipientKey: true })

    const { connectionRecord } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v1',
      label: 'alice',
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
    })

    let faberAliceConnection = await waitForConnectionRecordSubject(faberReplay, {
      threadId: connectionRecord?.threadId,
      state: DidCommDidExchangeState.RequestReceived,
    })
    await faberAgent.didcomm.connections.acceptRequest(faberAliceConnection.id)
    faberAliceConnection = await faberAgent.didcomm.connections.returnWhenIsConnected(faberAliceConnection.id)

    // The response is signed with the Ed25519 key the X25519 key was derived from, which Alice takes as invitation key
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    const aliceFaberConnection = await aliceAgent.didcomm.connections.returnWhenIsConnected(connectionRecord?.id!)
    expect(aliceFaberConnection).toBeConnectedWith(faberAliceConnection)
  })

  test(`make a connection with ${DidCommHandshakeProtocol.DidExchange} based on implicit OOB invitation pointing to specific service`, async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')
    const inMemoryDidDocument = await faberAgent.dids.resolveDidDocument(inMemoryDid)
    const serviceUrl = inMemoryDidDocument.service?.[1].id

    let { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      // biome-ignore lint/style/noNonNullAssertion: no explanation
      did: serviceUrl!,
      didCommVersion: 'v1',
      alias: 'Faber public',
      label: 'alice',
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
    })

    // Wait for a connection event in faber agent and accept the request
    let faberAliceConnection = await waitForConnectionRecordSubject(faberReplay, {
      threadId: aliceFaberConnection?.threadId,
      state: DidCommDidExchangeState.RequestReceived,
    })
    await faberAgent.didcomm.connections.acceptRequest(faberAliceConnection.id)
    faberAliceConnection = await faberAgent.didcomm.connections.returnWhenIsConnected(faberAliceConnection?.id)
    expect(faberAliceConnection.state).toBe(DidCommDidExchangeState.Completed)

    // Alice should now be connected
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    aliceFaberConnection = await aliceAgent.didcomm.connections.returnWhenIsConnected(aliceFaberConnection?.id!)
    expect(aliceFaberConnection.state).toBe(DidCommDidExchangeState.Completed)

    expect(aliceFaberConnection).toBeConnectedWith(faberAliceConnection)
    expect(faberAliceConnection).toBeConnectedWith(aliceFaberConnection)
    expect(faberAliceConnection.theirLabel).toBe('alice')
    expect(aliceFaberConnection.theirLabel).toBe('Faber public')
    expect(aliceFaberConnection.invitationDid).toBe(serviceUrl)

    // It is possible for an agent to check if it has already a connection to a certain public entity
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    expect(await aliceAgent.didcomm.connections.findByInvitationDid(serviceUrl!)).toEqual([aliceFaberConnection])
  })

  test('receive an implicit invitation using an unresolvable did', async () => {
    await expect(
      aliceAgent.didcomm.oob.receiveImplicitInvitation({
        did: 'did:sov:ZSEqSci581BDZCFPa29ScB',
        didCommVersion: 'v1',
        label: 'alice',
        alias: 'Faber public',
        handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
      })
    ).rejects.toThrow(/Unable to resolve|No DIDComm/)
  })

  test('create two connections using the same implicit invitation', async () => {
    const inMemoryDid = await createInMemoryDid(faberAgent, 'rxjs:faber')

    let { connectionRecord: aliceFaberConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v1',
      label: 'alice',
      alias: 'Faber public',
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
    })

    // Wait for a connection event in faber agent and accept the request
    let faberAliceConnection = await waitForConnectionRecordSubject(faberReplay, {
      threadId: aliceFaberConnection?.threadId,
      state: DidCommDidExchangeState.RequestReceived,
    })
    await faberAgent.didcomm.connections.acceptRequest(faberAliceConnection.id)
    faberAliceConnection = await faberAgent.didcomm.connections.returnWhenIsConnected(faberAliceConnection?.id)
    expect(faberAliceConnection.state).toBe(DidCommDidExchangeState.Completed)

    // Alice should now be connected
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    aliceFaberConnection = await aliceAgent.didcomm.connections.returnWhenIsConnected(aliceFaberConnection?.id!)
    expect(aliceFaberConnection.state).toBe(DidCommDidExchangeState.Completed)

    expect(aliceFaberConnection).toBeConnectedWith(faberAliceConnection)
    expect(faberAliceConnection).toBeConnectedWith(aliceFaberConnection)
    expect(faberAliceConnection.theirLabel).toBe('alice')
    expect(aliceFaberConnection.theirLabel).toBe('Faber public')
    expect(aliceFaberConnection.invitationDid).toBe(inMemoryDid)

    // Repeat implicit invitation procedure
    let { connectionRecord: aliceFaberNewConnection } = await aliceAgent.didcomm.oob.receiveImplicitInvitation({
      did: inMemoryDid,
      didCommVersion: 'v1',
      alias: 'Faber public New',
      label: 'Alice New',
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
    })

    // Wait for a connection event in faber agent
    let faberAliceNewConnection = await waitForConnectionRecordSubject(faberReplay, {
      threadId: aliceFaberNewConnection?.threadId,
      state: DidCommDidExchangeState.RequestReceived,
    })
    await faberAgent.didcomm.connections.acceptRequest(faberAliceNewConnection.id)
    faberAliceNewConnection = await faberAgent.didcomm.connections.returnWhenIsConnected(faberAliceNewConnection?.id)
    expect(faberAliceNewConnection.state).toBe(DidCommDidExchangeState.Completed)

    // Alice should now be connected
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    aliceFaberNewConnection = await aliceAgent.didcomm.connections.returnWhenIsConnected(aliceFaberNewConnection?.id!)
    expect(aliceFaberNewConnection.state).toBe(DidCommDidExchangeState.Completed)

    expect(aliceFaberNewConnection).toBeConnectedWith(faberAliceNewConnection)
    expect(faberAliceNewConnection).toBeConnectedWith(aliceFaberNewConnection)
    expect(faberAliceNewConnection.theirLabel).toBe('Alice New')
    expect(aliceFaberNewConnection.theirLabel).toBe('Faber public New')
    expect(aliceFaberNewConnection.invitationDid).toBe(inMemoryDid)

    // Both connections will be associated to the same invitation did
    const connectionsFromFaberPublicDid = await aliceAgent.didcomm.connections.findByInvitationDid(inMemoryDid)
    expect(connectionsFromFaberPublicDid).toHaveLength(2)
    expect(connectionsFromFaberPublicDid).toEqual(
      expect.arrayContaining([aliceFaberConnection, aliceFaberNewConnection])
    )
  })
})

function resolveAliasTo(aliasDid: string, didDocument: DidDocument): MockInstance<InMemoryDidRegistry['resolve']> {
  const resolve = inMemoryDidsRegistry.resolve.bind(inMemoryDidsRegistry)
  return vi
    .spyOn(inMemoryDidsRegistry, 'resolve')
    .mockImplementation(async (agentContext, did) =>
      did === aliasDid
        ? { didDocument, didDocumentMetadata: {}, didResolutionMetadata: {} }
        : resolve(agentContext, did)
    )
}

type DidForm = 'long' | 'short' | 'other'

/** The form of each DID that an agent writes in its DIDComm v2 authcrypt messages, in the order of the sends */
function captureAuthcryptMessages(agent: Agent) {
  const didForm = (didUrl?: string): DidForm => {
    const did = didUrl?.split('#')[0] ?? ''
    if (isShortFormDidPeer4(did)) return 'short'
    return getDidPeer4ShortFormForEquivalence(did) ? 'long' : 'other'
  }
  const messages: Array<{ forms: Record<'from' | 'skid' | 'kid', DidForm> & { to: string }; size: number }> = []
  const envelopeService = agent.dependencyManager.resolve(DidCommV2EnvelopeService)
  const pack = envelopeService.pack.bind(envelopeService)
  const spy = vi.spyOn(envelopeService, 'pack').mockImplementation(async (agentContext, payload, keys) => {
    const packed = await pack(agentContext, payload, keys)
    const plaintext = payload as DidCommV2PlaintextMessage
    messages.push({
      forms: {
        from: didForm(plaintext.from),
        to: (plaintext.to ?? []).map(didForm).join('+'),
        skid: didForm(keys.senderKeySkid),
        kid: didForm(keys.recipients[0].kid),
      },
      size: JSON.stringify(packed).length,
    })
    return packed
  })
  return { messages, restore: () => spy.mockRestore() }
}

async function createInMemoryDid(
  agent: Agent,
  endpoint: string,
  {
    withKeyAgreement = false,
    alsoKnownAs,
    x25519DidCommV1RecipientKey = false,
  }: { withKeyAgreement?: boolean; alsoKnownAs?: string[]; x25519DidCommV1RecipientKey?: boolean } = {}
): Promise<string> {
  const ed25519Key = await agent.kms.createKey({
    type: {
      kty: 'OKP',
      crv: 'Ed25519',
    },
  })
  const publicJwk = Kms.PublicJwk.fromPublicJwk(ed25519Key.publicJwk)
  // DIDComm v2 agrees on an X25519 key of its own, the KMS does not derive one from the Ed25519 key
  const x25519Key = withKeyAgreement ? await agent.kms.createKey({ type: { kty: 'OKP', crv: 'X25519' } }) : undefined

  const did = `did:inmemory:${publicJwk.fingerprint}`
  const builder = new DidDocumentBuilder(did)
  const ed25519VerificationMethod = getEd25519VerificationKey2018({
    publicJwk,
    id: `${did}#${publicJwk.fingerprint}`,
    controller: did,
  })
  // A DIDComm v1 service may list the X25519 key derived from the Ed25519 key instead of the Ed25519 key itself
  const x25519RecipientVerificationMethod = x25519DidCommV1RecipientKey
    ? getX25519KeyAgreementKey2019({
        id: `${did}#key-agreement-derived`,
        controller: did,
        publicJwk: publicJwk.convertTo(Kms.X25519PublicJwk),
      })
    : undefined

  builder.addService(
    new DidDocumentService({
      id: `${did}#endpoint`,
      serviceEndpoint: endpoint,
      type: 'endpoint',
    })
  )
  builder.addService(
    new DidCommV1Service({
      id: `${did}#did-communication`,
      priority: 0,
      recipientKeys: [(x25519RecipientVerificationMethod ?? ed25519VerificationMethod).id],
      routingKeys: [],
      serviceEndpoint: endpoint,
      accept: ['didcomm/aip2;env=rfc19'],
    })
  )

  builder.addService(
    new NewDidCommV2Service({
      id: `${did}#didcomm-messaging-1`,
      serviceEndpoint: new NewDidCommV2ServiceEndpoint({
        accept: ['didcomm/v2'],
        routingKeys: [],
        uri: endpoint,
      }),
    })
  )

  builder.addVerificationMethod(ed25519VerificationMethod)
  builder.addAuthentication(ed25519VerificationMethod.id)
  builder.addAssertionMethod(ed25519VerificationMethod.id)
  if (x25519RecipientVerificationMethod) builder.addKeyAgreement(x25519RecipientVerificationMethod)
  if (x25519Key) {
    builder.addKeyAgreement(
      getX25519KeyAgreementKey2019({
        id: `${did}#key-agreement-1`,
        controller: did,
        publicJwk: Kms.PublicJwk.fromPublicJwk(x25519Key.publicJwk),
      })
    )
  }

  const didDocument = builder.build()
  didDocument.alsoKnownAs = alsoKnownAs

  // Create the did:inmemory did
  const {
    didState: { state },
  } = await agent.dids.create({
    did,
    didDocument,
    options: {
      keys: [
        {
          didDocumentRelativeKeyId: `#${publicJwk.fingerprint}`,
          kmsKeyId: ed25519Key.keyId,
        } satisfies DidDocumentKey,
        ...(x25519Key
          ? [{ didDocumentRelativeKeyId: '#key-agreement-1', kmsKeyId: x25519Key.keyId } satisfies DidDocumentKey]
          : []),
      ],
    },
  })

  if (state !== 'finished') {
    throw new Error('Error creating DID')
  }

  return did
}
