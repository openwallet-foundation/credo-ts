import { Subject } from 'rxjs'

import type { MockedClassConstructor } from '../../../../tests/types'
import { EventEmitter } from '../../../core/src/agent/EventEmitter'
import { JsonTransformer } from '../../../core/src/utils/JsonTransformer'
import { getAgentConfig, getAgentContext, getMockConnection } from '../../../core/tests/helpers'
import { DidCommDispatcher } from '../DidCommDispatcher'
import type { DidCommAckReceivedEvent } from '../DidCommEvents'
import { DidCommEventTypes } from '../DidCommEvents'
import { DidCommMessage } from '../DidCommMessage'
import { DidCommMessageHandlerRegistry } from '../DidCommMessageHandlerRegistry'
import { DidCommMessageSender } from '../DidCommMessageSender'
import { DidCommModuleConfig } from '../DidCommModuleConfig'
import type { DidCommTransportService } from '../DidCommTransportService'
import { ReturnRouteTypes } from '../decorators/transport/TransportDecorator'
import { DidCommEnvelopeRegistry, type DidCommV1Envelope, type DidCommV2Envelope } from '../envelope'
import { DidCommProblemReportError } from '../errors'
import { getOutboundDidCommMessageContext } from '../getDidCommOutboundMessageContext'
import { DidCommProblemReportMessage, DidCommProblemReportV2Message } from '../messages'
import { DidCommInboundMessageContext, DidCommProblemReportReason } from '../models'
import type { DidCommConnectionRecord } from '../modules/connections'
import { DidCommTrustPingMessageHandler } from '../modules/connections/handlers'
import { DidCommTrustPingV2Message } from '../modules/connections/messages'
import { DidCommDidExchangeRole, DidCommDidExchangeState } from '../modules/connections/models'
import type { DidCommConnectionService, DidCommTrustPingService } from '../modules/connections/services'
import type { DidCommDocumentService } from '../services/DidCommDocumentService'
import type { DidCommVersion } from '../util/didcommVersion'
import { parseMessageType } from '../util/messageType'
import { DummyTransportSession } from './stubs'

vi.mock('../DidCommMessageSender')

class CustomProtocolMessage extends DidCommMessage {
  public readonly type = CustomProtocolMessage.type.messageTypeUri
  public static readonly type = parseMessageType('https://didcomm.org/fake-protocol/1.5/message')

  public constructor(options: { id?: string }) {
    super()

    if (options) {
      this.id = options.id ?? this.generateId()
    }
  }
}

class V1OnlyMessage extends CustomProtocolMessage {
  public readonly supportedDidCommVersions: DidCommVersion[] = ['v1']
}

class V2OnlyMessage extends CustomProtocolMessage {
  public readonly supportedDidCommVersions: DidCommVersion[] = ['v2']
}

class CustomProtocolProblemReportMessage extends DidCommProblemReportMessage {
  public readonly type = CustomProtocolProblemReportMessage.type.messageTypeUri
  public static readonly type = parseMessageType('https://didcomm.org/fake-protocol/1.5/problem-report')
}

describe('DidCommDispatcher', () => {
  const agentConfig = getAgentConfig('DispatcherTest')
  const agentContext = getAgentContext()
  const MessageSenderMock = DidCommMessageSender as MockedClassConstructor<typeof DidCommMessageSender>
  const eventEmitter = new EventEmitter(agentConfig.agentDependencies, new Subject())

  describe('dispatch()', () => {
    it('calls the handle method of the handler', async () => {
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        messageHandlerRegistry,
        agentConfig.logger
      )
      const customProtocolMessage = new CustomProtocolMessage({})
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const mockHandle = vi.fn()
      messageHandlerRegistry.registerMessageHandler({ supportedMessages: [CustomProtocolMessage], handle: mockHandle })

      await dispatcher.dispatch(inboundMessageContext)

      expect(mockHandle).toHaveBeenNthCalledWith(1, inboundMessageContext)
    })

    it('throws an error if no handler for the message could be found', async () => {
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        new DidCommMessageHandlerRegistry(),
        agentConfig.logger
      )
      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const mockHandle = vi.fn()
      messageHandlerRegistry.registerMessageHandler({ supportedMessages: [], handle: mockHandle })

      await expect(dispatcher.dispatch(inboundMessageContext)).rejects.toThrow(
        'Error handling message 55170d10-b91f-4df2-9dcd-6deb4e806c1b with type https://didcomm.org/fake-protocol/1.5/message. The message type is not supported'
      )
    })

    it('logs a message that fails handling as a warning, without the message', async () => {
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        messageHandlerRegistry,
        agentConfig.logger
      )
      const inboundMessageContext = new DidCommInboundMessageContext(new CustomProtocolMessage({}), { agentContext })
      const error = new Error('handler failed')
      messageHandlerRegistry.registerMessageHandler({
        supportedMessages: [CustomProtocolMessage],
        handle: vi.fn().mockRejectedValue(error),
      })
      const warn = vi.spyOn(agentConfig.logger, 'warn')
      const logError = vi.spyOn(agentConfig.logger, 'error')

      await expect(dispatcher.dispatch(inboundMessageContext)).rejects.toThrow(error)

      expect(warn).toHaveBeenCalledWith(
        'Error handling message with type https://didcomm.org/fake-protocol/1.5/message',
        expect.objectContaining({ error, messageId: inboundMessageContext.message.id })
      )
      // The message itself is only logged at debug
      expect(warn.mock.calls[0][1]).not.toHaveProperty('message')
      expect(logError).not.toHaveBeenCalled()
    })

    it.each([
      'https://didcomm.org/report-problem/2.0/problem-report',
      'https://didcomm.org/report-problem/2.1/problem-report',
    ])('does not answer a DIDComm v2 problem report (%s) with a problem report', async (type) => {
      const messageSenderMock = new MessageSenderMock()
      const dispatcher = new DidCommDispatcher(
        messageSenderMock,
        eventEmitter,
        new DidCommMessageHandlerRegistry(),
        agentConfig.logger
      )
      const problemReport = JsonTransformer.fromJSON(
        {
          '@type': type,
          '@id': '7c9de639-c51c-4d60-ab95-103fa613c805',
        },
        DidCommMessage
      )
      const inboundMessageContext = new DidCommInboundMessageContext(problemReport, {
        agentContext,
        connection: vi.fn() as unknown as DidCommConnectionRecord,
      })

      await expect(dispatcher.dispatch(inboundMessageContext)).rejects.toThrow(
        'Not sending problem report in response to problem report'
      )
      expect(messageSenderMock.sendMessage).not.toHaveBeenCalled()
    })

    describe('problem report for a failed message', () => {
      const dispatchFailingMessage = async (connection: DidCommConnectionRecord, error: DidCommProblemReportError) => {
        const messageSenderMock = new MessageSenderMock()
        const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
        messageHandlerRegistry.registerMessageHandler({
          supportedMessages: [CustomProtocolMessage],
          handle: async () => {
            throw error
          },
        })
        const dispatcher = new DidCommDispatcher(
          messageSenderMock,
          eventEmitter,
          messageHandlerRegistry,
          agentConfig.logger
        )
        const message = new CustomProtocolMessage({ id: 'message-1' })
        message.setThread({ threadId: 'thread-1' })

        await dispatcher.dispatch(new DidCommInboundMessageContext(message, { agentContext, connection }))

        expect(messageSenderMock.sendMessage).toHaveBeenCalledTimes(1)
        return vi.mocked(messageSenderMock.sendMessage).mock.calls[0][0].message
      }

      it('sends a report-problem 2.0 problem report on a DIDComm v2 connection', async () => {
        const problemReport = await dispatchFailingMessage(
          getMockConnection({ didcommVersion: 'v2' }),
          new DidCommProblemReportError('boom', { problemCode: DidCommProblemReportReason.MessageParseFailure })
        )

        expect(problemReport).toBeInstanceOf(DidCommProblemReportV2Message)
        expect(problemReport).toMatchObject({
          type: 'https://didcomm.org/report-problem/2.0/problem-report',
          ack: ['message-1'],
          code: 'e.p.msg.message-parse-failure',
          comment: 'Bad message: {1}',
          args: ['boom'],
        })
        expect(problemReport.thread?.parentThreadId).toBe('thread-1')
        expect(problemReport.thread?.threadId).toBeUndefined()
        expect(problemReport.getLocale()).toBe('en')
      })

      it('sends only the e.p.msg code when the problem code is not lower kebab-case', async () => {
        const problemReport = await dispatchFailingMessage(
          getMockConnection({ didcommVersion: 'v2' }),
          new DidCommProblemReportError('boom', { problemCode: 'e.p.me.res.storage' })
        )

        expect(problemReport).toMatchObject({ code: 'e.p.msg', comment: 'Bad message: {1}', args: ['boom'] })
      })

      it('sends a notification 1.0 problem report on a DIDComm v1 connection', async () => {
        const problemReport = await dispatchFailingMessage(
          getMockConnection({ didcommVersion: 'v1' }),
          new DidCommProblemReportError('boom', { problemCode: DidCommProblemReportReason.MessageParseFailure })
        )

        expect(problemReport).toBeInstanceOf(DidCommProblemReportMessage)
        expect(problemReport).toMatchObject({
          type: 'https://didcomm.org/notification/1.0/problem-report',
          description: { en: 'boom', code: 'message-parse-failure' },
        })
        expect(problemReport.thread?.parentThreadId).toBe('message-1')
      })

      it('does not send a problem report when the message id is not a valid pthid', async () => {
        const messageSenderMock = new MessageSenderMock()
        const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
        messageHandlerRegistry.registerMessageHandler({
          supportedMessages: [CustomProtocolMessage],
          handle: async () => {
            throw new DidCommProblemReportError('boom', { problemCode: DidCommProblemReportReason.MessageParseFailure })
          },
        })
        const warn = vi.spyOn(agentConfig.logger, 'warn')
        const dispatcher = new DidCommDispatcher(
          messageSenderMock,
          eventEmitter,
          messageHandlerRegistry,
          agentConfig.logger
        )
        const message = new CustomProtocolMessage({ id: 'urn:uuid:4c1d6c5e-2f44-4a8e-9d3c-1f0b6a7e8d90' })

        await dispatcher.dispatch(
          new DidCommInboundMessageContext(message, {
            agentContext,
            connection: getMockConnection({ didcommVersion: 'v2' }),
          })
        )

        expect(messageSenderMock.sendMessage).not.toHaveBeenCalled()
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not a valid pthid'), expect.anything())
        warn.mockRestore()
      })

      it('keeps a protocol problem report on a DIDComm v2 connection', async () => {
        const error = new DidCommProblemReportError('boom', { problemCode: 'abandoned' })
        error.problemReport = new CustomProtocolProblemReportMessage({ description: { en: 'boom', code: 'abandoned' } })

        const problemReport = await dispatchFailingMessage(getMockConnection({ didcommVersion: 'v2' }), error)

        expect(problemReport).toBe(error.problemReport)
        expect(problemReport.thread?.threadId).toBe('thread-1')
      })
    })

    describe('a message type that supports one DIDComm version', () => {
      const dispatchMessage = (
        message: DidCommMessage,
        context: { connection?: DidCommConnectionRecord; didcommVersion?: DidCommVersion }
      ) => {
        const messageSenderMock = new MessageSenderMock()
        const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
        const handle = vi.fn()
        messageHandlerRegistry.registerMessageHandler({ supportedMessages: [CustomProtocolMessage], handle })
        const dispatcher = new DidCommDispatcher(
          messageSenderMock,
          eventEmitter,
          messageHandlerRegistry,
          agentConfig.logger
        )
        const dispatched = dispatcher.dispatch(new DidCommInboundMessageContext(message, { agentContext, ...context }))
        return { dispatched, handle, sendMessage: vi.mocked(messageSenderMock.sendMessage) }
      }

      it.each([
        ['a v1 message on a v1 connection', V1OnlyMessage, 'v1', 'v1'],
        ['a v2 message on a v2 connection', V2OnlyMessage, 'v2', 'v2'],
        ['a v1 message without an envelope on a v1 connection', V1OnlyMessage, 'v1', undefined],
        ['a v1 message without a connection', V1OnlyMessage, undefined, 'v1'],
      ] as const)('handles %s', async (_, Message, connectionVersion, didcommVersion) => {
        const connection = connectionVersion && getMockConnection({ didcommVersion: connectionVersion })
        const { dispatched, handle } = dispatchMessage(new Message({}), { connection, didcommVersion })

        await dispatched
        expect(handle).toHaveBeenCalledTimes(1)
      })

      it.each([
        ['a v1 message on a v2 connection', V1OnlyMessage, 'v2', 'v2'],
        ['a v1 message without an envelope on a v2 connection', V1OnlyMessage, 'v2', undefined],
        ['a v1 message in a v2 envelope on a v1 connection', V1OnlyMessage, 'v1', 'v2'],
        ['a v2 message on a v1 connection', V2OnlyMessage, 'v1', 'v1'],
        ['a v2 message in a v1 envelope on a v2 connection', V2OnlyMessage, 'v2', 'v1'],
      ] as const)(
        'answers %s with a problem report and does not handle it',
        async (_, Message, connectionVersion, didcommVersion) => {
          const connection = getMockConnection({ didcommVersion: connectionVersion })
          const { dispatched, handle, sendMessage } = dispatchMessage(new Message({}), { connection, didcommVersion })

          await dispatched
          expect(handle).not.toHaveBeenCalled()
          expect(sendMessage).toHaveBeenCalledTimes(1)
          // A v1 envelope gets a notification 1.0 problem report, because the reply can go back in a v1 envelope
          expect(sendMessage.mock.calls[0][0].message).toBeInstanceOf(
            connectionVersion === 'v2' && didcommVersion !== 'v1'
              ? DidCommProblemReportV2Message
              : DidCommProblemReportMessage
          )
        }
      )

      it.each([
        ['a v1 message in a v2 envelope', V1OnlyMessage, 'v2'],
        ['a v2 message in a v1 envelope', V2OnlyMessage, 'v1'],
      ] as const)('rejects %s without a connection', async (_, Message, didcommVersion) => {
        const { dispatched, handle, sendMessage } = dispatchMessage(new Message({}), { didcommVersion })

        await expect(dispatched).rejects.toThrow(`The message type is not supported over DIDComm ${didcommVersion}`)
        expect(handle).not.toHaveBeenCalled()
        expect(sendMessage).not.toHaveBeenCalled()
      })

      it('does not complete a ResponseSent v1 connection when it rejects a trust ping 2.0', async () => {
        const messageSenderMock = new MessageSenderMock()
        const connectionService = { updateState: vi.fn() }
        const trustPingService = { processPing: vi.fn() }
        const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
        messageHandlerRegistry.registerMessageHandler(
          new DidCommTrustPingMessageHandler(
            trustPingService as unknown as DidCommTrustPingService,
            connectionService as unknown as DidCommConnectionService
          )
        )
        const dispatcher = new DidCommDispatcher(
          messageSenderMock,
          eventEmitter,
          messageHandlerRegistry,
          agentConfig.logger
        )
        const connection = getMockConnection({
          state: DidCommDidExchangeState.ResponseSent,
          role: DidCommDidExchangeRole.Responder,
        })

        await dispatcher.dispatch(
          new DidCommInboundMessageContext(new DidCommTrustPingV2Message({}), { agentContext, connection })
        )

        expect(connectionService.updateState).not.toHaveBeenCalled()
        expect(trustPingService.processPing).not.toHaveBeenCalled()
        expect(messageSenderMock.sendMessage).toHaveBeenCalledTimes(1)
      })

      it('answers a v2 message in a v1 envelope on a v2 connection over the return route', async () => {
        const { DidCommMessageSender: RealMessageSender } =
          await vi.importActual<typeof import('../DidCommMessageSender')>('../DidCommMessageSender')
        const v1Envelope = { version: 'v1', pack: vi.fn().mockResolvedValue({ protected: 'v1' }) }
        const v2Envelope = { version: 'v2', supportsPacking: () => true, pack: vi.fn() }
        const config = new DidCommModuleConfig({ didcommVersions: ['v1', 'v2'] })

        const message = new V2OnlyMessage({})
        message.setReturnRouting(ReturnRouteTypes.all)
        const session = new DummyTransportSession('session-1')
        session.keys = { recipientKeys: [], routingKeys: [], senderKey: null }
        session.didcommVersion = 'v1'
        session.inboundMessage = message
        session.send = vi.fn()

        const dispatcher = new DidCommDispatcher(
          new RealMessageSender(
            new DidCommEnvelopeRegistry(
              v1Envelope as unknown as DidCommV1Envelope,
              v2Envelope as unknown as DidCommV2Envelope,
              config
            ),
            { findSessionById: () => session } as unknown as DidCommTransportService,
            config,
            {} as DidCommDocumentService,
            eventEmitter
          ),
          eventEmitter,
          new DidCommMessageHandlerRegistry(),
          agentConfig.logger
        )

        await dispatcher.dispatch(
          new DidCommInboundMessageContext(message, {
            agentContext,
            connection: getMockConnection({ didcommVersion: 'v2' }),
            didcommVersion: 'v1',
            sessionId: session.id,
          })
        )

        expect(v1Envelope.pack.mock.calls[0][1]).toBeInstanceOf(DidCommProblemReportMessage)
        expect(v2Envelope.pack).not.toHaveBeenCalled()
        expect(session.send).toHaveBeenCalledWith(agentContext, { protected: 'v1' })
      })
    })

    it('calls the middleware in the order they are registered', async () => {
      const agentContext = getAgentContext()

      // Replace the DidCommMessageHandlerRegistry instance with a empty one
      agentContext.dependencyManager.registerInstance(
        DidCommMessageHandlerRegistry,
        new DidCommMessageHandlerRegistry()
      )

      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry),
        agentConfig.logger
      )

      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const firstMiddleware = vi.fn().mockImplementation(async (_, next) => next())
      const secondMiddleware = vi.fn()
      agentContext.dependencyManager
        .resolve(DidCommMessageHandlerRegistry)
        .registerMessageHandlerMiddleware(firstMiddleware)
      agentContext.dependencyManager
        .resolve(DidCommMessageHandlerRegistry)
        .registerMessageHandlerMiddleware(secondMiddleware)

      await dispatcher.dispatch(inboundMessageContext)

      expect(firstMiddleware).toHaveBeenCalled()
      expect(secondMiddleware).toHaveBeenCalled()

      // Verify the order of calls
      const firstMiddlewareCallOrder = firstMiddleware.mock.invocationCallOrder[0]
      const secondMiddlewareCallOrder = secondMiddleware.mock.invocationCallOrder[0]
      expect(firstMiddlewareCallOrder).toBeLessThan(secondMiddlewareCallOrder)
    })

    it('calls the middleware in the order they are registered', async () => {
      const agentContext = getAgentContext()

      // Replace the DidCommMessageHandlerRegistry instance with a empty one
      agentContext.dependencyManager.registerInstance(
        DidCommMessageHandlerRegistry,
        new DidCommMessageHandlerRegistry()
      )

      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry),
        agentConfig.logger
      )

      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const firstMiddleware = vi.fn().mockImplementation(async (_, next) => next())
      const secondMiddleware = vi.fn()
      agentContext.dependencyManager
        .resolve(DidCommMessageHandlerRegistry)
        .registerMessageHandlerMiddleware(firstMiddleware)
      agentContext.dependencyManager
        .resolve(DidCommMessageHandlerRegistry)
        .registerMessageHandlerMiddleware(secondMiddleware)

      await dispatcher.dispatch(inboundMessageContext)

      expect(firstMiddleware).toHaveBeenCalled()
      expect(secondMiddleware).toHaveBeenCalled()

      // Verify the order of calls
      const firstMiddlewareCallOrder = firstMiddleware.mock.invocationCallOrder[0]
      const secondMiddlewareCallOrder = secondMiddleware.mock.invocationCallOrder[0]
      expect(firstMiddlewareCallOrder).toBeLessThan(secondMiddlewareCallOrder)
    })

    it('correctly calls the fallback message handler if no message handler is registered for the message type', async () => {
      const agentContext = getAgentContext()

      // Replace the DidCommMessageHandlerRegistry instance with a empty one
      agentContext.dependencyManager.registerInstance(
        DidCommMessageHandlerRegistry,
        new DidCommMessageHandlerRegistry()
      )

      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry),
        agentConfig.logger
      )

      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const fallbackMessageHandler = vi.fn()
      agentContext.dependencyManager
        .resolve(DidCommMessageHandlerRegistry)
        .setFallbackMessageHandler(fallbackMessageHandler)

      await dispatcher.dispatch(inboundMessageContext)

      expect(fallbackMessageHandler).toHaveBeenCalled()
    })

    it('will not call the message handler if the middleware does not call next (intercept incoming message handling)', async () => {
      const agentContext = getAgentContext()

      // Replace the DidCommMessageHandlerRegistry instance with a empty one
      agentContext.dependencyManager.registerInstance(
        DidCommMessageHandlerRegistry,
        new DidCommMessageHandlerRegistry()
      )

      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry),
        agentConfig.logger
      )

      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const mockHandle = vi.fn()
      agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry).registerMessageHandlers([
        {
          supportedMessages: [CustomProtocolMessage],
          handle: mockHandle,
        },
      ])

      const middleware = vi.fn()
      agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry).registerMessageHandlerMiddleware(middleware)
      await dispatcher.dispatch(inboundMessageContext)
      expect(mockHandle).not.toHaveBeenCalled()

      // Not it should call it, as the middleware calls next
      middleware.mockImplementationOnce((_, next) => next())
      await dispatcher.dispatch(inboundMessageContext)
      expect(mockHandle).toHaveBeenCalled()
    })

    it('calls the message handler set by the middleware', async () => {
      const agentContext = getAgentContext()

      // Replace the DidCommMessageHandlerRegistry instance with a empty one
      agentContext.dependencyManager.registerInstance(
        DidCommMessageHandlerRegistry,
        new DidCommMessageHandlerRegistry()
      )

      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry),
        agentConfig.logger
      )

      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, { agentContext })

      const handle = vi.fn()
      const middleware = vi
        .fn()
        .mockImplementationOnce(async (inboundMessageContext: DidCommInboundMessageContext, next) => {
          inboundMessageContext.messageHandler = {
            supportedMessages: [],
            handle: handle,
          }

          await next()
        })

      agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry).registerMessageHandlerMiddleware(middleware)
      await dispatcher.dispatch(inboundMessageContext)
      expect(middleware).toHaveBeenCalled()
      expect(handle).toHaveBeenCalled()
    })

    it('sends the response message set by the middleware', async () => {
      const agentContext = getAgentContext({
        agentConfig,
      })
      const messageSenderMock = new MessageSenderMock()

      // Replace the DidCommMessageHandlerRegistry instance with a empty one
      agentContext.dependencyManager.registerInstance(
        DidCommMessageHandlerRegistry,
        new DidCommMessageHandlerRegistry()
      )

      const dispatcher = new DidCommDispatcher(
        messageSenderMock,
        eventEmitter,
        agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry),
        agentConfig.logger
      )

      const connectionMock = vi.fn() as unknown as DidCommConnectionRecord

      const customProtocolMessage = new CustomProtocolMessage({
        id: '55170d10-b91f-4df2-9dcd-6deb4e806c1b',
      })
      const inboundMessageContext = new DidCommInboundMessageContext(customProtocolMessage, {
        agentContext,
        connection: connectionMock,
      })

      const middleware = vi.fn().mockImplementationOnce(async (inboundMessageContext: DidCommInboundMessageContext) => {
        // We do not call next
        inboundMessageContext.responseMessage = await getOutboundDidCommMessageContext(
          inboundMessageContext.agentContext,
          {
            message: new CustomProtocolMessage({
              id: 'static-id',
            }),
            connectionRecord: inboundMessageContext.connection,
          }
        )
      })

      agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry).registerMessageHandlerMiddleware(middleware)
      await dispatcher.dispatch(inboundMessageContext)
      expect(middleware).toHaveBeenCalled()
      expect(messageSenderMock.sendMessage).toHaveBeenCalledWith({
        inboundMessageContext,
        agentContext,
        associatedRecord: undefined,
        connection: connectionMock,
        message: new CustomProtocolMessage({
          id: 'static-id',
        }),
        outOfBand: undefined,
        serviceParams: undefined,
        sessionId: undefined,
      })
    })

    it('emits the processed event with handled false when a middleware does not call next', async () => {
      const agentContext = getAgentContext()
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      agentContext.dependencyManager.registerInstance(DidCommMessageHandlerRegistry, messageHandlerRegistry)
      const eventEmitter = new EventEmitter(agentConfig.agentDependencies, new Subject())
      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        messageHandlerRegistry,
        agentConfig.logger
      )

      const handle = vi.fn()
      messageHandlerRegistry.registerMessageHandler({ supportedMessages: [CustomProtocolMessage], handle })
      messageHandlerRegistry.registerMessageHandlerMiddleware(vi.fn())

      const listener = vi.fn()
      eventEmitter.on(DidCommEventTypes.DidCommMessageProcessed, listener)

      await dispatcher.dispatch(new DidCommInboundMessageContext(new CustomProtocolMessage({}), { agentContext }))

      expect(handle).not.toHaveBeenCalled()
      expect(listener).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ handled: false }) })
      )
    })

    it('emits the processed event with handled true after the response is sent', async () => {
      const agentContext = getAgentContext({ agentConfig })
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      agentContext.dependencyManager.registerInstance(DidCommMessageHandlerRegistry, messageHandlerRegistry)
      const eventEmitter = new EventEmitter(agentConfig.agentDependencies, new Subject())
      const messageSenderMock = new MessageSenderMock()
      const dispatcher = new DidCommDispatcher(
        messageSenderMock,
        eventEmitter,
        messageHandlerRegistry,
        agentConfig.logger
      )

      messageHandlerRegistry.registerMessageHandler({
        supportedMessages: [CustomProtocolMessage],
        handle: async (inboundMessageContext) =>
          getOutboundDidCommMessageContext(inboundMessageContext.agentContext, {
            message: new CustomProtocolMessage({ id: 'static-id' }),
            connectionRecord: inboundMessageContext.connection,
          }),
      })

      const listener = vi.fn()
      eventEmitter.on(DidCommEventTypes.DidCommMessageProcessed, listener)

      await dispatcher.dispatch(
        new DidCommInboundMessageContext(new CustomProtocolMessage({}), {
          agentContext,
          connection: vi.fn() as unknown as DidCommConnectionRecord,
        })
      )

      expect(listener).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ handled: true }) })
      )
      expect(vi.mocked(messageSenderMock.sendMessage).mock.invocationCallOrder[0]).toBeLessThan(
        listener.mock.invocationCallOrder[0]
      )
    })

    it('emits the ack received event for a message with an ack header before the handler runs', async () => {
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      const eventEmitter = new EventEmitter(agentConfig.agentDependencies, new Subject())
      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        messageHandlerRegistry,
        agentConfig.logger
      )
      const handle = vi.fn()
      messageHandlerRegistry.registerMessageHandler({ supportedMessages: [CustomProtocolMessage], handle })

      const listener = vi.fn()
      eventEmitter.on<DidCommAckReceivedEvent>(DidCommEventTypes.DidCommAckReceived, listener)

      const message = new CustomProtocolMessage({})
      message.ack = ['acked-1', 'acked-2']
      const connection = vi.fn() as unknown as DidCommConnectionRecord
      await dispatcher.dispatch(new DidCommInboundMessageContext(message, { agentContext, connection }))

      expect(listener).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: { message, acknowledgedMessageIds: ['acked-1', 'acked-2'], connection },
        })
      )
      expect(listener.mock.invocationCallOrder[0]).toBeLessThan(handle.mock.invocationCallOrder[0])
    })

    it('does not emit the ack received event for a message without an ack header', async () => {
      const messageHandlerRegistry = new DidCommMessageHandlerRegistry()
      const eventEmitter = new EventEmitter(agentConfig.agentDependencies, new Subject())
      const dispatcher = new DidCommDispatcher(
        new MessageSenderMock(),
        eventEmitter,
        messageHandlerRegistry,
        agentConfig.logger
      )
      messageHandlerRegistry.registerMessageHandler({ supportedMessages: [CustomProtocolMessage], handle: vi.fn() })

      const listener = vi.fn()
      eventEmitter.on(DidCommEventTypes.DidCommAckReceived, listener)

      await dispatcher.dispatch(new DidCommInboundMessageContext(new CustomProtocolMessage({}), { agentContext }))

      expect(listener).not.toHaveBeenCalled()
    })
  })
})
