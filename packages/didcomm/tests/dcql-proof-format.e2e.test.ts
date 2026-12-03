import type {
  DcqlCredentialsForRequest,
  DcqlQuery,
  GetTrustedIssuersForVerification,
  JsonObject,
  JwkDidCreateOptions,
  VerificationSigner,
  W3cV2CredentialStatusOptions,
  W3cV2SdJwtVerifiableCredential,
} from '@credo-ts/core'
import {
  Agent,
  ClaimFormat,
  CREDENTIALS_CONTEXT_V2_URL,
  CREDENTIALS_UNDEFINED_TERMS_V2_URL,
  DcqlService,
  DidCommV1Service,
  DidDocument,
  DidDocumentBuilder,
  DidKey,
  DidsApi,
  getEd25519VerificationKey2018,
  IndyAgentService,
  JsonEncoder,
  JsonTransformer,
  JwsService,
  JwtPayload,
  Kms,
  SdJwtVcModule,
  SdJwtVcRecord,
  TypedArrayEncoder,
  W3cV2Credential,
  W3cV2CredentialRecord,
  W3cV2EnvelopedVerifiableCredential,
  W3cV2Presentation,
  W3cV2SdJwtCredentialService,
  W3cV2SdJwtVerifiablePresentation,
} from '@credo-ts/core'
import type { CreateDidKidVerificationMethodReturn, EventReplaySubject } from '../../core/tests'
import {
  createDidKidVerificationMethod,
  getAgentOptions,
  makeConnection,
  setupEventReplaySubjects,
  setupSubjectTransports,
  trustDids,
  waitForCredentialRecordSubject,
  waitForProofExchangeRecordSubject,
} from '../../core/tests'
import type {
  DcqlPresentationAttachment,
  DcqlRequestAttachment,
  DidCommMessage,
  DidCommProofExchangeRecord,
  DidCommVerificationTypes,
  DidCommVersion,
} from '../src'
import {
  DidCommCredentialEventTypes,
  DidCommCredentialState,
  DidCommCredentialV2Protocol,
  DidCommDcqlProofFormatService,
  DidCommDocumentService,
  DidCommEnvelopeService,
  DidCommHandshakeProtocol,
  DidCommMessageReceiver,
  DidCommMessageSender,
  DidCommModule,
  DidCommOutboundMessageContext,
  DidCommProofEventTypes,
  DidCommProofState,
  DidCommProofV2Protocol,
  DidCommRoutingService,
  DidCommW3cV2SdJwtCredentialFormatService,
  ServiceDecorator,
} from '../src'

const VCT = 'https://credentials.example.com/identity_credential'

const statusLists: Record<string, string> = {}
const statusListFetcher = vi.fn(async (uri: string) => statusLists[uri])

const getModules = (endpoint: string, didcommVersions?: DidCommVersion[]) =>
  ({
    sdJwtVc: new SdJwtVcModule({ customStatusListFetcher: statusListFetcher }),
    didcomm: new DidCommModule({
      endpoints: [endpoint],
      didcommVersions,
      connections: { autoAcceptConnections: true },
      credentials: {
        credentialProtocols: [
          new DidCommCredentialV2Protocol({ credentialFormats: [new DidCommW3cV2SdJwtCredentialFormatService()] }),
        ],
      },
      proofs: {
        proofProtocols: [new DidCommProofV2Protocol({ proofFormats: [new DidCommDcqlProofFormatService()] })],
      },
    }),
  }) as const

type DcqlAgent = Agent<ReturnType<typeof getModules>>
type Plaintext = Record<string, unknown>

const unpacked: Plaintext[] = []

const originalUnpack = DidCommEnvelopeService.prototype.unpackMessage
vi.spyOn(DidCommEnvelopeService.prototype, 'unpackMessage').mockImplementation(async function (
  this: DidCommEnvelopeService,
  ...args: Parameters<DidCommEnvelopeService['unpackMessage']>
) {
  const result = await originalUnpack.apply(this, args)
  unpacked.push(structuredClone(result.plaintextMessage))
  return result
})

const findPlaintext = (threadId: string, typeSuffix: string): Plaintext => {
  const plaintext = unpacked.find((message) => {
    const thread = message['~thread'] as { thid?: string } | undefined
    return (message['@type'] as string).endsWith(typeSuffix) && (thread?.thid ?? message['@id']) === threadId
  })
  if (!plaintext) throw new Error(`No ${typeSuffix} message unpacked for thread ${threadId}`)
  return plaintext
}

const decodeJwt = (jwt: string): { header: unknown; payload: unknown } => {
  const [header, payload] = jwt.split('.')
  return { header: JsonEncoder.fromBase64Url(header), payload: JsonEncoder.fromBase64Url(payload) }
}

const decodeDisclosures = (disclosures: string[]): Array<[string, string, unknown]> =>
  disclosures.filter(Boolean).map((disclosure) => JsonEncoder.fromBase64Url(disclosure) as [string, string, unknown])

describe('DCQL proof format over a DIDComm connection', () => {
  let verifierAgent: DcqlAgent
  let holderAgent: DcqlAgent
  let verifierReplay: EventReplaySubject
  let holderReplay: EventReplaySubject
  let verifierConnectionId: string
  let verifierDid: string
  let holderDid: string
  let recipientKey: Kms.PublicJwk<Kms.Ed25519PublicJwk>
  let recipientKeyDid: string
  let issuerKdv: CreateDidKidVerificationMethodReturn
  let holderKdv: CreateDidKidVerificationMethodReturn
  let statusListUri: string

  beforeAll(async () => {
    verifierAgent = new Agent(
      getAgentOptions('DCQL verifier', {}, {}, getModules('rxjs:dcql-verifier'), { requireDidcomm: true })
    )
    holderAgent = new Agent(
      getAgentOptions('DCQL holder', {}, {}, getModules('rxjs:dcql-holder'), { requireDidcomm: true })
    )

    setupSubjectTransports([verifierAgent, holderAgent])
    await verifierAgent.initialize()
    await holderAgent.initialize()
    ;[verifierReplay, holderReplay] = setupEventReplaySubjects(
      [verifierAgent, holderAgent],
      [DidCommCredentialEventTypes.DidCommCredentialStateChanged, DidCommProofEventTypes.ProofStateChanged]
    )

    const [verifierConnection, holderConnection] = await makeConnection(verifierAgent, holderAgent)
    expect(holderConnection.theirDid).toBe(verifierConnection.did)
    verifierConnectionId = verifierConnection.id
    verifierDid = verifierConnection.did as string
    holderDid = holderConnection.did as string
    const [verifierService] = await holderAgent.dependencyManager
      .resolve(DidCommDocumentService)
      .resolveServicesFromDid(holderAgent.context, verifierDid)
    expect(verifierService.recipientKeys).toHaveLength(1)
    recipientKey = verifierService.recipientKeys[0]
    recipientKeyDid = new DidKey(recipientKey).did

    issuerKdv = await createDidKidVerificationMethod(verifierAgent.context)
    verifierAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
    holderAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
    holderKdv = await createDidKidVerificationMethod(holderAgent.context)

    statusListUri = 'https://status.example.com/1'
    const signer = { method: 'did', didUrl: issuerKdv.kid } as const
    const { statusList } = await verifierAgent.tokenStatusList.createTokenStatusList<'jwt'>({
      format: 'jwt',
      signer,
      alg: 'EdDSA',
      statusList: { statusListLength: 16, bitsPerStatus: 1 },
      statusListUri,
    })
    const revoked = await verifierAgent.tokenStatusList.updateTokenStatusList<'jwt'>({
      format: 'jwt',
      token: statusList,
      status: { index: 1, status: 1 },
      signer,
      alg: 'EdDSA',
    })
    statusLists[statusListUri] = revoked.statusList
  })

  afterAll(async () => {
    await verifierAgent?.shutdown()
    await holderAgent?.shutdown()
  })

  const requestAndPresent = async (
    dcqlQuery: DcqlRequestAttachment['dcql_query']
  ): Promise<{ request: DcqlRequestAttachment; vpToken: DcqlPresentationAttachment['vp_token'] }> => {
    const verifierRecord = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      willConfirm: true,
      proofFormats: { dcql: { dcqlQuery } },
    })
    const threadId = verifierRecord.threadId

    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })
    await holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })

    const verifierPresentationRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId,
      state: DidCommProofState.PresentationReceived,
    })
    expect(verifierPresentationRecord.isVerified).toBe(true)

    const verifierDoneRecord = await verifierAgent.didcomm.proofs.acceptPresentation({
      proofExchangeRecordId: verifierPresentationRecord.id,
    })
    expect(verifierDoneRecord.state).toBe(DidCommProofState.Done)
    await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.Done })

    const formatData = await verifierAgent.didcomm.proofs.getFormatData(verifierPresentationRecord.id)
    const request = formatData.request?.dcql as DcqlRequestAttachment
    const presentation = formatData.presentation?.dcql as DcqlPresentationAttachment
    expect(request.audience).toBe(`didcomm:${verifierDid}`)
    expect(request.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const requestMessage = findPlaintext(threadId, '/request-presentation')
    const presentationMessage = findPlaintext(threadId, '/presentation')
    expect(requestMessage.formats).toEqual([expect.objectContaining({ format: 'didcomm/dcql-request@v1.0' })])
    expect(presentationMessage.formats).toEqual([expect.objectContaining({ format: 'didcomm/dcql-presentation@v1.0' })])

    return { request, vpToken: presentation.vp_token }
  }

  test('dc+sd-jwt: present given_name and family_name', async () => {
    const sdJwtVc = await verifierAgent.sdJwtVc.sign({
      issuer: { method: 'did', didUrl: issuerKdv.kid },
      holder: { method: 'did', didUrl: holderKdv.kid },
      payload: { vct: VCT, given_name: 'Erika', family_name: 'Mustermann', address: { locality: 'Berlin' } },
      disclosureFrame: { _sd: ['given_name', 'family_name'], address: { _sd: ['locality'] } },
    })
    expect(sdJwtVc.payload.iss).toBe(issuerKdv.did)
    expect(sdJwtVc.payload.cnf).toEqual({ kid: holderKdv.kid })
    await holderAgent.sdJwtVc.store({
      record: SdJwtVcRecord.fromSdJwtVc(holderAgent.sdJwtVc.fromCompact(sdJwtVc.compact)),
    })

    const { request, vpToken } = await requestAndPresent({
      credentials: [
        {
          id: 'pid',
          format: 'dc+sd-jwt',
          meta: { vct_values: [VCT] },
          claims: [{ path: ['given_name'] }, { path: ['family_name'] }],
        },
      ],
    })

    const [, ...rest] = vpToken.pid[0].split('~')
    const kbJwt = decodeJwt(rest[rest.length - 1])
    const disclosures = decodeDisclosures(rest.slice(0, -1))
    expect(disclosures.map(([, name, value]) => [name, value]).sort()).toEqual([
      ['family_name', 'Mustermann'],
      ['given_name', 'Erika'],
    ])
    expect(kbJwt.header).toMatchObject({ typ: 'kb+jwt' })
    expect(kbJwt.payload).toMatchObject({ nonce: request.nonce, aud: request.audience, sd_hash: expect.any(String) })
  })

  test('vc+sd-jwt: present credentialSubject.name of an RFC 0881 credential', async () => {
    const offerRecord = await verifierAgent.didcomm.credentials.offerCredential({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      credentialFormats: {
        w3cV2SdJwt: {
          credential: {
            '@context': ['https://www.w3.org/ns/credentials/v2'],
            type: ['VerifiableCredential', 'ExampleNameCredential'],
            issuer: issuerKdv.did,
            validFrom: new Date().toISOString(),
            credentialSubject: { name: 'John', age: '25' },
          },
          bindingRequired: true,
          disclosureFrame: { credentialSubject: { _sd: ['name', 'age'] } },
          didCommSignedAttachmentBinding: { algsSupported: ['EdDSA'], didMethodsSupported: ['key'] },
        },
      },
    })
    const credentialThreadId = offerRecord.threadId
    const holderOfferRecord = await waitForCredentialRecordSubject(holderReplay, {
      threadId: credentialThreadId,
      state: DidCommCredentialState.OfferReceived,
    })
    await holderAgent.didcomm.credentials.acceptOffer({
      credentialExchangeRecordId: holderOfferRecord.id,
      credentialFormats: { w3cV2SdJwt: { didCommSignedAttachment: { kid: holderKdv.kid } } },
    })
    const issuerRequestRecord = await waitForCredentialRecordSubject(verifierReplay, {
      threadId: credentialThreadId,
      state: DidCommCredentialState.RequestReceived,
    })
    await verifierAgent.didcomm.credentials.acceptRequest({
      credentialExchangeRecordId: issuerRequestRecord.id,
      credentialFormats: { w3cV2SdJwt: {} },
    })
    const holderCredentialRecord = await waitForCredentialRecordSubject(holderReplay, {
      threadId: credentialThreadId,
      state: DidCommCredentialState.CredentialReceived,
    })
    await holderAgent.didcomm.credentials.acceptCredential({ credentialExchangeRecordId: holderCredentialRecord.id })
    await waitForCredentialRecordSubject(verifierReplay, {
      threadId: credentialThreadId,
      state: DidCommCredentialState.Done,
    })

    const { request, vpToken } = await requestAndPresent({
      credentials: [
        {
          id: 'name',
          format: 'vc+sd-jwt',
          meta: { type_values: [['VerifiableCredential', 'ExampleNameCredential']] },
          claims: [{ path: ['credentialSubject', 'name'] }],
        },
      ],
    })

    const [vpJwt, vpDisclosures] = vpToken.name[0].split('~')
    expect(vpDisclosures).toBe('')
    const vp = decodeJwt(vpJwt) as {
      header: Record<string, unknown>
      payload: { verifiableCredential: Array<{ id: string }> } & Record<string, unknown>
    }
    expect(vp.header).toMatchObject({ typ: 'vp+sd-jwt', kid: holderKdv.kid })
    expect(vp.payload).toMatchObject({
      '@context': ['https://www.w3.org/ns/credentials/v2', 'https://www.w3.org/ns/credentials/undefined-terms/v2'],
      holder: holderKdv.did,
      nonce: request.nonce,
      aud: request.audience,
      iat: expect.any(Number),
    })

    const [credentialJwt, ...credentialDisclosures] = vp.payload.verifiableCredential[0].id
      .slice('data:application/vc+sd-jwt,'.length)
      .split('~')
    const credentialPayload = decodeJwt(credentialJwt).payload as { cnf: { kid: string } }
    expect(vp.header.kid).toBe(credentialPayload.cnf.kid)
    const disclosures = decodeDisclosures(credentialDisclosures)
    expect(disclosures.map(([, name, value]) => [name, value])).toEqual([['name', 'John']])
  })

  const signSdJwtVc = async (payload: { vct: string; status?: JsonObject }, holderBinding = true): Promise<string> => {
    const { compact } = await verifierAgent.sdJwtVc.sign({
      issuer: { method: 'did', didUrl: issuerKdv.kid },
      holder: holderBinding ? { method: 'did', didUrl: holderKdv.kid } : undefined,
      payload: { ...payload, given_name: 'Erika' },
      disclosureFrame: { _sd: ['given_name'] },
    })
    return compact
  }

  const storeSdJwtVc = async (compact: string): Promise<void> => {
    await holderAgent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(holderAgent.sdJwtVc.fromCompact(compact)) })
  }

  const pidQuery = (vct: string, requireHolderBinding?: boolean): DcqlQuery => ({
    credentials: [
      {
        id: 'pid',
        format: 'dc+sd-jwt',
        meta: { vct_values: [vct] },
        claims: [{ path: ['given_name'] }],
        require_cryptographic_holder_binding: requireHolderBinding,
      },
    ],
  })

  const mockPidPresentation = (createPid: (options: { challenge: string; domain?: string }) => Promise<string>) =>
    vi.spyOn(DcqlService.prototype, 'createPresentation').mockImplementationOnce(async (_agentContext, options) => ({
      dcqlPresentation: {},
      encodedDcqlPresentation: { pid: [await createPid(options)] },
    }))

  const presentationRejected = async (dcqlQuery: DcqlQuery): Promise<string> => {
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: { dcql: { dcqlQuery } },
    })
    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })
    await holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })

    const abandonedRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId,
      state: DidCommProofState.Abandoned,
    })
    await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.Abandoned })

    return abandonedRecord.errorMessage as string
  }

  test('dc+sd-jwt: a VALID status list entry is fetched over https and verified', async () => {
    const vct = `${VCT}/status-valid`
    await storeSdJwtVc(await signSdJwtVc({ vct, status: { status_list: { idx: 0, uri: statusListUri } } }))
    statusListFetcher.mockClear()

    await requestAndPresent(pidQuery(vct))
    expect(statusListFetcher).toHaveBeenCalledOnce()
    expect(statusListFetcher).toHaveBeenCalledWith(statusListUri, expect.anything())
  })

  test('dc+sd-jwt: an INVALID status list entry is rejected', async () => {
    const vct = `${VCT}/status-invalid`
    await storeSdJwtVc(await signSdJwtVc({ vct, status: { status_list: { idx: 1, uri: statusListUri } } }))

    expect(await presentationRejected(pidQuery(vct))).toContain('Status is not valid')
  })

  test('dc+sd-jwt: a status list uri that is not https is rejected without fetching it', async () => {
    const vct = `${VCT}/status-http`
    const uri = 'http://status.example.com/1'
    await storeSdJwtVc(await signSdJwtVc({ vct, status: { status_list: { idx: 0, uri } } }))
    statusListFetcher.mockClear()

    expect(await presentationRejected(pidQuery(vct))).toContain(`dc+sd-jwt status list 'uri' '${uri}' must use https`)
    expect(statusListFetcher).not.toHaveBeenCalled()
  })

  test("dc+sd-jwt: a 'vct' that is not in 'meta.vct_values' is rejected", async () => {
    const vct = `${VCT}/requested`
    await storeSdJwtVc(await signSdJwtVc({ vct }))
    const other = await signSdJwtVc({ vct: `${VCT}/other` })

    const createPresentationSpy = mockPidPresentation(({ challenge, domain }) =>
      holderAgent.sdJwtVc.present({
        sdJwtVc: holderAgent.sdJwtVc.fromCompact(other),
        presentationFrame: { given_name: true },
        verifierMetadata: { audience: domain as string, nonce: challenge, issuedAt: Math.floor(Date.now() / 1000) },
      })
    )
    const errorMessage = await presentationRejected(pidQuery(vct))
    createPresentationSpy.mockRestore()
    expect(errorMessage).toContain("dc+sd-jwt 'vct' is not one of the Credential Query 'meta.vct_values'")
  })

  test('dc+sd-jwt: without required holder binding a presentation without a KB-JWT is verified', async () => {
    const vct = `${VCT}/bearer`
    await storeSdJwtVc(await signSdJwtVc({ vct }))
    const bearer = await signSdJwtVc({ vct }, false)

    const createPresentationSpy = mockPidPresentation(() =>
      holderAgent.sdJwtVc.present({
        sdJwtVc: holderAgent.sdJwtVc.fromCompact(bearer),
        presentationFrame: { given_name: true },
      })
    )
    const { vpToken } = await requestAndPresent(pidQuery(vct, false))
    createPresentationSpy.mockRestore()
    expect(vpToken.pid[0]).toMatch(/~$/)
  })

  test("dc+sd-jwt: prover does not select a credential without 'cnf' when holder binding is not required", async () => {
    const vct = `${VCT}/bearer-only`
    await storeSdJwtVc(await signSdJwtVc({ vct }, false))
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: { dcql: { dcqlQuery: pidQuery(vct, false) } },
    })
    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })

    const credentials = await holderAgent.didcomm.proofs.getCredentialsForRequest({
      proofExchangeRecordId: holderRecord.id,
    })
    expect(credentials.proofFormats.dcql?.credential_matches.pid.success).toBe(false)
    await expect(holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })).rejects.toThrow(
      'Cannot select the credentials for the dcql query presentation if the request cannot be satisfied'
    )
  })

  test('dc+sd-jwt: with required holder binding a presentation without a KB-JWT rejects the whole response', async () => {
    const vct = `${VCT}/bound`
    await storeSdJwtVc(await signSdJwtVc({ vct }))
    const bearer = await signSdJwtVc({ vct }, false)

    const createPresentationSpy = mockPidPresentation(() =>
      holderAgent.sdJwtVc.present({
        sdJwtVc: holderAgent.sdJwtVc.fromCompact(bearer),
        presentationFrame: { given_name: true },
      })
    )
    const errorMessage = await presentationRejected(pidQuery(vct))
    createPresentationSpy.mockRestore()
    expect(errorMessage).toBe("vp_token entry for 'pid' has a wrong 'nonce' or 'aud'")
  })

  test('dc+sd-jwt: without required holder binding a KB-JWT with a wrong nonce rejects the whole response', async () => {
    const vct = `${VCT}/optional-binding`
    const pid = await signSdJwtVc({ vct })
    await storeSdJwtVc(pid)

    const createPresentationSpy = mockPidPresentation(({ domain }) =>
      holderAgent.sdJwtVc.present({
        sdJwtVc: holderAgent.sdJwtVc.fromCompact(pid),
        presentationFrame: { given_name: true },
        verifierMetadata: { audience: domain as string, nonce: 'wrong-nonce', issuedAt: Math.floor(Date.now() / 1000) },
      })
    )
    const errorMessage = await presentationRejected(pidQuery(vct, false))
    createPresentationSpy.mockRestore()
    expect(errorMessage).toBe("vp_token entry for 'pid' has a wrong 'nonce' or 'aud'")
  })

  test.each([
    ["header 'typ' 'vc+sd-jwt'", async () => ({ headerType: 'vc+sd-jwt' as const })],
    [
      'an issuer the verifier does not trust',
      async () => {
        const { kid } = await createDidKidVerificationMethod(verifierAgent.context)
        return { issuer: { method: 'did', didUrl: kid } as const }
      },
    ],
  ])(
    'dc+sd-jwt: a wrong nonce on a presentation discarded for %s does not reject the response',
    async (_, getSignOptions) => {
      const vct = `${VCT}/discarded`
      const pid = await signSdJwtVc({ vct })
      await storeSdJwtVc(pid)
      const { compact: discarded } = await verifierAgent.sdJwtVc.sign({
        issuer: { method: 'did', didUrl: issuerKdv.kid },
        holder: { method: 'did', didUrl: holderKdv.kid },
        payload: { vct, given_name: 'Erika' },
        disclosureFrame: { _sd: ['given_name'] },
        ...(await getSignOptions()),
      })

      const present = (sdJwtVc: string, audience: string, nonce: string): Promise<string> =>
        holderAgent.sdJwtVc.present({
          sdJwtVc: holderAgent.sdJwtVc.fromCompact(sdJwtVc),
          presentationFrame: { given_name: true },
          verifierMetadata: { audience, nonce, issuedAt: Math.floor(Date.now() / 1000) },
        })
      const createPresentationSpy = vi
        .spyOn(DcqlService.prototype, 'createPresentation')
        .mockImplementationOnce(async (_agentContext, { challenge, domain }) => ({
          dcqlPresentation: {},
          encodedDcqlPresentation: {
            pid: [
              await present(pid, domain as string, challenge),
              await present(discarded, domain as string, 'wrong-nonce'),
            ],
          },
        }))
      verifierAgent.context.config.setTrustedIssuersForVerification(async (_agentContext, { signer }) =>
        signer.method === 'did' ? { trustedIssuers: [{ method: 'did', issuance: issuerKdv.did }] } : undefined
      )
      try {
        const { vpToken } = await requestAndPresent({
          credentials: [{ ...pidQuery(vct).credentials[0], multiple: true }],
        })
        expect(vpToken.pid).toHaveLength(2)
      } finally {
        createPresentationSpy.mockRestore()
        verifierAgent.context.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
      }
    }
  )

  test('an mso_mdoc entry the verifier cannot verify rejects the whole response', async () => {
    const vct = `${VCT}/with-mdl`
    const pid = await signSdJwtVc({ vct })
    await storeSdJwtVc(pid)

    const originalCreateRequest = DidCommDcqlProofFormatService.prototype.createRequest
    const createRequestSpy = vi
      .spyOn(DidCommDcqlProofFormatService.prototype, 'createRequest')
      .mockImplementationOnce(async function (this: DidCommDcqlProofFormatService, ...args) {
        const result = await originalCreateRequest.apply(this, args)
        const { dcql_query } = result.attachment.data.json as {
          dcql_query: { credentials: JsonObject[]; credential_sets?: JsonObject[] }
        }
        dcql_query.credentials.push({ id: 'mdl', format: 'mso_mdoc', meta: { doctype_value: 'org.iso.18013.5.1.mDL' } })
        dcql_query.credential_sets = [{ options: [['pid']] }, { options: [['mdl']], required: false }]
        return result
      })
    const createPresentationSpy = vi
      .spyOn(DcqlService.prototype, 'createPresentation')
      .mockImplementationOnce(async (_agentContext, { challenge, domain }) => ({
        dcqlPresentation: {},
        encodedDcqlPresentation: {
          pid: [
            await holderAgent.sdJwtVc.present({
              sdJwtVc: holderAgent.sdJwtVc.fromCompact(pid),
              presentationFrame: { given_name: true },
              verifierMetadata: {
                audience: domain as string,
                nonce: challenge,
                issuedAt: Math.floor(Date.now() / 1000),
              },
            }),
          ],
          mdl: ['not-an-mdoc'],
        },
      }))
    const errorMessage = await presentationRejected(pidQuery(vct))
    createRequestSpy.mockRestore()
    createPresentationSpy.mockRestore()
    expect(errorMessage).toContain("vp_token entry for 'mdl' has format 'mso_mdoc', which cannot be verified")
  })

  const sendTamperedRequest = async (tamper: (request: Record<string, unknown>) => void): Promise<string> => {
    const originalCreateRequest = DidCommDcqlProofFormatService.prototype.createRequest
    const createRequestSpy = vi
      .spyOn(DidCommDcqlProofFormatService.prototype, 'createRequest')
      .mockImplementationOnce(async function (this: DidCommDcqlProofFormatService, ...args) {
        const result = await originalCreateRequest.apply(this, args)
        tamper(result.attachment.data.json as Record<string, unknown>)
        return result
      })

    const verifierRecord = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: {
        dcql: {
          dcqlQuery: {
            credentials: [{ id: 'pid', format: 'dc+sd-jwt', meta: { vct_values: [VCT] } }],
          },
        },
      },
    })
    createRequestSpy.mockRestore()
    return verifierRecord.threadId
  }

  const requestRejectedAtReceipt = async (tamper: (request: Record<string, unknown>) => void): Promise<string> => {
    const threadId = await sendTamperedRequest(tamper)
    const abandonedRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId,
      state: DidCommProofState.Abandoned,
    })
    expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId })).toEqual([])
    expect(await verifierAgent.didcomm.proofs.findPresentationMessage(abandonedRecord.id)).toBeNull()

    return abandonedRecord.errorMessage as string
  }

  test('prover rejects a request whose audience is not the connection DID', async () => {
    const errorMessage = await requestRejectedAtReceipt((request) => {
      request.audience = 'didcomm:did:example:other-verifier'
    })
    expect(errorMessage).toBe(
      "abandoned: DCQL request audience 'didcomm:did:example:other-verifier' is not the verifier DID of the connection"
    )
  })

  test.each([
    ['the other form of the did:peer:4 connection DID', (did: string) => did.replace(/^(did:peer:4z\w+):z\w+$/, '$1')],
    ['a did:key of the connection recipient key', () => recipientKeyDid],
  ])('prover accepts an audience that is %s', async (_, toAudienceDid) => {
    const audienceDid = toAudienceDid(verifierDid)
    expect(audienceDid).not.toBe(verifierDid)

    const threadId = await sendTamperedRequest((request) => {
      request.audience = `didcomm:${audienceDid}`
    })
    await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.RequestReceived })
  })

  test('prover rejects an audience whose DID document lacks the connection recipient keys', async () => {
    const errorMessage = await requestRejectedAtReceipt((request) => {
      request.audience = `didcomm:${issuerKdv.did}`
    })
    expect(errorMessage).toBe(
      `abandoned: DCQL request audience 'didcomm:${issuerKdv.did}' is not the verifier DID of the connection`
    )
  })

  test('prover rejects an audience that holds only one of the connection recipient keys', async () => {
    const originalResolveServices = DidCommDocumentService.prototype.resolveServicesFromDid
    let addedKey = false
    const resolveServicesSpy = vi
      .spyOn(DidCommDocumentService.prototype, 'resolveServicesFromDid')
      .mockImplementation(async function (this: DidCommDocumentService, agentContext, did) {
        const services = await originalResolveServices.call(this, agentContext, did)
        if (addedKey || agentContext !== holderAgent.context || did !== verifierDid) return services
        addedKey = true
        return services.map((service) => ({
          ...service,
          recipientKeys: [...service.recipientKeys, issuerKdv.publicJwk as Kms.PublicJwk<Kms.Ed25519PublicJwk>],
        }))
      })

    try {
      const errorMessage = await requestRejectedAtReceipt((request) => {
        request.audience = `didcomm:${recipientKeyDid}`
      })
      expect(addedKey).toBe(true)
      expect(errorMessage).toBe(
        `abandoned: DCQL request audience 'didcomm:${recipientKeyDid}' is not the verifier DID of the connection`
      )
    } finally {
      resolveServicesSpy.mockRestore()
    }
  })

  test.each([
    [
      'a DidCommV1Service',
      (did: string, publicJwk: Kms.PublicJwk<Kms.Ed25519PublicJwk>) =>
        new DidDocumentBuilder(did)
          .addVerificationMethod(getEd25519VerificationKey2018({ id: `${did}#key-1`, controller: did, publicJwk }))
          .addService(
            new DidCommV1Service({
              id: `${did}#did-communication`,
              serviceEndpoint: 'rxjs:dcql-verifier',
              recipientKeys: [`${did}#key-1`],
            })
          )
          .build(),
    ],
    [
      'an IndyAgentService',
      (did: string, publicJwk: Kms.PublicJwk<Kms.Ed25519PublicJwk>) =>
        new DidDocumentBuilder(did)
          .addService(
            new IndyAgentService({
              id: `${did}#did-communication`,
              serviceEndpoint: 'rxjs:dcql-verifier',
              recipientKeys: [TypedArrayEncoder.toBase58(publicJwk.publicKey.publicKey)],
            })
          )
          .build(),
    ],
  ])('prover accepts an audience that lists the connection recipient key only in %s', async (_, buildDocument) => {
    const audienceDid = 'did:example:service-only-audience'
    const originalResolve = DidsApi.prototype.resolveDidDocument
    const resolveSpy = vi.spyOn(DidsApi.prototype, 'resolveDidDocument').mockImplementation(async function (
      this: DidsApi,
      didUrl
    ) {
      return didUrl === audienceDid ? buildDocument(audienceDid, recipientKey) : originalResolve.call(this, didUrl)
    })

    try {
      const threadId = await sendTamperedRequest((request) => {
        request.audience = `didcomm:${audienceDid}`
      })
      await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.RequestReceived })
    } finally {
      resolveSpy.mockRestore()
    }
  })

  test('prover rejects a request with transaction_data', async () => {
    const errorMessage = await requestRejectedAtReceipt((request) => {
      request.transaction_data = []
    })
    expect(errorMessage).toBe("abandoned: DCQL request attachment must not have 'transaction_data'")
  })

  test('verifier rejects an audienceDid that is not the connection DID', async () => {
    await expect(
      verifierAgent.didcomm.proofs.requestProof({
        connectionId: verifierConnectionId,
        protocolVersion: 'v2',
        proofFormats: {
          dcql: {
            dcqlQuery: { credentials: [{ id: 'pid', format: 'dc+sd-jwt', meta: { vct_values: [VCT] } }] },
            audienceDid: 'did:example:other-verifier',
          },
        },
      })
    ).rejects.toThrow("DCQL audienceDid 'did:example:other-verifier' is not the DID of connection")
  })

  test('verifier rejects a vc+sd-jwt query without holder binding', async () => {
    await expect(
      verifierAgent.didcomm.proofs.requestProof({
        connectionId: verifierConnectionId,
        protocolVersion: 'v2',
        proofFormats: {
          dcql: {
            dcqlQuery: {
              credentials: [
                {
                  id: 'name',
                  format: 'vc+sd-jwt',
                  meta: { type_values: [['ExampleNameCredential']] },
                  require_cryptographic_holder_binding: false,
                },
              ],
            },
          },
        },
      })
    ).rejects.toThrow("Credential Query 'name' asks for a vc+sd-jwt without holder binding, which is not supported")
  })

  test('verifier rejects an mso_mdoc query it cannot verify', async () => {
    await expect(
      verifierAgent.didcomm.proofs.requestProof({
        connectionId: verifierConnectionId,
        protocolVersion: 'v2',
        proofFormats: {
          dcql: {
            dcqlQuery: {
              credentials: [{ id: 'mdl', format: 'mso_mdoc', meta: { doctype_value: 'org.iso.18013.5.1.mDL' } }],
            },
          },
        },
      })
    ).rejects.toThrow(
      "Credential Query 'mdl' has format 'mso_mdoc', but only 'dc+sd-jwt' and 'vc+sd-jwt' presentations can be verified"
    )
  })

  const storeW3cV2SdJwt = async (
    type: string,
    credentialSubject: JsonObject,
    holderBinding = true,
    credentialStatus?: W3cV2CredentialStatusOptions
  ): Promise<W3cV2SdJwtVerifiableCredential> => {
    const credential = await verifierAgent.w3cV2Credentials.signCredential<ClaimFormat.SdJwtW3cVc>({
      format: ClaimFormat.SdJwtW3cVc,
      alg: 'EdDSA',
      verificationMethod: issuerKdv.kid,
      holder: holderBinding ? { method: 'did', didUrl: holderKdv.kid } : undefined,
      disclosureFrame: { credentialSubject: { _sd: ['name'] } },
      credential: new W3cV2Credential({
        context: ['https://www.w3.org/ns/credentials/v2'],
        type: ['VerifiableCredential', type],
        issuer: issuerKdv.did,
        validFrom: new Date().toISOString(),
        credentialSubject: { ...credentialSubject, name: 'John' },
        credentialStatus,
      }),
    })
    await holderAgent.w3cV2Credentials.store({ record: W3cV2CredentialRecord.fromCredential(credential) })
    return credential
  }

  const requestName = async (type: string): Promise<DidCommProofExchangeRecord> => {
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: {
        dcql: {
          dcqlQuery: {
            credentials: [
              {
                id: 'name',
                format: 'vc+sd-jwt',
                meta: { type_values: [[type]] },
                claims: [{ path: ['credentialSubject', 'name'] }],
              },
            ],
          },
        },
      },
    })

    return waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.RequestReceived })
  }

  const sendHandSignedPresentation = async (
    credential: W3cV2SdJwtVerifiableCredential,
    type: string,
    { holder, kid, publicJwk, iat }: { holder?: string; kid?: string; publicJwk: Kms.PublicJwk; iat?: number }
  ): Promise<{ kid?: string; holderRecord: DidCommProofExchangeRecord }> => {
    // The prover only selects a credential it can sign for, the hand-signed presentation replaces it
    await storeW3cV2SdJwt(type, { id: holderKdv.did })
    const holderRecord = await requestName(type)
    const request = (await holderAgent.didcomm.proofs.getFormatData(holderRecord.id)).request
      ?.dcql as DcqlRequestAttachment

    const disclosed = await holderAgent.dependencyManager
      .resolve(W3cV2SdJwtCredentialService)
      .present(holderAgent.context, { credential, presentationFrame: { credentialSubject: { name: true } } })

    // Signed without signPresentation, which refuses a holder the credential is not bound to
    const [alg] = publicJwk.supportedSignatureAlgorithms
    const jws = await holderAgent.dependencyManager.resolve(JwsService).createJwsCompact(holderAgent.context, {
      payload: new JwtPayload({
        aud: request.audience,
        iat: iat ?? Math.floor(Date.now() / 1000),
        additionalClaims: {
          ...JsonTransformer.toJSON(
            new W3cV2Presentation({
              context: [CREDENTIALS_CONTEXT_V2_URL, CREDENTIALS_UNDEFINED_TERMS_V2_URL],
              holder,
              verifiableCredential: [W3cV2EnvelopedVerifiableCredential.fromVerifiableCredential(disclosed)],
            })
          ),
          nonce: request.nonce,
        },
      }),
      key: publicJwk,
      protectedHeaderOptions: { typ: 'vp+sd-jwt', alg, kid },
    })
    const presentation = W3cV2SdJwtVerifiablePresentation.fromCompact(`${jws}~`)

    const createPresentationSpy = vi
      .spyOn(DcqlService.prototype, 'createPresentation')
      .mockResolvedValueOnce({ dcqlPresentation: {}, encodedDcqlPresentation: { name: [presentation.encoded] } })
    await holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })
    createPresentationSpy.mockRestore()

    return { kid: presentation.sdJwt.header.kid, holderRecord }
  }

  const handSignedPresentationRejected = async (
    type: string,
    credentialSubject: JsonObject,
    holder: string,
    kid: string
  ): Promise<{ kid?: string; errorMessage: string }> => {
    const credential = await storeW3cV2SdJwt(type, credentialSubject)
    const { publicJwk } = await holderAgent.dids.resolveVerificationMethodFromCreatedDidRecord(kid)
    const { kid: headerKid, holderRecord } = await sendHandSignedPresentation(credential, type, {
      holder,
      kid,
      publicJwk,
    })

    const abandonedRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId: holderRecord.threadId,
      state: DidCommProofState.Abandoned,
    })
    await waitForProofExchangeRecordSubject(holderReplay, {
      threadId: holderRecord.threadId,
      state: DidCommProofState.Abandoned,
    })

    return { kid: headerKid, errorMessage: abandonedRecord.errorMessage as string }
  }

  test("verifier rejects a vp+sd-jwt that is not signed with the credential's cnf key", async () => {
    const otherKdv = await createDidKidVerificationMethod(holderAgent.context)

    const { kid, errorMessage } = await handSignedPresentationRejected(
      'ExampleCnfCredential',
      { id: otherKdv.did },
      otherKdv.did,
      otherKdv.kid
    )
    expect(kid).toBe(otherKdv.kid)
    expect(errorMessage).toContain("vp+sd-jwt header 'kid' must be the credential 'cnf.kid'")
  })

  test("verifier rejects a vp+sd-jwt whose header 'kid' names the cnf key with another DID URL", async () => {
    const { keys } = await holderAgent.dids.resolveCreatedDidDocumentWithKeys(holderKdv.did)
    const { didState } = await holderAgent.dids.create<JwkDidCreateOptions>({
      method: 'jwk',
      options: { keyId: keys?.[0].kmsKeyId as string },
    })
    const didJwk = didState.did as string

    const { kid, errorMessage } = await handSignedPresentationRejected(
      'ExampleCnfDidJwkCredential',
      {},
      didJwk,
      `${didJwk}#0`
    )
    expect(kid).toBe(`${didJwk}#0`)
    expect(errorMessage).toContain("vp+sd-jwt header 'kid' must be the credential 'cnf.kid'")
  })

  test("verifier rejects a vp+sd-jwt whose 'iat' is older than the accepted window", async () => {
    const credential = await storeW3cV2SdJwt('ExampleStaleCredential', { id: holderKdv.did })
    const { publicJwk } = await holderAgent.dids.resolveVerificationMethodFromCreatedDidRecord(holderKdv.kid)
    const { holderRecord } = await sendHandSignedPresentation(credential, 'ExampleStaleCredential', {
      holder: holderKdv.did,
      kid: holderKdv.kid,
      publicJwk,
      iat: Math.floor(Date.now() / 1000) - 600,
    })

    const abandonedRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId: holderRecord.threadId,
      state: DidCommProofState.Abandoned,
    })
    expect(abandonedRecord.errorMessage).toContain('is outside the accepted window')
  })

  test("verifier rejects a vc+sd-jwt whose 'credentialStatus' it cannot check", async () => {
    await storeW3cV2SdJwt('ExampleStatusCredential', { id: holderKdv.did }, true, {
      id: 'https://status.example.com/credentials/1#94567',
      type: 'BitstringStatusListEntry',
    })
    const holderRecord = await requestName('ExampleStatusCredential')
    await holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })

    const abandonedRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId: holderRecord.threadId,
      state: DidCommProofState.Abandoned,
    })
    expect(abandonedRecord.errorMessage).toContain("Enveloped credential 'credentialStatus' cannot be checked")
  })

  test("prover refuses a vc+sd-jwt query that requires holder binding for a credential without 'cnf'", async () => {
    await storeW3cV2SdJwt('ExampleNoCnfCredential', { id: holderKdv.did }, false)
    const holderRecord = await requestName('ExampleNoCnfCredential')

    await expect(holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })).rejects.toThrow(
      'Cannot select the credentials for the dcql query presentation if the request cannot be satisfied'
    )
    expect((await holderAgent.didcomm.proofs.getById(holderRecord.id)).state).toBe(DidCommProofState.RequestReceived)
  })

  test("verifier accepts a vc+sd-jwt whose 'credentialSubject.id' is not the holder", async () => {
    const type = 'ExampleOtherSubjectCredential'
    const credential = await storeW3cV2SdJwt(type, { id: 'did:example:subject' })
    const { publicJwk } = await holderAgent.dids.resolveVerificationMethodFromCreatedDidRecord(holderKdv.kid)

    const { holderRecord } = await sendHandSignedPresentation(credential, type, {
      holder: holderKdv.did,
      kid: holderKdv.kid,
      publicJwk,
    })
    const verifierRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId: holderRecord.threadId,
      state: DidCommProofState.PresentationReceived,
    })
    expect(verifierRecord.isVerified).toBe(true)
  })

  test.each(['dc+sd-jwt', 'vc+sd-jwt'] as const)(
    '%s: verifier resolves trust with the proof exchange',
    async (format) => {
      const type = 'ExampleProofExchangeTrustCredential'
      const vct = `${VCT}/proof-exchange-trust`
      if (format === 'dc+sd-jwt') {
        await storeSdJwtVc(await signSdJwtVc({ vct }))
      } else {
        await storeW3cV2SdJwt(type, { id: holderKdv.did })
      }

      // Trusts the issuer only with the proof exchange, so a verification that resolves trust without it fails
      const getTrustedIssuersForVerification = vi.fn<
        GetTrustedIssuersForVerification<VerificationSigner, DidCommVerificationTypes>
      >(async (_agentContext, { verification }) =>
        verification.type === 'didCommProofCredential'
          ? { trustedIssuers: [{ method: 'did', issuance: issuerKdv.did }] }
          : undefined
      )
      verifierAgent.config.setTrustedIssuersForVerification(getTrustedIssuersForVerification)
      try {
        await requestAndPresent(
          format === 'dc+sd-jwt'
            ? pidQuery(vct)
            : {
                credentials: [
                  {
                    id: 'name',
                    format,
                    meta: { type_values: [[type]] },
                    claims: [{ path: ['credentialSubject', 'name'] }],
                  },
                ],
              }
        )
      } finally {
        verifierAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
      }

      expect(getTrustedIssuersForVerification).toHaveBeenCalledWith(
        verifierAgent.context,
        expect.objectContaining({
          verification: expect.objectContaining({
            type: 'didCommProofCredential',
            didCommProofExchangeRecord: expect.objectContaining({ protocolVersion: 'v2' }),
          }),
        })
      )
    }
  )

  test("prover does not select, and refuses, a vc+sd-jwt whose 'cnf.kid' DID is not its 'credentialSubject.id'", async () => {
    const type = 'ExampleUnsignableCredential'
    const unsignable = await storeW3cV2SdJwt(type, { id: 'did:example:subject' })
    const holderRecord = await requestName(type)
    await expect(holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })).rejects.toThrow(
      'Cannot select the credentials for the dcql query presentation if the request cannot be satisfied'
    )

    await storeW3cV2SdJwt(type, { id: holderKdv.did })
    const { proofFormats } = await holderAgent.didcomm.proofs.selectCredentialsForRequest({
      proofExchangeRecordId: holderRecord.id,
    })
    const credentials = proofFormats.dcql?.credentials as DcqlCredentialsForRequest
    await expect(
      holderAgent.didcomm.proofs.acceptRequest({
        proofExchangeRecordId: holderRecord.id,
        proofFormats: {
          dcql: {
            credentials: {
              name: [{ ...credentials.name[0], credentialRecord: W3cV2CredentialRecord.fromCredential(unsignable) }],
            } as DcqlCredentialsForRequest,
          },
        },
      })
    ).rejects.toThrow(
      "Credential Query 'name' cannot be presented with the selected vc+sd-jwt credential, because this agent cannot sign a presentation for its 'cnf'"
    )
    expect((await holderAgent.didcomm.proofs.getById(holderRecord.id)).state).toBe(DidCommProofState.RequestReceived)
  })

  test("verifier accepts a vc+sd-jwt bound with 'cnf.jwk' that is signed with that key and has no 'kid'", async () => {
    const type = 'ExampleJwkBoundCredential'
    const { keyId, publicJwk: jwk } = await holderAgent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const publicJwk = Kms.PublicJwk.fromPublicJwk(jwk)
    publicJwk.keyId = keyId
    const credential = await verifierAgent.w3cV2Credentials.signCredential<ClaimFormat.SdJwtW3cVc>({
      format: ClaimFormat.SdJwtW3cVc,
      alg: 'EdDSA',
      verificationMethod: issuerKdv.kid,
      holder: { method: 'jwk', jwk: publicJwk },
      disclosureFrame: { credentialSubject: { _sd: ['name'] } },
      credential: new W3cV2Credential({
        context: ['https://www.w3.org/ns/credentials/v2'],
        type: ['VerifiableCredential', type],
        issuer: issuerKdv.did,
        validFrom: new Date().toISOString(),
        credentialSubject: { name: 'John' },
      }),
    })
    await holderAgent.w3cV2Credentials.store({ record: W3cV2CredentialRecord.fromCredential(credential) })

    const { kid, holderRecord } = await sendHandSignedPresentation(credential, type, { publicJwk })
    expect(kid).toBeUndefined()
    const verifierRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId: holderRecord.threadId,
      state: DidCommProofState.PresentationReceived,
    })
    expect(verifierRecord.isVerified).toBe(true)
  })

  test("dc+sd-jwt: a KB-JWT whose 'cnf.kid' key is only in 'authentication' is verified", async () => {
    const vct = `${VCT}/authentication-only`
    const holderDidDocument = await holderAgent.dids.resolveDidDocument(holderDid)
    const [method] = holderDidDocument.findVerificationMethodsByPurpose(['authentication'])
    const cnfKid = `${holderDid}${method.id.slice(method.id.indexOf('#'))}`
    expect(holderDidDocument.assertionMethod ?? []).toHaveLength(0)

    // SD-JWT VC issuance resolves the holder key under assertionMethod, so it is allowed under any relationship here
    const originalDereferenceKey = DidDocument.prototype.dereferenceKey
    const dereferenceKeySpy = vi.spyOn(DidDocument.prototype, 'dereferenceKey').mockImplementation(function (
      this: DidDocument,
      keyId
    ) {
      return originalDereferenceKey.call(this, keyId)
    })
    const { compact } = await verifierAgent.sdJwtVc
      .sign({
        issuer: { method: 'did', didUrl: issuerKdv.kid },
        holder: { method: 'did', didUrl: cnfKid },
        payload: { vct, given_name: 'Erika' },
        disclosureFrame: { _sd: ['given_name'] },
      })
      .finally(() => dereferenceKeySpy.mockRestore())
    await storeSdJwtVc(compact)

    const { request, vpToken } = await requestAndPresent(pidQuery(vct))
    const kbJwt = decodeJwt(vpToken.pid[0].split('~').pop() as string)
    expect(kbJwt.payload).toMatchObject({ nonce: request.nonce, aud: request.audience })
  })

  test('prover rejects app-selected credentials with two for a query without multiple, or without a required query', async () => {
    const vct = `${VCT}/app-selected`
    await storeSdJwtVc(await signSdJwtVc({ vct }))
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: {
        dcql: {
          dcqlQuery: { credentials: [pidQuery(vct).credentials[0], { ...pidQuery(vct).credentials[0], id: 'pid2' }] },
        },
      },
    })
    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })
    const { proofFormats } = await holderAgent.didcomm.proofs.selectCredentialsForRequest({
      proofExchangeRecordId: holderRecord.id,
    })
    const credentials = proofFormats.dcql?.credentials as DcqlCredentialsForRequest
    const acceptRequest = (selected: DcqlCredentialsForRequest) =>
      holderAgent.didcomm.proofs.acceptRequest({
        proofExchangeRecordId: holderRecord.id,
        proofFormats: { dcql: { credentials: selected } },
      })

    await expect(acceptRequest({ ...credentials, pid: [...credentials.pid, ...credentials.pid] })).rejects.toThrow(
      "Credential Query 'pid' must be presented with exactly one credential unless it sets 'multiple'"
    )
    await expect(acceptRequest({ pid: credentials.pid })).rejects.toThrow(
      'The selected credentials do not deliver every credential the DCQL request requires'
    )
    expect((await holderAgent.didcomm.proofs.getById(holderRecord.id)).state).toBe(DidCommProofState.RequestReceived)

    await acceptRequest(credentials)
    const verifierRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId,
      state: DidCommProofState.PresentationReceived,
    })
    expect(verifierRecord.isVerified).toBe(true)
  })

  test("prover refuses an app-selected dc+sd-jwt without 'cnf' for a query that does not require holder binding", async () => {
    const vct = `${VCT}/app-selected-bearer`
    await storeSdJwtVc(await signSdJwtVc({ vct }))
    const bearer = SdJwtVcRecord.fromSdJwtVc(holderAgent.sdJwtVc.fromCompact(await signSdJwtVc({ vct }, false)))
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: { dcql: { dcqlQuery: pidQuery(vct, false) } },
    })
    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })
    const { proofFormats } = await holderAgent.didcomm.proofs.selectCredentialsForRequest({
      proofExchangeRecordId: holderRecord.id,
    })
    const credentials = proofFormats.dcql?.credentials as DcqlCredentialsForRequest

    await expect(
      holderAgent.didcomm.proofs.acceptRequest({
        proofExchangeRecordId: holderRecord.id,
        proofFormats: {
          dcql: {
            credentials: { pid: [{ ...credentials.pid[0], credentialRecord: bearer }] } as DcqlCredentialsForRequest,
          },
        },
      })
    ).rejects.toThrow(
      "Credential Query 'pid' cannot be presented with the selected dc+sd-jwt credential, because it has no 'cnf'"
    )
    expect((await holderAgent.didcomm.proofs.getById(holderRecord.id)).state).toBe(DidCommProofState.RequestReceived)
  })

  test.each([
    [
      'a format this version does not define',
      async (): Promise<JsonObject> => ({ id: 'other', format: 'example+jwt', meta: {} }),
    ],
    [
      'a vc+sd-jwt query without holder binding',
      async (): Promise<JsonObject> => {
        await storeW3cV2SdJwt('ExampleBearerCredential', { id: holderKdv.did }, false)
        return {
          id: 'other',
          format: 'vc+sd-jwt',
          meta: { type_values: [['ExampleBearerCredential']] },
          require_cryptographic_holder_binding: false,
        }
      },
    ],
    [
      "a vc+sd-jwt credential bound only by 'credentialSubject.id'",
      async (): Promise<JsonObject> => {
        await storeW3cV2SdJwt('ExampleSubjectBoundCredential', { id: holderKdv.did }, false)
        return { id: 'other', format: 'vc+sd-jwt', meta: { type_values: [['ExampleSubjectBoundCredential']] } }
      },
    ],
  ])('prover presents the other credential_sets option when one names %s', async (_, getOtherQuery) => {
    const vct = `${VCT}/credential-sets`
    await storeSdJwtVc(await signSdJwtVc({ vct }))
    const otherQuery = await getOtherQuery()

    const originalCreateRequest = DidCommDcqlProofFormatService.prototype.createRequest
    const createRequestSpy = vi
      .spyOn(DidCommDcqlProofFormatService.prototype, 'createRequest')
      .mockImplementationOnce(async function (this: DidCommDcqlProofFormatService, ...args) {
        const result = await originalCreateRequest.apply(this, args)
        const { dcql_query } = result.attachment.data.json as {
          dcql_query: { credentials: JsonObject[]; credential_sets?: JsonObject[] }
        }
        dcql_query.credentials.unshift(otherQuery)
        dcql_query.credential_sets = [{ options: [['other'], ['pid']] }]
        return result
      })
    try {
      const { vpToken } = await requestAndPresent(pidQuery(vct))
      expect(Object.keys(vpToken)).toEqual(['pid'])
    } finally {
      createRequestSpy.mockRestore()
    }
  })
})

describe('DCQL proof format out of band', () => {
  let verifierAgent: DcqlAgent
  let holderAgent: DcqlAgent
  let verifierReplay: EventReplaySubject
  let holderReplay: EventReplaySubject

  const dcqlQuery: DcqlQuery = {
    credentials: [{ id: 'pid', format: 'dc+sd-jwt', meta: { vct_values: [VCT] }, claims: [{ path: ['given_name'] }] }],
  }

  beforeAll(async () => {
    verifierAgent = new Agent(
      getAgentOptions('DCQL out-of-band verifier', {}, {}, getModules('rxjs:dcql-oob-verifier'), {
        requireDidcomm: true,
      })
    )
    holderAgent = new Agent(
      getAgentOptions('DCQL out-of-band holder', {}, {}, getModules('rxjs:dcql-oob-holder'), { requireDidcomm: true })
    )

    setupSubjectTransports([verifierAgent, holderAgent])
    await verifierAgent.initialize()
    await holderAgent.initialize()
    ;[verifierReplay, holderReplay] = setupEventReplaySubjects(
      [verifierAgent, holderAgent],
      [DidCommProofEventTypes.ProofStateChanged]
    )

    const issuerKdv = await createDidKidVerificationMethod(verifierAgent.context)
    verifierAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
    holderAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
    const holderKdv = await createDidKidVerificationMethod(holderAgent.context)
    const sdJwtVc = await verifierAgent.sdJwtVc.sign({
      issuer: { method: 'did', didUrl: issuerKdv.kid },
      holder: { method: 'did', didUrl: holderKdv.kid },
      payload: { vct: VCT, given_name: 'Erika' },
      disclosureFrame: { _sd: ['given_name'] },
    })
    await holderAgent.sdJwtVc.store({
      record: SdJwtVcRecord.fromSdJwtVc(holderAgent.sdJwtVc.fromCompact(sdJwtVc.compact)),
    })
  })

  afterAll(async () => {
    await verifierAgent?.shutdown()
    await holderAgent?.shutdown()
  })

  const getRouting = () =>
    verifierAgent.dependencyManager.resolve(DidCommRoutingService).getRouting(verifierAgent.context, {})

  const createRequest = (audienceDid: string) =>
    verifierAgent.didcomm.proofs.createRequest({
      protocolVersion: 'v2',
      willConfirm: true,
      proofFormats: { dcql: { dcqlQuery, audienceDid } },
    })

  const present = async (threadId: string): Promise<{ audience: string; kbJwtAudience: unknown }> => {
    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })
    await holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })

    const verifierRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId,
      state: DidCommProofState.PresentationReceived,
    })
    expect(verifierRecord.isVerified).toBe(true)
    await verifierAgent.didcomm.proofs.acceptPresentation({ proofExchangeRecordId: verifierRecord.id })
    await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.Done })

    const formatData = await verifierAgent.didcomm.proofs.getFormatData(verifierRecord.id)
    const request = formatData.request?.dcql as DcqlRequestAttachment
    const presentation = formatData.presentation?.dcql as DcqlPresentationAttachment
    const { audience } = request
    const [vpToken] = presentation.vp_token.pid
    const kbJwt = decodeJwt(vpToken.split('~').pop() as string).payload as { aud: unknown }

    return { audience, kbJwtAudience: kbJwt.aud }
  }

  test('createRequest without a connection needs a bare audienceDid', async () => {
    await expect(
      verifierAgent.didcomm.proofs.createRequest({ protocolVersion: 'v2', proofFormats: { dcql: { dcqlQuery } } })
    ).rejects.toThrow('DCQL requests without a connection need proofFormats.dcql.audienceDid')
    await expect(createRequest('did:example:verifier#key-1')).rejects.toThrow(
      'DCQL requests without a connection need proofFormats.dcql.audienceDid'
    )
  })

  test('invitation without a handshake: the audience is the did:key of the service recipient key', async () => {
    const routing = await getRouting()
    const { message, proofRecord } = await createRequest(new DidKey(routing.recipientKey).did)
    const { outOfBandInvitation } = await verifierAgent.didcomm.oob.createInvitation({
      messages: [message],
      handshake: false,
      routing,
    })
    await holderAgent.didcomm.oob.receiveInvitation(outOfBandInvitation, { label: 'holder' })

    const { audience, kbJwtAudience } = await present(proofRecord.threadId)
    expect(audience).toBe(`didcomm:${new DidKey(routing.recipientKey).did}`)
    expect(kbJwtAudience).toBe(audience)
  })

  test('invitation without a handshake: an audience that is not the service DID is rejected', async () => {
    const processRequestSpy = vi.spyOn(DidCommDcqlProofFormatService.prototype, 'processRequest')
    const { message, proofRecord } = await createRequest('did:example:other-verifier')
    const { outOfBandInvitation } = await verifierAgent.didcomm.oob.createInvitation({
      messages: [message],
      handshake: false,
      routing: await getRouting(),
    })
    await holderAgent.didcomm.oob.receiveInvitation(outOfBandInvitation, { label: 'holder' })

    await vi.waitFor(() => expect(processRequestSpy).toHaveBeenCalledOnce(), { timeout: 10000 })
    const [{ value: processRequest }] = processRequestSpy.mock.results
    processRequestSpy.mockRestore()
    await expect(processRequest).rejects.toThrow(
      "DCQL request audience 'didcomm:did:example:other-verifier' is not the DID of the service the presentation goes to"
    )
    expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId: proofRecord.threadId })).toEqual([])
  })

  // The verifier stays in RequestSent: the dispatcher sends the problem report without the invitation pthid
  test('v1 invitation with a handshake: an attached request is rejected', async () => {
    const processRequestSpy = vi.spyOn(DidCommDcqlProofFormatService.prototype, 'processRequest')
    const routing = await getRouting()
    const { message, proofRecord } = await createRequest(new DidKey(routing.recipientKey).did)
    const { outOfBandInvitation } = await verifierAgent.didcomm.oob.createInvitation({
      messages: [message],
      handshakeProtocols: [DidCommHandshakeProtocol.DidExchange],
      routing,
    })
    await holderAgent.didcomm.oob.receiveInvitation(outOfBandInvitation, { label: 'holder' })

    await vi.waitFor(() => expect(processRequestSpy).toHaveBeenCalledOnce(), { timeout: 10000 })
    const [{ value: processRequest }] = processRequestSpy.mock.results
    processRequestSpy.mockRestore()
    await expect(processRequest).rejects.toThrow(
      'DCQL request was attached to the invitation that created the connection. Send the request after the connection exists'
    )
    expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId: proofRecord.threadId })).toEqual([])
    expect(await verifierAgent.didcomm.proofs.findPresentationMessage(proofRecord.id)).toBeNull()
  })

  test('legacy connectionless: the audience is the did:key of the service recipient key', async () => {
    const routing = await getRouting()
    const { message, proofRecord } = await createRequest(new DidKey(routing.recipientKey).did)
    const { invitationUrl } = await verifierAgent.didcomm.oob.createLegacyConnectionlessInvitation({
      message,
      domain: 'https://verifier.example.com',
      routing,
    })
    await holderAgent.didcomm.oob.receiveInvitationFromUrl(invitationUrl, { label: 'holder' })

    const { audience, kbJwtAudience } = await present(proofRecord.threadId)
    expect(audience).toBe(`didcomm:${new DidKey(routing.recipientKey).did}`)
    expect(kbJwtAudience).toBe(audience)
  })

  const processRequestResult = async (receive: () => Promise<unknown>): Promise<{ processRequest: unknown }> => {
    const processRequestSpy = vi.spyOn(DidCommDcqlProofFormatService.prototype, 'processRequest')
    await receive()
    await vi.waitFor(() => expect(processRequestSpy).toHaveBeenCalledOnce(), { timeout: 10000 })
    const [{ value: processRequest }] = processRequestSpy.mock.results
    processRequestSpy.mockRestore()

    return { processRequest }
  }

  test("v1 connectionless: a request whose '~service' is not the audience service is rejected", async () => {
    const routing = await getRouting()
    const { message, proofRecord } = await createRequest(new DidKey(routing.recipientKey).did)
    const { outOfBandInvitation } = await verifierAgent.didcomm.oob.createInvitation({
      messages: [message],
      handshake: false,
      routing,
    })
    message.service = ServiceDecorator.fromResolvedDidCommService({
      id: '#inline',
      recipientKeys: [(await getRouting()).recipientKey],
      routingKeys: [],
      serviceEndpoint: 'rxjs:dcql-oob-verifier',
    })
    ;(outOfBandInvitation as unknown as { requests: unknown[] }).requests = []
    outOfBandInvitation.addRequest(message)

    const { processRequest } = await processRequestResult(() =>
      holderAgent.didcomm.oob.receiveInvitation(outOfBandInvitation, { label: 'holder' })
    )
    await expect(processRequest).rejects.toThrow(
      `DCQL request audience 'didcomm:${new DidKey(routing.recipientKey).did}' is not the DID of the service the presentation goes to`
    )
    expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId: proofRecord.threadId })).toEqual([])
  })

  const withRequestService = (
    message: Awaited<ReturnType<typeof createRequest>>['message'],
    recipientKey: Kms.PublicJwk<Kms.Ed25519PublicJwk>
  ): Plaintext => {
    message.service = ServiceDecorator.fromResolvedDidCommService({
      id: '#inline',
      recipientKeys: [recipientKey],
      routingKeys: [],
      serviceEndpoint: 'rxjs:dcql-oob-verifier',
    })
    return message.toJSON()
  }

  test("connectionless without an invitation: a request with only a '~service' is received", async () => {
    const routing = await getRouting()
    const { message, proofRecord } = await createRequest(new DidKey(routing.recipientKey).did)

    await holderAgent.dependencyManager
      .resolve(DidCommMessageReceiver)
      .receiveMessage(withRequestService(message, routing.recipientKey))
    await waitForProofExchangeRecordSubject(holderReplay, {
      threadId: proofRecord.threadId,
      state: DidCommProofState.RequestReceived,
    })
  })

  test("connectionless without an invitation: a request whose '~service' key is not the audience is rejected", async () => {
    const routing = await getRouting()
    const { message, proofRecord } = await createRequest(new DidKey(routing.recipientKey).did)
    const otherKey = (await getRouting()).recipientKey

    await expect(
      holderAgent.dependencyManager
        .resolve(DidCommMessageReceiver)
        .receiveMessage(withRequestService(message, otherKey))
    ).rejects.toThrow(
      `DCQL request audience 'didcomm:${new DidKey(routing.recipientKey).did}' is not the DID of the service the presentation goes to`
    )
    expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId: proofRecord.threadId })).toEqual([])
  })

  test('invitation without a handshake: a request with its thread id over another connection is checked against that connection', async () => {
    const [verifierConnection] = await makeConnection(verifierAgent, holderAgent)
    const routing = await getRouting()
    const audienceDid = new DidKey(routing.recipientKey).did
    const { message, proofRecord } = await createRequest(audienceDid)
    const { outOfBandInvitation } = await verifierAgent.didcomm.oob.createInvitation({
      messages: [message],
      handshake: false,
      routing,
    })
    await holderAgent.didcomm.oob.receiveInvitation(outOfBandInvitation, {
      label: 'holder',
      autoAcceptInvitation: false,
    })

    const { processRequest } = await processRequestResult(() =>
      verifierAgent.dependencyManager.resolve(DidCommMessageSender).sendMessage(
        new DidCommOutboundMessageContext(message, {
          agentContext: verifierAgent.context,
          connection: verifierConnection,
        })
      )
    )
    await expect(processRequest).rejects.toThrow(
      `DCQL request audience 'didcomm:${audienceDid}' is not the verifier DID of the connection`
    )
    expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId: proofRecord.threadId })).toEqual([])
  })
})

describe('DCQL proof format over a DIDComm v2 connection', () => {
  let verifierAgent: DcqlAgent
  let holderAgent: DcqlAgent
  let verifierReplay: EventReplaySubject
  let holderReplay: EventReplaySubject
  let verifierConnectionId: string
  let verifierDid: string
  let holderDid: string
  let issuerDid: string

  const dcqlQuery: DcqlQuery = {
    credentials: [{ id: 'pid', format: 'dc+sd-jwt', meta: { vct_values: [VCT] }, claims: [{ path: ['given_name'] }] }],
  }

  beforeAll(async () => {
    verifierAgent = new Agent(
      getAgentOptions('DCQL v2 verifier', {}, {}, getModules('rxjs:dcql-v2-verifier', ['v1', 'v2']), {
        requireDidcomm: true,
      })
    )
    holderAgent = new Agent(
      getAgentOptions('DCQL v2 holder', {}, {}, getModules('rxjs:dcql-v2-holder', ['v1', 'v2']), {
        requireDidcomm: true,
      })
    )

    setupSubjectTransports([verifierAgent, holderAgent])
    await verifierAgent.initialize()
    await holderAgent.initialize()
    ;[verifierReplay, holderReplay] = setupEventReplaySubjects(
      [verifierAgent, holderAgent],
      [DidCommProofEventTypes.ProofStateChanged]
    )

    const [verifierConnection, holderConnection] = await makeConnection(verifierAgent, holderAgent, {
      didCommVersion: 'v2',
    })
    expect(verifierConnection.didcommVersion).toBe('v2')
    verifierConnectionId = verifierConnection.id
    verifierDid = verifierConnection.did as string
    holderDid = holderConnection.did as string

    const issuerKdv = await createDidKidVerificationMethod(verifierAgent.context)
    verifierAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
    holderAgent.config.setTrustedIssuersForVerification(trustDids(issuerKdv.did))
    issuerDid = issuerKdv.did
    const holderKdv = await createDidKidVerificationMethod(holderAgent.context)
    const sdJwtVc = await verifierAgent.sdJwtVc.sign({
      issuer: { method: 'did', didUrl: issuerKdv.kid },
      holder: { method: 'did', didUrl: holderKdv.kid },
      payload: { vct: VCT, given_name: 'Erika' },
      disclosureFrame: { _sd: ['given_name'] },
    })
    await holderAgent.sdJwtVc.store({
      record: SdJwtVcRecord.fromSdJwtVc(holderAgent.sdJwtVc.fromCompact(sdJwtVc.compact)),
    })
  })

  afterAll(async () => {
    await verifierAgent?.shutdown()
    await holderAgent?.shutdown()
  })

  const requestRejectedAtReceipt = async (
    tamperMessage: (message: DidCommMessage) => void,
    tamperRequest: (request: Record<string, unknown>) => void = () => {}
  ): Promise<{ processRequest: Promise<void> }> => {
    const originalProtocolCreateRequest = DidCommProofV2Protocol.prototype.createRequest
    const protocolCreateRequestSpy = vi
      .spyOn(DidCommProofV2Protocol.prototype, 'createRequest')
      .mockImplementationOnce(async function (this: DidCommProofV2Protocol, ...args) {
        const result = await originalProtocolCreateRequest.apply(this, args)
        tamperMessage(result.message)
        return result
      })
    const originalCreateRequest = DidCommDcqlProofFormatService.prototype.createRequest
    const createRequestSpy = vi
      .spyOn(DidCommDcqlProofFormatService.prototype, 'createRequest')
      .mockImplementationOnce(async function (this: DidCommDcqlProofFormatService, ...args) {
        const result = await originalCreateRequest.apply(this, args)
        tamperRequest(result.attachment.data.json as Record<string, unknown>)
        return result
      })
    const processRequestSpy = vi.spyOn(DidCommDcqlProofFormatService.prototype, 'processRequest')

    try {
      const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
        connectionId: verifierConnectionId,
        protocolVersion: 'v2',
        proofFormats: { dcql: { dcqlQuery } },
      })
      await vi.waitFor(() => expect(processRequestSpy).toHaveBeenCalledOnce(), { timeout: 10000 })
      const processRequest = processRequestSpy.mock.results[0].value as Promise<void>
      await processRequest.catch(() => undefined)
      expect(await holderAgent.didcomm.proofs.findAllByQuery({ threadId })).toEqual([])
      return { processRequest }
    } finally {
      protocolCreateRequestSpy.mockRestore()
      createRequestSpy.mockRestore()
      processRequestSpy.mockRestore()
    }
  }

  test("a request with a 'from' and one 'to' DID is presented, with the 'from' DID as audience", async () => {
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      willConfirm: true,
      proofFormats: { dcql: { dcqlQuery } },
    })
    const holderRecord = await waitForProofExchangeRecordSubject(holderReplay, {
      threadId,
      state: DidCommProofState.RequestReceived,
    })
    const requestMessage = await holderAgent.didcomm.proofs.findRequestMessage(holderRecord.id)
    expect(requestMessage?.from).toBe(verifierDid)
    expect(requestMessage?.to).toEqual([holderDid])

    await holderAgent.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecord.id })
    const verifierRecord = await waitForProofExchangeRecordSubject(verifierReplay, {
      threadId,
      state: DidCommProofState.PresentationReceived,
    })
    expect(verifierRecord.isVerified).toBe(true)
    const presentationMessage = await verifierAgent.didcomm.proofs.findPresentationMessage(verifierRecord.id)
    expect(presentationMessage?.from).toBe(holderDid)
    const request = (await verifierAgent.didcomm.proofs.getFormatData(verifierRecord.id)).request
      ?.dcql as DcqlRequestAttachment
    expect(request.audience).toBe(`didcomm:${verifierDid}`)

    await verifierAgent.didcomm.proofs.acceptPresentation({ proofExchangeRecordId: verifierRecord.id })
    await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.Done })
  })

  test("prover rejects a request whose 'to' has two DIDs", async () => {
    const { processRequest } = await requestRejectedAtReceipt((message) => {
      message.to = [holderDid, 'did:example:other']
    })
    await expect(processRequest).rejects.toThrow(
      "DCQL request over DIDComm v2 must have a 'from' and a 'to' with exactly one DID"
    )
  })

  test("prover rejects an audience whose DID document lacks the keyAgreement keys of the 'from' DID", async () => {
    const { processRequest } = await requestRejectedAtReceipt(
      () => {},
      (request) => {
        request.audience = `didcomm:${issuerDid}`
      }
    )
    await expect(processRequest).rejects.toThrow(
      `DCQL request audience 'didcomm:${issuerDid}' is not the verifier DID of the connection`
    )
  })

  test("prover accepts the short form of the did:peer:4 'from' DID as audience", async () => {
    const shortFormDid = verifierDid.replace(/^(did:peer:4z\w+):z\w+$/, '$1')
    expect(shortFormDid).not.toBe(verifierDid)

    const originalCreateRequest = DidCommDcqlProofFormatService.prototype.createRequest
    const createRequestSpy = vi
      .spyOn(DidCommDcqlProofFormatService.prototype, 'createRequest')
      .mockImplementationOnce(async function (this: DidCommDcqlProofFormatService, ...args) {
        const result = await originalCreateRequest.apply(this, args)
        ;(result.attachment.data.json as Record<string, unknown>).audience = `didcomm:${shortFormDid}`
        return result
      })
    const { threadId } = await verifierAgent.didcomm.proofs.requestProof({
      connectionId: verifierConnectionId,
      protocolVersion: 'v2',
      proofFormats: { dcql: { dcqlQuery } },
    })
    createRequestSpy.mockRestore()
    await waitForProofExchangeRecordSubject(holderReplay, { threadId, state: DidCommProofState.RequestReceived })
  })
})
