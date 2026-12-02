import type { AgentContextProvider } from '@credo-ts/core'
import { JsonEncoder, utils } from '@credo-ts/core'
import { Subject } from 'rxjs'
import { Agent } from '../../../core/src/agent/Agent'
import { EventEmitter } from '../../../core/src/agent/EventEmitter'
import { type EventReplaySubject, setupEventReplaySubjects } from '../../../core/tests'
import {
  getAgentConfig,
  getAgentContext,
  getAgentOptions,
  getMockConnection,
  makeConnection,
  waitForDidRotateSubject,
} from '../../../core/tests/helpers'
import { setupSubjectTransports } from '../../../core/tests/transport'
import { DidCommDispatcher } from '../DidCommDispatcher'
import { DidCommEventTypes } from '../DidCommEvents'
import { DidCommMessageHandlerRegistry } from '../DidCommMessageHandlerRegistry'
import { DidCommMessageReceiver } from '../DidCommMessageReceiver'
import { DidCommMessageSender } from '../DidCommMessageSender'
import type { DidCommTransportService } from '../DidCommTransportService'
import type { DidCommEnvelopeRegistry } from '../envelope'
import { DidCommProblemReportV2Message } from '../messages'
import type { DidCommConnectionsModuleConfig } from '../modules/connections'
import { DidCommConnectionEventTypes } from '../modules/connections/DidCommConnectionEvents'
import { DidCommDidRotateMessage, DidCommHangupMessage, DidCommTrustPingMessage } from '../modules/connections/messages'
import { DidCommDidExchangeState } from '../modules/connections/models'
import type { DidCommConnectionRecord } from '../modules/connections/repository'
import type { DidCommConnectionService } from '../modules/connections/services'
import { toAbsoluteDidUrl } from '../modules/connections/services/helpers'
import type { DidCommOutOfBandService } from '../modules/oob/DidCommOutOfBandService'
import { isDidCommV2EncryptedMessage, isDidCommV2SignedMessage } from '../util/didcommVersion'
import { DidCommV2EnvelopeService, type DidCommV2PlaintextMessage } from '../v2'

const signAs = async (
  agent: Agent,
  signerDid: string,
  message: Pick<DidCommV2PlaintextMessage, 'type' | 'to' | 'body'>
) => {
  const { didDocument, keys } = await agent.dids.resolveCreatedDidDocumentWithKeys(signerDid)
  const [authentication] = didDocument.findVerificationMethodsByPurpose(['authentication'])
  const signingKeyId = keys?.find((key) => authentication.id.endsWith(key.didDocumentRelativeKeyId))?.kmsKeyId
  if (!signingKeyId) throw new Error(`No authentication key in ${signerDid}`)

  return agent.dependencyManager
    .resolve(DidCommV2EnvelopeService)
    .signPlaintext(
      agent.context,
      { id: utils.uuid(), from: signerDid, ...message },
      { key: { keyId: signingKeyId }, kid: toAbsoluteDidUrl(didDocument.id, authentication.id), alg: 'EdDSA' }
    )
}

describe('DidCommMessageReceiver', () => {
  describe('v2 message handling', () => {
    it('throws when receiving v2 encrypted message and v2 is not in didcommVersions', async () => {
      const agent = new Agent(
        getAgentOptions('ReceiverTest', { didcommVersions: ['v1'] }, {}, undefined, { requireDidcomm: true })
      )
      setupSubjectTransports([agent])
      await agent.initialize()

      const v2Protected = JsonEncoder.toBase64Url({
        typ: 'application/didcomm-encrypted+json',
        alg: 'ECDH-1PU+A256KW',
        enc: 'A256GCM',
        skid: 'key-id',
      })

      const v2Message = {
        protected: v2Protected,
        recipients: [{ header: { kid: 'recipient-kid' }, encrypted_key: 'enc' }],
        iv: 'dGVzdC1pdi0xMg',
        ciphertext: 'dGVzdC1jaXBoZXJ0ZXh0',
        tag: 'dGVzdC10YWc',
      }

      expect(isDidCommV2EncryptedMessage(v2Message)).toBe(true)

      const receiver = agent.dependencyManager.resolve(DidCommMessageReceiver)
      await expect(receiver.receiveMessage(v2Message, { contextCorrelationId: 'default' })).rejects.toThrow(
        /v2 is not enabled/
      )

      await agent.shutdown()
    })

    it('throws when receiving v2 signed message and v2 is not in didcommVersions', async () => {
      const agent = new Agent(
        getAgentOptions('ReceiverSignedTest', { didcommVersions: ['v1'] }, {}, undefined, { requireDidcomm: true })
      )
      setupSubjectTransports([agent])
      await agent.initialize()

      const protectedHeader = JsonEncoder.toBase64Url({
        typ: 'application/didcomm-signed+json',
        alg: 'EdDSA',
        kid: 'did:example:alice#key-1',
      })

      const signedMessage = {
        payload: JsonEncoder.toBase64Url({ id: 'm', type: 'test', from: 'did:example:alice' }),
        signatures: [{ protected: protectedHeader, signature: 'AA' }],
      }

      expect(isDidCommV2SignedMessage(signedMessage)).toBe(true)

      const receiver = agent.dependencyManager.resolve(DidCommMessageReceiver)
      await expect(receiver.receiveMessage(signedMessage, { contextCorrelationId: 'default' })).rejects.toThrow(
        /v2 is not enabled/
      )

      await agent.shutdown()
    })

    describe('signed messages', () => {
      let agent: Agent

      beforeAll(async () => {
        agent = new Agent(
          getAgentOptions('ReceiverSignedMessages', { didcommVersions: ['v1', 'v2'] }, {}, undefined, {
            requireDidcomm: true,
          })
        )
        await agent.initialize()
      })

      afterAll(async () => {
        await agent.shutdown()
      })

      afterEach(() => {
        vi.restoreAllMocks()
      })

      const createSignedPing = async () => {
        const { outOfBandInvitation } = await agent.didcomm.oob.createInvitation({ didCommVersion: 'v2' })
        const signerDid = outOfBandInvitation.v2Invitation?.from as string
        const signed = await signAs(agent, signerDid, {
          type: DidCommTrustPingMessage.type.messageTypeUri,
          body: { response_requested: false },
        })
        return { signed, signerDid }
      }

      it('passes the signer DID to the message context as the authenticated sender', async () => {
        const { signed, signerDid } = await createSignedPing()
        const dispatch = vi.spyOn(agent.dependencyManager.resolve(DidCommDispatcher), 'dispatch').mockResolvedValue()

        await agent.dependencyManager.resolve(DidCommMessageReceiver).receiveMessage(signed)

        expect(dispatch).toHaveBeenCalledTimes(1)
        const [messageContext] = dispatch.mock.calls[0]
        expect(messageContext.senderDid).toBe(signerDid)
        expect(messageContext.connection).toBeUndefined()
      })

      it('rejects a signed message under a connection with another peer', async () => {
        const { signed } = await createSignedPing()
        const dispatch = vi.spyOn(agent.dependencyManager.resolve(DidCommDispatcher), 'dispatch').mockResolvedValue()

        await expect(
          agent.dependencyManager
            .resolve(DidCommMessageReceiver)
            .receiveMessage(signed, { connection: getMockConnection({ theirDid: 'did:example:someone-else' }) })
        ).rejects.toThrow(/is not the peer of connection/)

        expect(dispatch).not.toHaveBeenCalled()
      })

      it('accepts a signed message under the connection with the signer', async () => {
        const { signed, signerDid } = await createSignedPing()
        const dispatch = vi.spyOn(agent.dependencyManager.resolve(DidCommDispatcher), 'dispatch').mockResolvedValue()
        const connection = getMockConnection({ theirDid: signerDid })

        await agent.dependencyManager.resolve(DidCommMessageReceiver).receiveMessage(signed, { connection })

        const [messageContext] = dispatch.mock.calls[0]
        expect(messageContext.connection).toBe(connection)
        expect(messageContext.senderDid).toBe(signerDid)
      })
    })

    describe('signed messages from the peer of a v2 connection', () => {
      let aliceAgent: Agent
      let bobAgent: Agent
      let aliceBobConnection: DidCommConnectionRecord
      let bobAliceConnection: DidCommConnectionRecord
      let bobReplay: EventReplaySubject

      const agentOptions = (name: string) =>
        getAgentOptions(
          `ReceiverSignedPeer ${name}`,
          { didcommVersions: ['v1', 'v2'], endpoints: [`rxjs:signed-peer-${name}`] },
          undefined,
          undefined,
          { requireDidcomm: true }
        )

      beforeEach(async () => {
        aliceAgent = new Agent(agentOptions('alice'))
        bobAgent = new Agent(agentOptions('bob'))
        setupSubjectTransports([aliceAgent, bobAgent])
        await aliceAgent.initialize()
        await bobAgent.initialize()
        ;[bobReplay] = setupEventReplaySubjects([bobAgent], [DidCommConnectionEventTypes.DidCommConnectionDidRotated])
        ;[aliceBobConnection, bobAliceConnection] = await makeConnection(aliceAgent, bobAgent, { didCommVersion: 'v2' })
      })

      afterEach(async () => {
        vi.restoreAllMocks()
        await aliceAgent.shutdown()
        await bobAgent.shutdown()
      })

      const ping = { type: DidCommTrustPingMessage.type.messageTypeUri, body: { response_requested: false } }
      const receive = (signed: unknown) =>
        bobAgent.dependencyManager.resolve(DidCommMessageReceiver).receiveMessage(signed)

      it('goes with the connection when `to` names our DID', async () => {
        const signed = await signAs(aliceAgent, aliceBobConnection.did as string, {
          ...ping,
          to: [bobAliceConnection.did as string],
        })
        const dispatch = vi.spyOn(bobAgent.dependencyManager.resolve(DidCommDispatcher), 'dispatch').mockResolvedValue()

        await receive(signed)

        const [messageContext] = dispatch.mock.calls[0]
        expect(messageContext.connection?.id).toBe(bobAliceConnection.id)
        expect(messageContext.senderDid).toBe(aliceBobConnection.did)
      })

      it.each([
        { name: 'has no `to`', to: undefined },
        { name: 'has a `to` that names someone else', to: ['did:example:someone-else'] },
      ])('goes without the connection when it $name', async ({ to }) => {
        const signed = await signAs(aliceAgent, aliceBobConnection.did as string, { ...ping, to })
        const dispatch = vi.spyOn(bobAgent.dependencyManager.resolve(DidCommDispatcher), 'dispatch').mockResolvedValue()

        await receive(signed)

        const [messageContext] = dispatch.mock.calls[0]
        expect(messageContext.connection).toBeUndefined()
      })

      it('is ignored when the signer is a DID the peer rotated away from', async () => {
        const oldAliceDid = aliceBobConnection.did as string
        const { newDid } = await aliceAgent.didcomm.connections.rotate({ connectionId: aliceBobConnection.id })
        await waitForDidRotateSubject(bobReplay, {})

        const { outOfBandInvitation } = await aliceAgent.didcomm.oob.createInvitation({ didCommVersion: 'v2' })
        const signed = await signAs(aliceAgent, oldAliceDid, {
          type: DidCommDidRotateMessage.type.messageTypeUri,
          to: [bobAliceConnection.did as string],
          body: { to_did: outOfBandInvitation.v2Invitation?.from },
        })
        const dispatch = vi.spyOn(bobAgent.dependencyManager.resolve(DidCommDispatcher), 'dispatch')

        await receive(signed)

        expect((await bobAgent.didcomm.connections.getById(bobAliceConnection.id)).theirDid).toBe(newDid)
        expect(dispatch).not.toHaveBeenCalled()
      })

      // A peer that starts again on the same DIDs after a hangup or a loss of state uses the same pair, so the pair
      // of previous DIDs does not select the connection
      it('goes without the connection when it crossed a rotation of each party', async () => {
        const oldAliceDid = aliceBobConnection.did as string
        const oldBobDid = bobAliceConnection.did as string
        await aliceAgent.didcomm.connections.rotate({ connectionId: aliceBobConnection.id })
        await waitForDidRotateSubject(bobReplay, {})
        await bobAgent.didcomm.connections.rotate({ connectionId: bobAliceConnection.id })

        const signed = await signAs(aliceAgent, oldAliceDid, { ...ping, to: [oldBobDid] })
        const dispatch = vi.spyOn(bobAgent.dependencyManager.resolve(DidCommDispatcher), 'dispatch').mockResolvedValue()

        await receive(signed)

        const [messageContext] = dispatch.mock.calls[0]
        expect(messageContext.connection).toBeUndefined()
      })

      it.each([
        { name: 'rotate', type: DidCommDidRotateMessage.type.messageTypeUri, body: { to_did: 'did:example:new' } },
        { name: 'hangup', type: DidCommHangupMessage.type.messageTypeUri, body: {} },
      ])('does not process a did-rotate 1.0 $name', async ({ type, body }) => {
        const signed = await signAs(aliceAgent, aliceBobConnection.did as string, {
          type,
          to: [bobAliceConnection.did as string],
          body,
        })

        await receive(signed)

        const connection = await bobAgent.didcomm.connections.getById(bobAliceConnection.id)
        expect(connection.theirDid).toBe(aliceBobConnection.did)
        expect(connection.state).toBe(DidCommDidExchangeState.Completed)
      })
    })

    it('does not answer an invalid DIDComm v2 problem report with a problem report', async () => {
      const agent = new Agent(getAgentOptions('ReceiverProblemReportTest', {}, {}, undefined, { requireDidcomm: true }))
      await agent.initialize()

      const sendMessage = vi
        .spyOn(agent.dependencyManager.resolve(DidCommMessageSender), 'sendMessage')
        .mockResolvedValue()
      const receiver = agent.dependencyManager.resolve(DidCommMessageReceiver)
      const connection = getMockConnection()

      // @ts-expect-error
      const transformed = receiver.transformAndValidate(
        agent.context,
        { '@type': 'https://didcomm.org/report-problem/2.0/problem-report', '@id': 'short' },
        connection
      )
      await expect(transformed).rejects.toThrow('Not sending problem report in response to problem report')
      expect(sendMessage).not.toHaveBeenCalled()

      await agent.shutdown()
    })

    describe('invalid message on a DIDComm v2 connection', () => {
      const pingId = '4c1d6c5e-2f44-4a8e-9d3c-1f0b6a7e8d90'
      let agent: Agent

      beforeAll(async () => {
        agent = new Agent(getAgentOptions('ReceiverProblemReportV2Test', {}, {}, undefined, { requireDidcomm: true }))
        await agent.initialize()
      })

      afterAll(async () => {
        await agent.shutdown()
      })

      afterEach(() => {
        vi.restoreAllMocks()
      })

      const transformInvalidPing = async (ping: { '@id': string; '~thread': { thid: string } }) => {
        const sendMessage = vi
          .spyOn(agent.dependencyManager.resolve(DidCommMessageSender), 'sendMessage')
          .mockResolvedValue()
        const receiver = agent.dependencyManager.resolve(DidCommMessageReceiver)

        // @ts-expect-error
        const transformed = receiver.transformAndValidate(
          agent.context,
          { '@type': 'https://didcomm.org/trust-ping/2.0/ping', response_requested: 'yes', ...ping },
          getMockConnection({ didcommVersion: 'v2' })
        )
        await expect(transformed).rejects.toThrow('Error validating message https://didcomm.org/trust-ping/2.0/ping')

        return sendMessage.mock.calls.map(([{ message }]) => message)
      }

      it('answers with a report-problem 2.0 problem report', async () => {
        const [problemReport] = await transformInvalidPing({ '@id': pingId, '~thread': { thid: 'thread-1' } })

        expect(problemReport).toBeInstanceOf(DidCommProblemReportV2Message)
        expect(problemReport).toMatchObject({
          ack: [pingId],
          code: 'e.p.msg.message-parse-failure',
          comment: 'Bad message: {1}',
          args: ['Error validating message https://didcomm.org/trust-ping/2.0/ping'],
        })
        expect(problemReport.thread?.parentThreadId).toBe('thread-1')
      })

      it('uses the message id as pthid when the thid is not valid', async () => {
        const [problemReport] = await transformInvalidPing({ '@id': pingId, '~thread': { thid: `urn:uuid:${pingId}` } })

        expect(problemReport).toMatchObject({ ack: [pingId] })
        expect(problemReport.thread?.parentThreadId).toBe(pingId)
      })

      it('does not answer a message without a valid id', async () => {
        expect(await transformInvalidPing({ '@id': 'bad id!', '~thread': { thid: 'thread-1' } })).toEqual([])
      })
    })
  })
})

describe('DidCommMessageReceiver failure reporting', () => {
  const agentConfig = getAgentConfig('DidCommMessageReceiver')
  const encryptedMessage = { protected: 'base64url', iv: 'base64url', ciphertext: 'base64url', tag: 'base64url' }
  const trustPing = { '@type': DidCommTrustPingMessage.type.messageTypeUri, '@id': 'trust-ping-id' }

  let agentContext: ReturnType<typeof getAgentContext>
  let eventEmitter: EventEmitter
  let envelope: { version: 'v1'; unpack: ReturnType<typeof vi.fn> }
  let dispatcher: { dispatch: ReturnType<typeof vi.fn> }
  let agentContextProvider: { getContextForInboundMessage: ReturnType<typeof vi.fn> }
  let receiver: DidCommMessageReceiver

  beforeEach(() => {
    agentContext = getAgentContext({ agentConfig })
    eventEmitter = new EventEmitter(agentConfig.agentDependencies, new Subject())
    envelope = { version: 'v1', unpack: vi.fn() }
    dispatcher = { dispatch: vi.fn() }
    agentContextProvider = { getContextForInboundMessage: vi.fn().mockResolvedValue(agentContext) }

    const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
    messageHandlerRegistry.registerMessageHandler({ supportedMessages: [DidCommTrustPingMessage], handle: vi.fn() })

    receiver = new DidCommMessageReceiver(
      { getEnvelopeForInbound: vi.fn().mockReturnValue(envelope) } as unknown as DidCommEnvelopeRegistry,
      {} as DidCommTransportService,
      {} as DidCommMessageSender,
      { findByKeys: vi.fn().mockResolvedValue(null) } as unknown as DidCommConnectionService,
      {} as DidCommOutOfBandService,
      {} as DidCommConnectionsModuleConfig,
      dispatcher as unknown as DidCommDispatcher,
      messageHandlerRegistry,
      eventEmitter,
      agentContextProvider as unknown as AgentContextProvider,
      agentConfig.logger
    )
  })

  test('reports a message it cannot decrypt as unreadable', async () => {
    envelope.unpack.mockRejectedValue(new Error('decryption failed'))
    const listener = vi.fn()
    eventEmitter.on(DidCommEventTypes.DidCommMessageProcessingFailed, listener)

    await expect(receiver.receiveMessageAndReportFailure(agentContext, encryptedMessage)).resolves.toBe('unreadable')
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ message: encryptedMessage }) })
    )
  })

  test('reports a message it cannot parse as unreadable', async () => {
    await expect(
      receiver.receiveMessageAndReportFailure(agentContext, { '@type': 'https://didcomm.org/unknown/1.0/message' })
    ).resolves.toBe('unreadable')
  })

  test('reports a message whose handling fails as failed', async () => {
    dispatcher.dispatch.mockRejectedValue(new Error('storage unavailable'))

    await expect(receiver.receiveMessageAndReportFailure(agentContext, trustPing)).resolves.toBe('failed')
  })

  test('reports a message it could not get an agent context for as failed', async () => {
    agentContextProvider.getContextForInboundMessage.mockRejectedValue(new Error('session acquire timeout'))

    await expect(receiver.receiveMessageAndReportFailure(agentContext, trustPing)).resolves.toBe('failed')
  })

  test('processes the message in the given agent context without opening or ending a session', async () => {
    const endSession = vi.spyOn(agentContext, 'endSession')

    await expect(receiver.receiveMessageAndReportFailure(agentContext, trustPing, { agentContext })).resolves.toBe(
      'processed'
    )
    expect(agentContextProvider.getContextForInboundMessage).not.toHaveBeenCalled()
    expect(endSession).not.toHaveBeenCalled()
    expect(dispatcher.dispatch).toHaveBeenCalledWith(expect.objectContaining({ agentContext }))
  })
})
