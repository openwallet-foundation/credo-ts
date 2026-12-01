import { Kms, TypedArrayEncoder } from '@credo-ts/core'
import type { MockedClassConstructor } from '../../../../../../tests/types'
import { EventEmitter } from '../../../../../core/src/agent/EventEmitter'
import { JsonEncoder } from '../../../../../core/src/utils/JsonEncoder'
import { getAgentContext, getMockConnection } from '../../../../../core/tests/helpers'
import { DidCommInboundMessageContext } from '../../../models'
import { DidCommTrustPingEventTypes } from '../DidCommTrustPingEvents'
import { DidCommTrustPingMessageHandler, DidCommTrustPingResponseMessageHandler } from '../handlers'
import {
  DidCommTrustPingMessage,
  DidCommTrustPingResponseMessage,
  DidCommTrustPingResponseV2Message,
  DidCommTrustPingV2Message,
} from '../messages'
import { DidCommDidExchangeState } from '../models'
import { DidCommConnectionService, DidCommTrustPingService } from '../services'

// The key the envelope proved as the sender, which assertReadyConnection requires
const testSenderKey = Kms.PublicJwk.fromPublicKey({
  kty: 'OKP',
  crv: 'Ed25519',
  publicKey: TypedArrayEncoder.fromBase58('8HH5gYEeNc3z7PYXmd54d4x6qAfCNrqQqEB3nS7Zfu7K'),
}) as Kms.PublicJwk<Kms.Ed25519PublicJwk>

vi.mock('../../../../../core/src/agent/EventEmitter')
vi.mock('../services/DidCommConnectionService')
const EventEmitterMock = EventEmitter as MockedClassConstructor<typeof EventEmitter>
const ConnectionServiceMock = DidCommConnectionService as MockedClassConstructor<typeof DidCommConnectionService>

const agentContext = getAgentContext()

const v1EncryptedMessage = {
  protected: JsonEncoder.toBase64Url({ enc: 'xchacha20poly1305_ietf', typ: 'JWM/1.0', alg: 'Authcrypt' }),
  iv: 'iv',
  ciphertext: 'ciphertext',
  tag: 'tag',
}

const v2EncryptedMessage = {
  protected: JsonEncoder.toBase64Url({ alg: 'ECDH-1PU+A256KW', enc: 'A256CBC-HS512' }),
  recipients: [],
  iv: 'iv',
  ciphertext: 'ciphertext',
  tag: 'tag',
}

describe('DidCommTrustPingService', () => {
  let eventEmitter: EventEmitter
  let connectionService: DidCommConnectionService
  let trustPingHandler: DidCommTrustPingMessageHandler
  let trustPingResponseHandler: DidCommTrustPingResponseMessageHandler

  beforeEach(() => {
    eventEmitter = new EventEmitterMock()
    connectionService = new ConnectionServiceMock()
    const trustPingService = new DidCommTrustPingService(eventEmitter)
    trustPingHandler = new DidCommTrustPingMessageHandler(trustPingService, connectionService)
    trustPingResponseHandler = new DidCommTrustPingResponseMessageHandler(trustPingService)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('ping', () => {
    it('answers a trust ping 2.0 on a v2 connection with a 2.0 ping-response', async () => {
      const connection = getMockConnection({ state: DidCommDidExchangeState.Completed, didcommVersion: 'v2' })
      const ping = new DidCommTrustPingV2Message({})

      const outboundMessageContext = await trustPingHandler.handle(
        new DidCommInboundMessageContext(ping, {
          senderKey: testSenderKey,
          agentContext,
          connection,
          encryptedMessage: v2EncryptedMessage,
        })
      )

      expect(outboundMessageContext?.message).toBeInstanceOf(DidCommTrustPingResponseV2Message)
      expect(outboundMessageContext?.message.threadId).toBe(ping.id)
      expect(eventEmitter.emit).toHaveBeenCalledWith(agentContext, {
        type: DidCommTrustPingEventTypes.DidCommTrustPingReceivedEvent,
        payload: { connectionRecord: connection, message: ping },
      })
    })

    it('answers a trust ping 1.0 on a v1 connection with a 1.0 ping_response', async () => {
      const connection = getMockConnection({ state: DidCommDidExchangeState.Completed })
      const ping = new DidCommTrustPingMessage({})

      const outboundMessageContext = await trustPingHandler.handle(
        new DidCommInboundMessageContext(ping, {
          senderKey: testSenderKey,
          agentContext,
          connection,
          encryptedMessage: v1EncryptedMessage,
        })
      )

      expect(outboundMessageContext?.message).toBeInstanceOf(DidCommTrustPingResponseMessage)
      expect(outboundMessageContext?.message.threadId).toBe(ping.id)
    })

    it('does not answer a trust ping 2.0 with response_requested false', async () => {
      const connection = getMockConnection({ state: DidCommDidExchangeState.Completed, didcommVersion: 'v2' })
      const ping = new DidCommTrustPingV2Message({ responseRequested: false })

      const outboundMessageContext = await trustPingHandler.handle(
        new DidCommInboundMessageContext(ping, { senderKey: testSenderKey, agentContext, connection })
      )

      expect(outboundMessageContext).toBeUndefined()
      expect(eventEmitter.emit).toHaveBeenCalledTimes(1)
    })
  })

  describe('ping-response', () => {
    it('emits a 2.0 ping-response received on a v2 connection', async () => {
      const connection = getMockConnection({ state: DidCommDidExchangeState.Completed, didcommVersion: 'v2' })
      const response = new DidCommTrustPingResponseV2Message({ threadId: 'ping-id' })

      await trustPingResponseHandler.handle(
        new DidCommInboundMessageContext(response, { senderKey: testSenderKey, agentContext, connection })
      )

      expect(eventEmitter.emit).toHaveBeenCalledWith(agentContext, {
        type: DidCommTrustPingEventTypes.DidCommTrustPingResponseReceivedEvent,
        payload: { connectionRecord: connection, message: response },
      })
    })
  })
})
