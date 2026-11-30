import { Subject } from 'rxjs'
import type { SubjectMessage } from '../../../../../../tests/transport/SubjectInboundTransport'
import { SubjectInboundTransport } from '../../../../../../tests/transport/SubjectInboundTransport'
import { SubjectOutboundTransport } from '../../../../../../tests/transport/SubjectOutboundTransport'
import { Agent } from '../../../../../core/src/agent/Agent'
import type { AgentDependencies } from '../../../../../core/src/agent/AgentDependencies'
import type { InitConfig } from '../../../../../core/src/types'
import { sleep } from '../../../../../core/src/utils/sleep'
import { getAgentOptions, waitForBasicMessage } from '../../../../../core/tests/helpers'
import { DidCommModule } from '../../../DidCommModule'
import type { DidCommModuleConfigOptions } from '../../../DidCommModuleConfig'
import { DidCommConnectionRecord, DidCommHandshakeProtocol } from '../../connections'
import { DidCommMediatorPickupStrategy } from '../DidCommMediatorPickupStrategy'
import { DidCommMediationState } from '../models/DidCommMediationState'
import { DidCommMediationRepository } from '../repository'
import { DidCommMediationRecipientService } from '../services'

const getRecipientAgentOptions = (
  useDidKeyInProtocols = true,
  inMemory = true,
  didCommModuleConfig: DidCommModuleConfigOptions = {}
) =>
  getAgentOptions(
    'Mediation: Recipient',
    {
      mediationRecipient: {
        mediatorPickupStrategy: DidCommMediatorPickupStrategy.PickUpV1,
      },
      useDidKeyInProtocols,
      ...didCommModuleConfig,
    },
    undefined,
    undefined,
    { requireDidcomm: true, inMemory }
  )
const getMediatorAgentOptions = (useDidKeyInProtocols = true) =>
  getAgentOptions(
    'Mediation: Mediator',
    {
      endpoints: ['rxjs:mediator'],
      useDidKeyInProtocols,
      mediator: { autoAcceptMediationRequests: true },
    },
    {},
    {},
    { requireDidcomm: true }
  )

const senderAgentOptions = () =>
  getAgentOptions(
    'Mediation: Sender',
    {
      endpoints: ['rxjs:sender'],
    },
    undefined,
    undefined,
    { requireDidcomm: true }
  )

describe('mediator establishment', () => {
  let recipientAgent: Agent<ReturnType<typeof getRecipientAgentOptions>['modules']>
  let mediatorAgent: Agent<ReturnType<typeof getMediatorAgentOptions>['modules']>
  let senderAgent: Agent<ReturnType<typeof senderAgentOptions>['modules']>

  afterEach(async () => {
    await recipientAgent?.shutdown()
    await mediatorAgent?.shutdown()
    await senderAgent?.shutdown()
  })

  const e2eMediationTest = async (
    mediatorAgentOptions: {
      readonly config: InitConfig
      readonly dependencies: AgentDependencies
      modules: ReturnType<typeof getMediatorAgentOptions>['modules']
    },
    recipientAgentOptions: {
      config: InitConfig
      dependencies: AgentDependencies
      modules: ReturnType<typeof getRecipientAgentOptions>['modules']
    }
  ) => {
    const mediatorMessages = new Subject<SubjectMessage>()
    const recipientMessages = new Subject<SubjectMessage>()
    const senderMessages = new Subject<SubjectMessage>()

    const subjectMap = {
      'rxjs:mediator': mediatorMessages,
      'rxjs:sender': senderMessages,
    }

    // Initialize mediatorReceived message
    mediatorAgent = new Agent(mediatorAgentOptions)
    mediatorAgent.didcomm.registerOutboundTransport(new SubjectOutboundTransport(subjectMap))
    mediatorAgent.didcomm.registerInboundTransport(new SubjectInboundTransport(mediatorMessages))
    await mediatorAgent.initialize()

    // Create connection to use for recipient
    const mediatorOutOfBandRecord = await mediatorAgent.didcomm.oob.createInvitation({
      label: 'mediator invitation',
      handshake: true,
      handshakeProtocols: [DidCommHandshakeProtocol.Connections],
    })

    // Initialize recipient with mediation connections invitation
    recipientAgent = new Agent({
      ...recipientAgentOptions,

      modules: {
        ...recipientAgentOptions.modules,
        didcomm: new DidCommModule({
          // @ts-expect-error
          ...recipientAgentOptions.modules.didcomm.config.options,
          transports: {
            inbound: [new SubjectInboundTransport(recipientMessages)],
            outbound: [new SubjectOutboundTransport(subjectMap)],
          },
          mediationRecipient: {
            mediatorPickupStrategy: DidCommMediatorPickupStrategy.PickUpV1,
            mediatorInvitationUrl: mediatorOutOfBandRecord.outOfBandInvitation.toUrl({
              domain: 'https://example.com/ssi',
            }),
          },
        }),
      },
    })
    await recipientAgent.initialize()

    const recipientMediator = await recipientAgent.didcomm.mediationRecipient.findDefaultMediator()
    if (!recipientMediator) {
      throw new Error('expected recipientMediator')
    }
    const recipientMediatorConnection = await recipientAgent.didcomm.connections.getById(recipientMediator.connectionId)

    expect(recipientMediatorConnection).toBeInstanceOf(DidCommConnectionRecord)
    expect(recipientMediatorConnection?.isReady).toBe(true)

    const [mediatorRecipientConnection] = await mediatorAgent.didcomm.connections.findAllByOutOfBandId(
      mediatorOutOfBandRecord.id
    )
    expect(mediatorRecipientConnection?.isReady).toBe(true)

    expect(mediatorRecipientConnection).toBeConnectedWith(recipientMediatorConnection)
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    expect(recipientMediatorConnection).toBeConnectedWith(mediatorRecipientConnection!)

    expect(recipientMediator?.state).toBe(DidCommMediationState.Granted)

    // Initialize sender agent
    senderAgent = new Agent(senderAgentOptions())
    senderAgent.didcomm.registerOutboundTransport(new SubjectOutboundTransport(subjectMap))
    senderAgent.didcomm.registerInboundTransport(new SubjectInboundTransport(senderMessages))
    await senderAgent.initialize()

    const recipientOutOfBandRecord = await recipientAgent.didcomm.oob.createInvitation({
      label: 'mediator invitation',
      handshake: true,
      handshakeProtocols: [DidCommHandshakeProtocol.Connections],
    })
    const recipientInvitation = recipientOutOfBandRecord.outOfBandInvitation

    let { connectionRecord: senderRecipientConnection } = await senderAgent.didcomm.oob.receiveInvitationFromUrl(
      recipientInvitation.toUrl({ domain: 'https://example.com/ssi' }),
      { label: 'senderAgent' }
    )

    if (!senderRecipientConnection) {
      throw new Error('expected senderRecipientConnection')
    }
    senderRecipientConnection = await senderAgent.didcomm.connections.returnWhenIsConnected(
      senderRecipientConnection.id
    )

    let [recipientSenderConnection] = await recipientAgent.didcomm.connections.findAllByOutOfBandId(
      recipientOutOfBandRecord.id
    )
    expect(recipientSenderConnection).toBeConnectedWith(senderRecipientConnection)
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    expect(senderRecipientConnection).toBeConnectedWith(recipientSenderConnection!)
    expect(recipientSenderConnection?.isReady).toBe(true)
    expect(senderRecipientConnection.isReady).toBe(true)

    recipientSenderConnection = await recipientAgent.didcomm.connections.returnWhenIsConnected(
      recipientSenderConnection?.id
    )

    const message = 'hello, world'
    await senderAgent.didcomm.basicMessages.sendMessage(senderRecipientConnection.id, message)

    const basicMessage = await waitForBasicMessage(recipientAgent, {
      content: message,
    })

    // polling interval is 100ms, so 500ms should be enough to make sure no messages are sent
    await recipientAgent.didcomm.mediationRecipient.stopMessagePickup()
    await sleep(500)

    expect(basicMessage.content).toBe(message)
  }

  test(`Mediation end-to-end flow
        1. Start mediator agent and create invitation
        2. Start recipient agent with mediatorConnectionsInvite from mediator
        3. Assert mediator and recipient are connected and mediation state is Granted
        4. Start sender agent and create connection with recipient
        5. Assert endpoint in recipient invitation for sender is mediator endpoint
        6. Send basic message from sender to recipient and assert it is received on the recipient side
`, async () => {
    await e2eMediationTest(getMediatorAgentOptions(), getRecipientAgentOptions())
  })

  test('Mediation end-to-end flow (not using did:key)', async () => {
    await e2eMediationTest(getMediatorAgentOptions(false), getRecipientAgentOptions(false))
  })

  test('restart recipient agent and create connection through mediator after recipient agent is restarted', async () => {
    const mediatorMessages = new Subject<SubjectMessage>()
    const recipientMessages = new Subject<SubjectMessage>()
    const senderMessages = new Subject<SubjectMessage>()

    const subjectMap = {
      'rxjs:mediator': mediatorMessages,
      'rxjs:sender': senderMessages,
    }

    // Initialize mediator
    mediatorAgent = new Agent(getMediatorAgentOptions())
    mediatorAgent.didcomm.registerOutboundTransport(new SubjectOutboundTransport(subjectMap))
    mediatorAgent.didcomm.registerInboundTransport(new SubjectInboundTransport(mediatorMessages))
    await mediatorAgent.initialize()

    // Create connection to use for recipient
    const mediatorOutOfBandRecord = await mediatorAgent.didcomm.oob.createInvitation({
      label: 'mediator invitation',
      handshake: true,
      handshakeProtocols: [DidCommHandshakeProtocol.Connections],
    })

    const recipientAgentOptions = getRecipientAgentOptions(undefined, false, {
      transports: {
        inbound: [new SubjectInboundTransport(recipientMessages)],
        outbound: [new SubjectOutboundTransport(subjectMap)],
      },
      mediationRecipient: {
        mediatorInvitationUrl: mediatorOutOfBandRecord.outOfBandInvitation.toUrl({
          domain: 'https://example.com/ssi',
        }),
        mediatorPickupStrategy: DidCommMediatorPickupStrategy.PickUpV1,
      },
    })
    // Initialize recipient with mediation connections invitation
    recipientAgent = new Agent(recipientAgentOptions)
    await recipientAgent.initialize()

    const recipientMediator = await recipientAgent.didcomm.mediationRecipient.findDefaultMediator()
    if (!recipientMediator) {
      throw new Error('expected recipientMediator')
    }

    const recipientMediatorConnection = await recipientAgent.didcomm.connections.getById(recipientMediator.connectionId)
    expect(recipientMediatorConnection.isReady).toBe(true)

    const [mediatorRecipientConnection] = await mediatorAgent.didcomm.connections.findAllByOutOfBandId(
      mediatorOutOfBandRecord.id
    )
    expect(mediatorRecipientConnection.isReady).toBe(true)
    expect(mediatorRecipientConnection).toBeConnectedWith(recipientMediatorConnection)
    expect(recipientMediatorConnection).toBeConnectedWith(mediatorRecipientConnection)
    expect(recipientMediator.state).toBe(DidCommMediationState.Granted)

    await recipientAgent.didcomm.mediationRecipient.stopMessagePickup()

    // Restart recipient agent
    await recipientAgent.shutdown()
    await recipientAgent.initialize()

    // Initialize sender agent
    senderAgent = new Agent(senderAgentOptions())
    senderAgent.didcomm.registerOutboundTransport(new SubjectOutboundTransport(subjectMap))
    senderAgent.didcomm.registerInboundTransport(new SubjectInboundTransport(senderMessages))
    await senderAgent.initialize()

    const recipientOutOfBandRecord = await recipientAgent.didcomm.oob.createInvitation({
      label: 'mediator invitation',
      handshake: true,
      handshakeProtocols: [DidCommHandshakeProtocol.Connections],
    })
    const recipientInvitation = recipientOutOfBandRecord.outOfBandInvitation

    let { connectionRecord: senderRecipientConnection } = await senderAgent.didcomm.oob.receiveInvitationFromUrl(
      recipientInvitation.toUrl({ domain: 'https://example.com/ssi' }),
      { label: 'alice' }
    )

    if (!senderRecipientConnection) {
      throw new Error('expected senderRecipientConnection')
    }
    senderRecipientConnection = await senderAgent.didcomm.connections.returnWhenIsConnected(
      senderRecipientConnection.id
    )
    const [recipientSenderConnection] = await recipientAgent.didcomm.connections.findAllByOutOfBandId(
      recipientOutOfBandRecord.id
    )
    expect(recipientSenderConnection).toBeConnectedWith(senderRecipientConnection)
    // biome-ignore lint/style/noNonNullAssertion: no explanation
    expect(senderRecipientConnection).toBeConnectedWith(recipientSenderConnection!)

    expect(recipientSenderConnection?.isReady).toBe(true)
    expect(senderRecipientConnection.isReady).toBe(true)

    const message = 'hello, world'
    await senderAgent.didcomm.basicMessages.sendMessage(senderRecipientConnection.id, message)

    const basicMessage = await waitForBasicMessage(recipientAgent, {
      content: message,
    })

    expect(basicMessage.content).toBe(message)

    await recipientAgent.didcomm.mediationRecipient.stopMessagePickup()
  })
})

describe('DidCommMediationRecipientApi provision', () => {
  const agents: Array<{ shutdown(): Promise<void> }> = []

  afterEach(async () => {
    for (const agent of agents.splice(0)) {
      await agent.shutdown()
    }
  })

  async function connectRecipientToMediator() {
    const mediatorMessages = new Subject<SubjectMessage>()
    const recipientMessages = new Subject<SubjectMessage>()
    const subjectMap = { 'rxjs:mediator': mediatorMessages }

    const mediatorAgent = new Agent(getMediatorAgentOptions())
    mediatorAgent.didcomm.registerOutboundTransport(new SubjectOutboundTransport(subjectMap))
    mediatorAgent.didcomm.registerInboundTransport(new SubjectInboundTransport(mediatorMessages))
    await mediatorAgent.initialize()
    agents.push(mediatorAgent)

    const mediatorOutOfBandRecord = await mediatorAgent.didcomm.oob.createInvitation({
      label: 'mediator invitation',
      handshake: true,
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
    })

    // Without a mediator invitation in the config, provision only runs when the test calls it
    const recipientAgent = new Agent(
      getRecipientAgentOptions(undefined, undefined, {
        transports: {
          inbound: [new SubjectInboundTransport(recipientMessages)],
          outbound: [new SubjectOutboundTransport(subjectMap)],
        },
      })
    )
    await recipientAgent.initialize()
    agents.push(recipientAgent)

    const { connectionRecord } = await recipientAgent.didcomm.oob.receiveInvitation(
      mediatorOutOfBandRecord.outOfBandInvitation,
      { label: 'recipient' }
    )
    if (!connectionRecord) {
      throw new Error('expected connectionRecord')
    }
    const mediatorConnection = await recipientAgent.didcomm.connections.returnWhenIsConnected(connectionRecord.id)

    return { mediatorAgent, recipientAgent, mediatorConnection }
  }

  test('requests mediation again when an earlier request was never granted', async () => {
    const { mediatorAgent, recipientAgent, mediatorConnection } = await connectRecipientToMediator()
    // Saved but never sent, like a request whose send failed
    const { mediationRecord: neverGranted } = await recipientAgent.dependencyManager
      .resolve(DidCommMediationRecipientService)
      .createRequest(recipientAgent.context, mediatorConnection)

    const mediation = await recipientAgent.didcomm.mediationRecipient.provision(mediatorConnection)

    expect(mediation.id).not.toBe(neverGranted.id)
    expect(mediation.state).toBe(DidCommMediationState.Granted)
    expect(await recipientAgent.didcomm.mediationRecipient.findByConnectionId(mediatorConnection.id)).toMatchObject({
      id: mediation.id,
    })
    expect(await recipientAgent.didcomm.mediationRecipient.findDefaultMediator()).toMatchObject({ id: mediation.id })
    expect(
      await mediatorAgent.dependencyManager.resolve(DidCommMediationRepository).getAll(mediatorAgent.context)
    ).toHaveLength(1)
  })

  test('sets a mediation granted after its wait timed out as the default', async () => {
    const { mediatorAgent, recipientAgent, mediatorConnection } = await connectRecipientToMediator()
    // Granted without becoming the default, like a grant that arrived after provision stopped waiting
    const grantedLate = await recipientAgent.didcomm.mediationRecipient.requestAndAwaitGrant(mediatorConnection)

    const mediation = await recipientAgent.didcomm.mediationRecipient.provision(mediatorConnection)

    expect(mediation.id).toBe(grantedLate.id)
    expect(await recipientAgent.didcomm.mediationRecipient.findDefaultMediator()).toMatchObject({ id: grantedLate.id })
    expect(
      await mediatorAgent.dependencyManager.resolve(DidCommMediationRepository).getAll(mediatorAgent.context)
    ).toHaveLength(1)
  })
})
