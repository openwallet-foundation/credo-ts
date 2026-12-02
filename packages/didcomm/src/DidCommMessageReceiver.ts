import type { AgentContext } from '@credo-ts/core'
import {
  type AgentContextProvider,
  areEquivalentDidPeer4Forms,
  CredoError,
  DidRepository,
  DidsApi,
  EventEmitter,
  getDidPeer4ShortFormForEquivalence,
  InjectionSymbols,
  inject,
  injectable,
  JsonTransformer,
  Kms,
  type Logger,
  RecordDuplicateError,
  utils,
} from '@credo-ts/core'
import { DidCommDispatcher, isProblemReportMessageType } from './DidCommDispatcher'
import type { DidCommEnvelopeKey } from './DidCommEnvelopeService'
import type { DidCommMessageProcessingFailedEvent } from './DidCommEvents'
import { DidCommEventTypes } from './DidCommEvents'
import { DidCommMessage } from './DidCommMessage'
import { DidCommMessageHandlerRegistry } from './DidCommMessageHandlerRegistry'
import { DidCommMessageSender } from './DidCommMessageSender'
import type { DidCommTransportSession } from './DidCommTransportService'
import { DidCommTransportService } from './DidCommTransportService'
import type { DidCommEnvelope } from './envelope'
import { DidCommEnvelopeRegistry } from './envelope'
import type { DecryptedDidCommEnvelope } from './envelope/DidCommEnvelope'
import { DidCommProblemReportError } from './errors'
import { DidCommProblemReportMessage, DidCommProblemReportV2Message } from './messages'
import {
  DidCommInboundMessageContext,
  DidCommOutboundMessageContext,
  DidCommProblemReportReason,
  type DidCommRouting,
} from './models'
import {
  DidCommConnectionService,
  DidCommConnectionsModuleConfig,
  DidCommDidExchangeRole,
  DidCommDidExchangeState,
  DidCommHandshakeProtocol,
} from './modules/connections'
import { DidCommConnectionRecord, type DidCommConnectionRecordProps } from './modules/connections/repository'
import { DidCommConnectionMetadataKeys } from './modules/connections/repository/DidCommConnectionMetadataTypes'
import { DidCommDidRotateV2Service } from './modules/connections/services/DidCommDidRotateV2Service'
import { DidCommOutOfBandService } from './modules/oob/DidCommOutOfBandService'
import { DidCommOutOfBandRole, DidCommOutOfBandState } from './modules/oob/domain'
import { DidCommRoutingService, type RemoveRoutingOptions } from './modules/routing/services/DidCommRoutingService'
import type { DidCommEncryptedMessage, DidCommPlaintextMessage } from './types'
import { isDidCommV2SignedMessage } from './util/didcommVersion'
import { isValidJweStructure } from './util/JWE'
import { parseMessageType } from './util/messageType'
import type { DidCommV2KeyAgreementJwk, DidCommV2SignedMessageWire } from './v2'

const FIRST_MESSAGE_CONNECTION_ID_NAMESPACE = '6b238103-2e51-4a24-9fd0-8d4223f63b08'

const firstMessageConnectionId = (ourDid: string, theirDid: string): string =>
  utils.uuidFromName(
    [ourDid, theirDid].map((did) => getDidPeer4ShortFormForEquivalence(did) ?? did).join(' '),
    FIRST_MESSAGE_CONNECTION_ID_NAMESPACE
  )

export interface DidCommReceiveMessageOptions {
  agentContext?: AgentContext
  session?: DidCommTransportSession
  connection?: DidCommConnectionRecord
  contextCorrelationId?: string
  receivedAt?: Date
}

export type DidCommReceiveMessageOutcome = 'processed' | 'unreadable' | 'failed'

interface ReceiveMessageProgress {
  unreadable: boolean
}

// The `to` header comes from the sender, so the entries that are not a string are dropped
const getRecipientDids = (plaintextMessage: DidCommPlaintextMessage): string[] =>
  Array.isArray(plaintextMessage.to) ? plaintextMessage.to.filter((did): did is string => typeof did === 'string') : []

@injectable()
export class DidCommMessageReceiver {
  private envelopeRegistry: DidCommEnvelopeRegistry
  private transportService: DidCommTransportService
  private messageSender: DidCommMessageSender
  private dispatcher: DidCommDispatcher
  private logger: Logger
  private connectionService: DidCommConnectionService
  private outOfBandService: DidCommOutOfBandService
  private connectionsModuleConfig: DidCommConnectionsModuleConfig
  private messageHandlerRegistry: DidCommMessageHandlerRegistry
  private agentContextProvider: AgentContextProvider
  private eventEmitter: EventEmitter

  public constructor(
    envelopeRegistry: DidCommEnvelopeRegistry,
    transportService: DidCommTransportService,
    messageSender: DidCommMessageSender,
    connectionService: DidCommConnectionService,
    outOfBandService: DidCommOutOfBandService,
    connectionsModuleConfig: DidCommConnectionsModuleConfig,
    dispatcher: DidCommDispatcher,
    messageHandlerRegistry: DidCommMessageHandlerRegistry,
    eventEmitter: EventEmitter,
    @inject(InjectionSymbols.AgentContextProvider) agentContextProvider: AgentContextProvider,
    @inject(InjectionSymbols.Logger) logger: Logger
  ) {
    this.envelopeRegistry = envelopeRegistry
    this.transportService = transportService
    this.messageSender = messageSender
    this.connectionService = connectionService
    this.outOfBandService = outOfBandService
    this.connectionsModuleConfig = connectionsModuleConfig
    this.dispatcher = dispatcher
    this.messageHandlerRegistry = messageHandlerRegistry
    this.agentContextProvider = agentContextProvider
    this.eventEmitter = eventEmitter
    this.logger = logger
  }

  /**
   * Receive and handle an inbound DIDComm message. It will determine the agent context, decrypt the message, transform it
   * to it's corresponding message class and finally dispatch it to the dispatcher.
   *
   * @param inboundMessage the message to receive and handle
   */
  public async receiveMessage(inboundMessage: unknown, options: DidCommReceiveMessageOptions = {}) {
    await this.receiveMessageWithProgress(inboundMessage, options, { unreadable: false })
  }

  private async receiveMessageWithProgress(
    inboundMessage: unknown,
    {
      agentContext: providedAgentContext,
      session,
      connection,
      contextCorrelationId,
      receivedAt,
    }: DidCommReceiveMessageOptions,
    progress: ReceiveMessageProgress
  ) {
    this.logger.debug('Agent received message')

    // Determined before any await, so concurrently processed messages can't change which one opened the session
    const isSessionOpeningMessage = session !== undefined && !session.hasReceivedMessage
    if (session) session.hasReceivedMessage = true

    // Find agent context for the inbound message
    const agentContext =
      providedAgentContext ??
      (await this.agentContextProvider.getContextForInboundMessage(inboundMessage, {
        contextCorrelationId,
      }))

    try {
      if (this.isEncryptedMessage(inboundMessage)) {
        await this.receiveEncryptedMessage(agentContext, inboundMessage as DidCommEncryptedMessage, {
          session,
          isSessionOpeningMessage,
          receivedAt,
          progress,
        })
      } else if (isDidCommV2SignedMessage(inboundMessage)) {
        await this.receiveSignedMessage(agentContext, inboundMessage, { connection, receivedAt, progress })
      } else if (this.isPlaintextMessage(inboundMessage)) {
        await this.receivePlaintextMessage(agentContext, inboundMessage, { connection, receivedAt, progress })
      } else {
        progress.unreadable = true
        throw new CredoError('Unable to parse incoming message: unrecognized format')
      }
    } finally {
      // Always end the session for the agent context after handling the message.
      if (!providedAgentContext) await agentContext.endSession()
    }
  }

  public async receiveMessageAndReportFailure(
    agentContext: AgentContext,
    inboundMessage: unknown,
    options: DidCommReceiveMessageOptions = {}
  ): Promise<DidCommReceiveMessageOutcome> {
    const progress = { unreadable: false }
    try {
      await this.receiveMessageWithProgress(inboundMessage, options, progress)
      return 'processed'
    } catch (error) {
      // A warning, as it's mostly the sender's message that is wrong. Services log their own failures as errors
      this.logger.warn('Failed to process message', { error })
      const processingError =
        error instanceof Error
          ? error
          : new CredoError('Failed to process message', { cause: new Error(String(error)) })

      try {
        this.eventEmitter.emit<DidCommMessageProcessingFailedEvent>(agentContext, {
          type: DidCommEventTypes.DidCommMessageProcessingFailed,
          payload: {
            error: processingError,
            message: inboundMessage,
            connection: options.connection,
            contextCorrelationId: options.contextCorrelationId,
            receivedAt: options.receivedAt,
          },
        })
      } catch (eventError) {
        this.logger.error('Failed to emit message processing failure event', {
          error: eventError,
          processingError,
        })
      }
      return progress.unreadable ? 'unreadable' : 'failed'
    }
  }

  private async receivePlaintextMessage(
    agentContext: AgentContext,
    plaintextMessage: DidCommPlaintextMessage,
    {
      connection,
      receivedAt,
      progress,
    }: { connection?: DidCommConnectionRecord; receivedAt?: Date; progress: ReceiveMessageProgress }
  ) {
    const message = await this.markUnreadableOnError(progress, () =>
      this.transformAndValidate(agentContext, plaintextMessage)
    )
    const messageContext = new DidCommInboundMessageContext(message, { connection, agentContext, receivedAt })
    await this.dispatcher.dispatch(messageContext)
  }

  private async receiveSignedMessage(
    agentContext: AgentContext,
    signedMessage: DidCommV2SignedMessageWire,
    {
      connection,
      receivedAt,
      progress,
    }: { connection?: DidCommConnectionRecord; receivedAt?: Date; progress: ReceiveMessageProgress }
  ) {
    const { plaintextMessage, signerDid } = await this.markUnreadableOnError(progress, async () => {
      this.envelopeRegistry.assertVersionEnabled(signedMessage)
      const envelope = this.envelopeRegistry.getEnvelopeForDidCommVersion('v2')
      return envelope.unpackSigned(agentContext, signedMessage)
    })

    // Trust comes from the signature, not from the transport that delivered the message:
    // https://identity.foundation/didcomm-messaging/spec/v2.1/#transports
    if (connection) {
      if (!connection.theirDid || !areEquivalentDidPeer4Forms(connection.theirDid, signerDid)) {
        throw new CredoError(
          `DIDComm v2 signed message signer '${signerDid}' is not the peer of connection '${connection.id}'`
        )
      }
    } else {
      const to = getRecipientDids(plaintextMessage)
      const found = await this.findConnectionByDids(agentContext, signerDid, to)

      // DIDComm v2.1 DID Rotation: messages sent before a rotation that arrive after it MUST be ignored
      if (found && this.isSupersededTheirDid(found, signerDid)) {
        this.logger.debug('Ignoring v2 signed message from a superseded peer DID', {
          connectionId: found.id,
          senderDid: signerDid,
        })
        return
      }

      // Nothing but `to` ties a signature to a recipient, so a message signed for someone else gets no connection:
      // https://identity.foundation/didcomm-messaging/spec/v2.1/#didcomm-signed-messages
      const isSignedForUs = [found?.did, ...(found?.previousDids ?? [])].some(
        (ourDid) => ourDid !== undefined && to.some((did) => areEquivalentDidPeer4Forms(did, ourDid))
      )
      const signerIsPeer = found?.theirDid !== undefined && areEquivalentDidPeer4Forms(found.theirDid, signerDid)
      // As for encrypted messages, only a ready connection reaches the handlers
      connection = found?.isReady && signerIsPeer && isSignedForUs ? found : undefined
      if (found && !connection) {
        this.logger.debug('Processing v2 signed message without its connection', {
          connectionId: found.id,
          senderDid: signerDid,
          signerIsPeer,
          isSignedForUs,
        })
      }
    }

    const message = await this.markUnreadableOnError(progress, () =>
      this.transformAndValidate(agentContext, plaintextMessage, connection)
    )
    const messageContext = new DidCommInboundMessageContext(message, {
      connection,
      senderDid: signerDid,
      agentContext,
      receivedAt,
      didcommVersion: 'v2',
    })
    await this.dispatcher.dispatch(messageContext)
  }

  private async receiveEncryptedMessage(
    agentContext: AgentContext,
    encryptedMessage: DidCommEncryptedMessage,
    {
      session,
      isSessionOpeningMessage,
      receivedAt,
      progress,
    }: {
      session?: DidCommTransportSession
      isSessionOpeningMessage: boolean
      receivedAt?: Date
      progress: ReceiveMessageProgress
    }
  ) {
    const { envelope, decryptedMessage } = await this.markUnreadableOnError(progress, async () => {
      const envelope = this.envelopeRegistry.getEnvelopeForInbound(encryptedMessage)
      return { envelope, decryptedMessage: await this.decryptMessage(agentContext, envelope, encryptedMessage) }
    })
    const { plaintextMessage, senderKey, recipientKey, authenticatedSenderDid, recipientDid } = decryptedMessage

    this.logger.info(
      `Received message with type '${plaintextMessage['@type']}', recipient key ${recipientKey?.fingerprint} and sender key ${senderKey?.fingerprint}`
    )
    this.logger.debug(`Contents of received message with type '${plaintextMessage['@type']}'`, plaintextMessage)

    const { connection, linkedByFromPrior, linkedBySupersededKey } = await this.findConnection(
      agentContext,
      decryptedMessage
    )
    // The peer that ends the relationship may authenticate as the DID it ends, so it is still the peer for this message
    const theirDidBeforeFromPrior = connection?.theirDid
    const wasReadyBeforeFromPrior = connection?.isReady

    if (connection) {
      // DIDComm v2.1 DID Rotation: messages sent before a rotation that arrive after it MUST be ignored
      if (
        authenticatedSenderDid &&
        (linkedBySupersededKey || this.isSupersededTheirDid(connection, authenticatedSenderDid))
      ) {
        this.logger.debug('Ignoring v2 message from a superseded peer DID', {
          connectionId: connection.id,
          senderDid: authenticatedSenderDid,
        })
        await session?.close()
        return
      }

      const didRotateV2Service = agentContext.dependencyManager.resolve(DidCommDidRotateV2Service)
      const fromPriorJws = plaintextMessage.from_prior as string | undefined
      if (fromPriorJws) {
        const result = await didRotateV2Service.processFromPrior(
          agentContext,
          connection,
          fromPriorJws,
          authenticatedSenderDid
        )
        // A from_prior applied before says nothing about who sent this copy of it
        if (result !== 'applied' && linkedByFromPrior) {
          this.logger.warn('Dropping v2 message tied to a connection only by a from_prior that changed nothing', {
            connectionId: connection.id,
          })
          await session?.close()
          return
        }
      }

      const inboundTo = getRecipientDids(plaintextMessage)
      if (inboundTo.length) {
        await didRotateV2Service.clearPendingRotationIfAcknowledged(agentContext, connection, inboundTo)
      }
    }

    // A v1 connection is selected by the sender key. A v2 connection can also be selected by a from_prior,
    // which is a bearer JWT and proves nothing about who sent this envelope, so the connection only goes
    // with the message when the authcrypt sender is its peer once the from_prior is applied.
    const senderIsPeer =
      envelope.version === 'v1' ||
      (authenticatedSenderDid !== undefined &&
        [connection?.theirDid, theirDidBeforeFromPrior].some(
          (did) => did !== undefined && areEquivalentDidPeer4Forms(did, authenticatedSenderDid)
        ))
    const peerConnection = senderIsPeer ? connection : null
    if (connection && !senderIsPeer) {
      this.logger.debug('Processing v2 message without its connection, the sender is not the peer', {
        connectionId: connection.id,
        senderDid: authenticatedSenderDid,
      })
    }

    const message = await this.markUnreadableOnError(progress, () =>
      this.transformAndValidate(agentContext, plaintextMessage, peerConnection)
    )
    if (authenticatedSenderDid && recipientDid && peerConnection?.isReady) {
      await this.outOfBandService.processHandshakeReuseV2(agentContext, peerConnection, message, recipientDid)
    }

    // A termination in the from_prior abandons the connection, but the message that carries it is still handled
    const terminatesConnection = Boolean(wasReadyBeforeFromPrior && peerConnection && !peerConnection.isReady)

    // A v1 envelope carries Ed25519 keys, a v2 envelope carries key agreement keys; the context names each kind
    const sender = splitEnvelopeKey(senderKey)
    const recipient = splitEnvelopeKey(recipientKey)
    const messageContext = new DidCommInboundMessageContext(message, {
      // Only make the connection available in message context if the connection is ready
      // To prevent unwanted usage of unready connections. Connections can still be retrieved from
      // Storage if the specific protocol allows an unready connection to be used.
      connection: peerConnection && (peerConnection.isReady || terminatesConnection) ? peerConnection : undefined,
      terminatesConnection,
      senderKey: sender.ed25519Key,
      recipientKey: recipient.ed25519Key,
      senderKeyAgreementKey: sender.keyAgreementKey,
      recipientKeyAgreementKey: recipient.keyAgreementKey,
      senderDid: authenticatedSenderDid,
      recipientDid,
      agentContext,
      receivedAt,
      encryptedMessage,
      didcommVersion: envelope.version,
    })

    // We want to save a session if there is a chance of returning outbound message via inbound transport.
    // That can happen when inbound message has `return_route` set to `all` or `thread`.
    // If `return_route` defines just `thread`, we decide later whether to use session according to outbound message `threadId`.
    if (senderKey && recipientKey && message.hasAnyReturnRoute() && session) {
      this.logger.debug(`Storing session for inbound message '${message.id}'`)

      session.keys = await envelope.buildReturnRouteKeys(agentContext, {
        senderKey,
        recipientKey,
        plaintextMessage,
        connection: peerConnection ?? undefined,
      })
      session.didcommVersion = envelope.version
      session.inboundMessage = message
      // We allow unready connections to be attached to the session as we want to be able to
      // use return routing to make connections. This is especially useful for creating connections
      // with mediators when you don't have a public endpoint yet.
      session.connectionId = peerConnection?.id
      messageContext.sessionId = session.id
      this.transportService.saveSession(session)
    }
    // No need to keep the session open if we're not going to respond to the message. Only the message
    // that opened the session closes it, as the other agent may already have sent messages over it that
    // do expect a response.
    else if (session && isSessionOpeningMessage) {
      await session.close()
    }

    await this.dispatcher.dispatch(messageContext)
  }

  private async markUnreadableOnError<T>(progress: ReceiveMessageProgress, read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (error) {
      progress.unreadable = true
      throw error
    }
  }

  /**
   * Decrypt a message with the envelope implementation resolved for its wire format.
   *
   * @param message the received inbound message to decrypt
   */
  private async decryptMessage(
    agentContext: AgentContext,
    envelope: DidCommEnvelope,
    message: DidCommEncryptedMessage
  ): Promise<DecryptedDidCommEnvelope> {
    try {
      return await envelope.unpack(agentContext, message)
    } catch (error) {
      this.logger.warn('Error while decrypting message', {
        error,
        errorMessage: error instanceof Error ? error.message : error,
      })
      this.logger.debug('Contents of message that failed decrypting', { encryptedMessage: message })
      throw error
    }
  }

  private isPlaintextMessage(message: unknown): message is DidCommPlaintextMessage {
    if (typeof message !== 'object' || message == null) {
      return false
    }
    // If the message has a @type field we assume the message is in plaintext and it is not encrypted.
    return '@type' in message
  }

  private isEncryptedMessage(message: unknown): message is DidCommEncryptedMessage {
    // If the message does has valid JWE structure, we can assume the message is encrypted.
    return isValidJweStructure(message)
  }

  private async transformAndValidate(
    agentContext: AgentContext,
    plaintextMessage: DidCommPlaintextMessage,
    connection?: DidCommConnectionRecord | null
  ): Promise<DidCommMessage> {
    let message: DidCommMessage
    try {
      message = await this.transformMessage(plaintextMessage)
    } catch (error) {
      if (connection) await this.sendProblemReportMessage(agentContext, error.message, connection, plaintextMessage)
      throw error
    }
    return message
  }

  private isSupersededTheirDid(connection: DidCommConnectionRecord, senderDid: string): boolean {
    if (connection.theirDid && areEquivalentDidPeer4Forms(connection.theirDid, senderDid)) return false
    return connection.previousTheirDids.some((did) => areEquivalentDidPeer4Forms(did, senderDid))
  }

  private async findConnection(
    agentContext: AgentContext,
    decryptedMessage: DecryptedDidCommEnvelope
  ): Promise<{
    connection: DidCommConnectionRecord | null
    linkedByFromPrior?: boolean
    linkedBySupersededKey?: boolean
  }> {
    const { plaintextMessage, recipientKey, senderKey, authenticatedSenderDid } = decryptedMessage

    // DIDComm v2: an anoncrypt `from` is unauthenticated, so only the authcrypt sender selects a connection.
    const from = authenticatedSenderDid
    const to = getRecipientDids(plaintextMessage)
    const fromPriorJws = plaintextMessage.from_prior as string | undefined

    if (from !== undefined) {
      const byDids = await this.findConnectionByDids(agentContext, from, to)
      if (byDids) return { connection: byDids }

      // Fallback: try findByKeys. With v1 connections + v2 envelope, findByTheirDid can fail in edge cases.
      // With v2 OOB, findByKeys may work if DidRecords exist for the keys. DID record tags index
      // X25519 and P-256/P-384 fingerprints too, so v2 key-agreement keys can match.
      if (recipientKey && senderKey) {
        const connection = await this.connectionService.findByKeys(agentContext, { senderKey, recipientKey })
        if (connection) {
          const keyOwner = await agentContext.dependencyManager
            .resolve(DidRepository)
            .findReceivedDidByRecipientKey(agentContext, senderKey)
          return {
            connection,
            linkedBySupersededKey: keyOwner !== null && this.isSupersededTheirDid(connection, keyOwner.did),
          }
        }
      }
    }

    const recipient = decryptedMessage.recipientDid

    // Connection lookup is by (ourDid, priorDid) pair per V2.
    if (fromPriorJws && recipient) {
      const didRotateV2Service = agentContext.dependencyManager.resolve(DidCommDidRotateV2Service)
      const { iss } = await didRotateV2Service.verifyFromPrior(agentContext, fromPriorJws)
      const byPair = await this.connectionService.findByDids(agentContext, { ourDid: recipient, theirDid: iss })
      if (byPair) return { connection: byPair, linkedByFromPrior: true }

      for (const alias of await didRotateV2Service.getAlsoKnownAs(agentContext, iss)) {
        const byAlias = await this.connectionService.findByDids(agentContext, { ourDid: recipient, theirDid: alias })
        if (byAlias && (await didRotateV2Service.isVerifiedAlias(agentContext, iss, alias))) {
          return { connection: byAlias, linkedByFromPrior: true }
        }
      }
    }

    if (from !== undefined && recipient && this.connectionsModuleConfig.autoCreateConnectionOnFirstMessage) {
      const [recipientDidRecord] = await agentContext.resolve(DidsApi).getCreatedDids({ did: recipient })
      // Match every form of the DID (did:peer:4 short and long) so a sender cannot pick the untracked one.
      const recipientDids = recipientDidRecord
        ? [recipientDidRecord.did, ...(recipientDidRecord.getTags().alternativeDids ?? [])]
        : [recipient]
      // https://identity.foundation/didcomm-messaging/spec/v2.1/#invitation
      const pthid: unknown = plaintextMessage['~thread']?.pthid
      // Not yet validated, and a non-string value would reach the storage query as an operator
      const invitedRecord =
        typeof pthid === 'string'
          ? await this.outOfBandService.findCreatedByRecipientDid(agentContext, recipientDids, pthid)
          : null
      if (pthid !== undefined && !invitedRecord) {
        this.logger.warn('First message names no out-of-band invitation awaiting a response', {
          pthid,
          senderDid: from,
        })
      }
      const isImplicitInvitation =
        !invitedRecord &&
        recipientDidRecord !== undefined &&
        (await this.isImplicitInvitationDid(agentContext, recipientDids))
      // Tolerates a peer that omits the pthid: a DID that is no implicit invitation was created for one invitation at most
      const outOfBandRecord =
        invitedRecord ??
        (isImplicitInvitation
          ? null
          : await this.outOfBandService.findCreatedByRecipientDid(agentContext, recipientDids))
      if (outOfBandRecord) {
        // Inviter receives first message → Responder (so retrieveServicesByConnection uses theirDid parse fallback)
        // Spec privacy: for reusable invitations, the invitation DID is shared across every
        // accepter; rotate to a per-pair DID before our first outbound. The from_prior JWT
        // attached to the next outbound message notifies the peer about the linkage.
        const { connection, created } = await this.createFirstMessageConnection(
          agentContext,
          {
            protocol: DidCommHandshakeProtocol.None,
            role: DidCommDidExchangeRole.Responder,
            state: DidCommDidExchangeState.Completed,
            theirDid: from,
            did: recipient,
            outOfBandId: outOfBandRecord.id,
            // Keeps the DID an implicit invitation once its invitations are deleted (isImplicitInvitationDid)
            invitationDid: outOfBandRecord.getTags().sharedRecipientDid ? recipient : undefined,
            didcommVersion: 'v2',
          },
          outOfBandRecord.reusable
        )
        if (created && !outOfBandRecord.reusable) {
          await this.outOfBandService.updateState(agentContext, outOfBandRecord, DidCommOutOfBandState.Done)
        }
        return { connection }
      }

      if (isImplicitInvitation) {
        // Always rotate to a per-pair DID
        const { connection } = await this.createFirstMessageConnection(
          agentContext,
          {
            protocol: DidCommHandshakeProtocol.None,
            role: DidCommDidExchangeRole.Responder,
            state: DidCommDidExchangeState.Completed,
            theirDid: from,
            did: recipient,
            invitationDid: recipient,
            didcommVersion: 'v2',
          },
          true
        )
        return { connection }
      }

      // A first message that raced the one which used up a single-use invitation finds it Done
      const racedConnection = await this.connectionService.findById(
        agentContext,
        firstMessageConnectionId(recipient, from)
      )
      if (racedConnection?.theirDid && areEquivalentDidPeer4Forms(racedConnection.theirDid, from)) {
        return { connection: racedConnection }
      }
    }

    // v1: use sender/recipient keys
    if (!recipientKey || !senderKey) return { connection: null }
    return { connection: await this.connectionService.findByKeys(agentContext, { senderKey, recipientKey }) }
  }

  /**
   * Find the connection with a peer DID. Several connections can share one `theirDid`, such as
   * several implicit sessions to one did:web, so our DID from the plaintext `to` picks between them.
   */
  private async findConnectionByDids(
    agentContext: AgentContext,
    theirDid: string,
    to?: string[]
  ): Promise<DidCommConnectionRecord | null> {
    if (to?.length) {
      const byPair = await this.connectionService.findByDids(agentContext, { ourDid: to[0], theirDid })
      if (byPair) return byPair
    }

    try {
      return await this.connectionService.findByTheirDid(agentContext, theirDid)
    } catch (error) {
      if (!(error instanceof RecordDuplicateError)) throw error

      const candidates = await this.connectionService.findAllByQuery(agentContext, { theirDid })
      const byOurDid = to?.length ? candidates.find((c) => c.did === to[0]) : undefined
      return byOurDid ?? (candidates.length === 1 ? candidates[0] : null)
    }
  }

  private async isImplicitInvitationDid(agentContext: AgentContext, dids: string[]): Promise<boolean> {
    const sharedInvitations = await this.outOfBandService.findAllByQuery(
      agentContext,
      {
        role: DidCommOutOfBandRole.Sender,
        $or: dids.map((recipientDid) => ({ recipientDid })),
        sharedRecipientDid: true,
      },
      { limit: 1 }
    )
    // ourDid invitations share the DID, so connections it is ours on (such as one to a public DID) do not make it pairwise
    if (sharedInvitations.length > 0) return true
    const invitations = await this.outOfBandService.findAllByQuery(
      agentContext,
      { role: DidCommOutOfBandRole.Sender, $or: dids.map((recipientDid) => ({ recipientDid })) },
      { limit: 1 }
    )
    if (invitations.length > 0) return false

    const connections = await this.connectionService.findAllByQuery(agentContext, {
      $or: dids.flatMap((ourDid) => [{ did: ourDid }, { previousDids: [ourDid] }]),
    })
    // Connections it opened as an implicit invitation, or that got it from the app as ourDid or toDid, do not make it pairwise
    return connections.every(({ invitationDid, metadata }) =>
      [invitationDid, ...(metadata.get(DidCommConnectionMetadataKeys.SharedDid)?.dids ?? [])].some(
        (did) => did !== undefined && dids.includes(did)
      )
    )
  }

  // First messages from one peer that are processed at the same time, also on agent instances sharing
  // one database, all derive this id, so storage keeps a single connection. The connection is saved
  // already rotated, so a concurrent message never loads a copy from before the rotation and saves it back.
  private async createFirstMessageConnection(
    agentContext: AgentContext,
    props: DidCommConnectionRecordProps & { did: string; theirDid: string },
    rotate: boolean
  ): Promise<{ connection: DidCommConnectionRecord; created: boolean }> {
    const connection = new DidCommConnectionRecord({
      ...props,
      id: firstMessageConnectionId(props.did, props.theirDid),
    })
    const routing = rotate ? await this.rotateInviterDidForV2OOB(agentContext, connection) : undefined

    for (;;) {
      try {
        return {
          connection: await this.connectionService.createConnection(agentContext, connection, true),
          created: true,
        }
      } catch (error) {
        if (!(error instanceof RecordDuplicateError)) throw error
      }

      const existing = await this.connectionService.getById(agentContext, connection.id)
      if (existing.theirDid && areEquivalentDidPeer4Forms(existing.theirDid, props.theirDid)) {
        if (routing && connection.did) await this.discardUnusedDid(agentContext, connection.did, routing)
        return { connection: existing, created: false }
      }

      // The connection on this id moved off this DID pair (rotation or hangup). Open a new connection rather than drop
      // the message, so a peer that lost its state can reconnect. Chaining the id keeps racing first messages together.
      connection.id = utils.uuidFromName(existing.id, FIRST_MESSAGE_CONNECTION_ID_NAMESPACE)
    }
  }

  /**
   * Generate a fresh per-pair peer DID for a v2 connection that was auto-created from a
   * reusable or implicit OOB invitation, and write `from_prior` rotation metadata so the
   * next outbound message announces the rotation. The connection is not saved.
   */
  private async rotateInviterDidForV2OOB(
    agentContext: AgentContext,
    connection: DidCommConnectionRecord
  ): Promise<DidCommRouting | undefined> {
    try {
      const routingService = agentContext.dependencyManager.resolve(DidCommRoutingService)
      const routing = await routingService.getRouting(agentContext, {})
      const didRotateV2Service = agentContext.dependencyManager.resolve(DidCommDidRotateV2Service)
      await didRotateV2Service.rotateOurDid(agentContext, connection, { routing, save: false })
      return routing
    } catch (error) {
      this.logger.warn('Failed to rotate inviter DID for v2 OOB connection; continuing with invitation DID', {
        connectionId: connection.id,
        error: error instanceof Error ? error.message : String(error),
      })
      return undefined
    }
  }

  private async discardUnusedDid(agentContext: AgentContext, did: string, routing: DidCommRouting): Promise<void> {
    const keys = routing.keyAgreementKey ? [routing.recipientKey, routing.keyAgreementKey] : [routing.recipientKey]
    try {
      if (routing.mediatorId) {
        const routingService = agentContext.dependencyManager.resolve(DidCommRoutingService)
        await routingService.removeRouting(agentContext, {
          recipientKeys: keys as RemoveRoutingOptions['recipientKeys'],
          mediatorId: routing.mediatorId,
          did,
        })
      }

      const didRepository = agentContext.dependencyManager.resolve(DidRepository)
      const didRecord = await didRepository.findCreatedDid(agentContext, did)
      if (didRecord) await didRepository.delete(agentContext, didRecord)

      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      for (const key of keys) await kms.deleteKey({ keyId: key.keyId, backend: key.kmsBackend })
    } catch (error) {
      this.logger.warn('Failed to clean up the unused DID of a duplicate first message connection', {
        did,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * Transform an plaintext DIDComm message into it's corresponding message class. Will look at all message types in the registered handlers.
   *
   * @param message the plaintext message for which to transform the message in to a class instance
   */
  private async transformMessage(message: DidCommPlaintextMessage): Promise<DidCommMessage> {
    const messageType = message['@type']
    const MessageClass = this.messageHandlerRegistry.getMessageClassForMessageType(messageType) ?? DidCommMessage

    // Cast the plain JSON object to specific instance of Message extended from DidCommMessage
    let messageTransformed: DidCommMessage
    try {
      messageTransformed = JsonTransformer.fromJSON(message, MessageClass)
    } catch (error) {
      this.logger.warn(`Error validating message ${message['@type']}`, { errors: error })
      this.logger.debug(`Contents of message ${message['@type']} that failed validating`, { message })
      throw new DidCommProblemReportError(`Error validating message ${message['@type']}`, {
        problemCode: DidCommProblemReportReason.MessageParseFailure,
      })
    }
    return messageTransformed
  }

  /**
   * Send the problem report message (https://didcomm.org/notification/1.0/problem-report, or
   * https://didcomm.org/report-problem/2.0/problem-report on DIDComm v2 connections) to the recipient.
   * @param message error message to send
   * @param connection connection to send the message to
   * @param plaintextMessage received inbound message
   */
  private async sendProblemReportMessage(
    agentContext: AgentContext,
    message: string,
    connection: DidCommConnectionRecord,
    plaintextMessage: DidCommPlaintextMessage
  ) {
    const messageType = parseMessageType(plaintextMessage['@type'])
    if (isProblemReportMessageType(messageType)) {
      throw new CredoError(`Not sending problem report in response to problem report: ${message}`)
    }
    const problemReportMessage = new DidCommProblemReportMessage({
      description: {
        en: message,
        code: DidCommProblemReportReason.MessageParseFailure,
      },
    })
    problemReportMessage.setThread({
      parentThreadId: plaintextMessage['@id'],
    })
    let outboundProblemReport: DidCommMessage = problemReportMessage
    if (connection.didcommVersion === 'v2') {
      const problemReportV2 = DidCommProblemReportV2Message.fromProblemReportMessage(problemReportMessage, {
        id: plaintextMessage['@id'],
        threadId: plaintextMessage['~thread']?.thid,
      })
      if (!problemReportV2) return
      outboundProblemReport = problemReportV2
    }
    const outboundMessageContext = new DidCommOutboundMessageContext(outboundProblemReport, {
      agentContext,
      connection,
    })
    if (outboundMessageContext) {
      await this.messageSender.sendMessage(outboundMessageContext)
    }
  }
}

/** A v1 envelope carries Ed25519 keys, a v2 envelope carries key agreement keys. */
function splitEnvelopeKey(key: DidCommEnvelopeKey | undefined): {
  ed25519Key?: Kms.PublicJwk<Kms.Ed25519PublicJwk>
  keyAgreementKey?: DidCommV2KeyAgreementJwk
} {
  if (!key) return {}
  if (key.is(Kms.Ed25519PublicJwk)) return { ed25519Key: key }
  return { keyAgreementKey: key as DidCommV2KeyAgreementJwk }
}
