import type { DidRepository, JsonObject, KeyDidCreateOptions } from '@credo-ts/core'
import {
  AgentContext,
  CacheModuleConfig,
  DidKey,
  DidResolverService,
  DidsApi,
  DidsModuleConfig,
  defaultDocumentLoader,
  InjectionSymbols,
  InMemoryLruCache,
  JsonLdModuleConfig,
  KeyDidRegistrar,
  KeyDidResolver,
  Kms,
  RecordNotFoundError,
  SignatureSuiteToken,
  W3cV2CredentialRecord,
  W3cV2CredentialService,
  W3cV2CredentialsModuleConfig,
} from '@credo-ts/core'
import type { DataIntegrityCredential, DataIntegrityCredentialRequest } from '@credo-ts/didcomm'
import {
  DidCommCredentialExchangeRecord,
  DidCommCredentialPreviewAttribute,
  DidCommCredentialRole,
  DidCommCredentialState,
  DidCommDataIntegrityCredentialFormatService,
} from '@credo-ts/didcomm'
import { Subject } from 'rxjs'
import { InMemoryStorageService } from '../../../tests/InMemoryStorageService'
// Registered by the W3cDataIntegrityModule in a real agent, wired manually here
import { EcdsaJcs2019Cryptosuite } from '../../core/src/modules/w3c-di/cryptosuites/ecdsa-jcs-2019/EcdsaJcs2019Cryptosuite'
import { EddsaJcs2022Cryptosuite } from '../../core/src/modules/w3c-di/cryptosuites/eddsa-jcs-2022/EddsaJcs2022Cryptosuite'
import { W3cDataIntegrityCryptosuiteToken } from '../../core/src/modules/w3c-di/cryptosuites/types'
import {
  agentDependencies,
  createDidKidVerificationMethod,
  getAgentConfig,
  getAgentContext,
  testLogger,
  trustDids,
} from '../../core/tests'

const agentConfig = getAgentConfig('data integrity format service (vcdm 2.0)')
const inMemoryStorageService = new InMemoryStorageService()

const didsModuleConfig = new DidsModuleConfig({
  registrars: [new KeyDidRegistrar()],
  resolvers: [new KeyDidResolver()],
})

const agentContext = getAgentContext({
  registerInstances: [
    [InjectionSymbols.Stop$, new Subject<boolean>()],
    [InjectionSymbols.AgentDependencies, agentDependencies],
    [InjectionSymbols.FileSystem, new agentDependencies.FileSystem()],
    [InjectionSymbols.StorageService, inMemoryStorageService],
    [InjectionSymbols.Logger, testLogger],
    [DidsModuleConfig, didsModuleConfig],
    [DidResolverService, new DidResolverService(testLogger, didsModuleConfig, {} as unknown as DidRepository)],
    [JsonLdModuleConfig, new JsonLdModuleConfig({ documentLoader: defaultDocumentLoader })],
    [W3cV2CredentialsModuleConfig, new W3cV2CredentialsModuleConfig()],
    [SignatureSuiteToken, 'default'],
    [
      W3cDataIntegrityCryptosuiteToken,
      {
        cryptosuiteClass: EddsaJcs2022Cryptosuite,
        cryptosuite: 'eddsa-jcs-2022',
        supportedPublicJwkTypes: [Kms.Ed25519PublicJwk],
      },
    ],
    [
      W3cDataIntegrityCryptosuiteToken,
      {
        cryptosuiteClass: EcdsaJcs2019Cryptosuite,
        cryptosuite: 'ecdsa-jcs-2019',
        supportedPublicJwkTypes: [Kms.P256PublicJwk, Kms.P384PublicJwk],
      },
    ],
    [CacheModuleConfig, new CacheModuleConfig({ cache: new InMemoryLruCache({ limit: 500 }) })],
  ],
  agentConfig,
})

agentContext.dependencyManager.registerInstance(AgentContext, agentContext)

const dataIntegrityCredentialFormatService = new DidCommDataIntegrityCredentialFormatService()

/** Runs the offer and request steps for an unbound data model 2.0 credential issued by `issuerDid` with the given claims */
async function offerAndRequest(issuerDid: string, credentialSubject: JsonObject = { name: 'John', age: '25' }) {
  const credentialExchangeRecord = new DidCommCredentialExchangeRecord({
    protocolVersion: 'v2',
    role: DidCommCredentialRole.Issuer,
    state: DidCommCredentialState.ProposalReceived,
    threadId: 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f',
  })

  const { attachment: offerAttachment, previewAttributes } = await dataIntegrityCredentialFormatService.createOffer(
    agentContext,
    {
      credentialExchangeRecord,
      credentialFormats: {
        dataIntegrity: {
          credential: {
            '@context': ['https://www.w3.org/ns/credentials/v2'],
            type: ['VerifiableCredential'],
            issuer: issuerDid,
            validFrom: '2024-01-01T00:00:00Z',
            credentialSubject,
          },
          bindingRequired: false,
        },
      },
    }
  )
  credentialExchangeRecord.credentialAttributes = previewAttributes?.map(
    (attribute) => new DidCommCredentialPreviewAttribute(attribute)
  )

  const { attachment: requestAttachment } = await dataIntegrityCredentialFormatService.acceptOffer(agentContext, {
    credentialExchangeRecord,
    offerAttachment,
    credentialFormats: { dataIntegrity: {} },
  })

  return { credentialExchangeRecord, offerAttachment, requestAttachment }
}

describe('data integrity format service (vcdm 2.0)', () => {
  afterEach(async () => {
    inMemoryStorageService.contextCorrelationIdToRecords = {}
    vi.restoreAllMocks()
  })

  test('issuance flow for a data model 2.0 credential secured with a DataIntegrityProof', async () => {
    const { did, verificationMethod } = await createDidKidVerificationMethod(agentContext)
    agentContext.config.setTrustedIssuersForVerification(trustDids(did))

    const credential = {
      '@context': ['https://www.w3.org/ns/credentials/v2'],
      type: ['VerifiableCredential'],
      issuer: did,
      validFrom: '2024-01-01T00:00:00Z',
      credentialSubject: { name: 'John', age: '25' },
    }

    const credentialExchangeRecord = new DidCommCredentialExchangeRecord({
      protocolVersion: 'v2',
      role: DidCommCredentialRole.Issuer,
      state: DidCommCredentialState.ProposalReceived,
      threadId: 'f365c1a5-2baf-4873-9432-fa83790a9c30',
    })

    // Offer: the advertised data model version is derived from the offered credential
    const { attachment: offerAttachment, previewAttributes } = await dataIntegrityCredentialFormatService.createOffer(
      agentContext,
      {
        credentialExchangeRecord,
        credentialFormats: { dataIntegrity: { credential, bindingRequired: false } },
      }
    )

    expect(offerAttachment.getDataAsJson()).toMatchObject({ data_model_versions_supported: ['2.0'] })

    // Normally set by the credential protocol from the offer preview
    credentialExchangeRecord.credentialAttributes = previewAttributes?.map(
      (attribute) => new DidCommCredentialPreviewAttribute(attribute)
    )

    // Request: the holder echoes the negotiated version
    await dataIntegrityCredentialFormatService.processOffer(agentContext, {
      credentialExchangeRecord,
      attachment: offerAttachment,
    })

    const { attachment: requestAttachment } = await dataIntegrityCredentialFormatService.acceptOffer(agentContext, {
      credentialExchangeRecord,
      offerAttachment,
      credentialFormats: { dataIntegrity: {} },
    })

    expect(requestAttachment.getDataAsJson<DataIntegrityCredentialRequest>().data_model_version).toBe('2.0')

    // Issue: the issuer picks the cryptosuite, it is not negotiated
    const { attachment: credentialAttachment } = await dataIntegrityCredentialFormatService.acceptRequest(
      agentContext,
      {
        credentialExchangeRecord,
        offerAttachment,
        requestAttachment,
        credentialFormats: {
          dataIntegrity: { cryptosuite: 'eddsa-jcs-2022', issuerVerificationMethod: verificationMethod.id },
        },
      }
    )

    const { credential: issuedCredential } = credentialAttachment.getDataAsJson<DataIntegrityCredential>()
    expect(issuedCredential).toMatchObject({
      '@context': ['https://www.w3.org/ns/credentials/v2'],
      proof: { type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022' },
    })

    // Store: a data model 2.0 credential lands in a W3cV2CredentialRecord
    await dataIntegrityCredentialFormatService.processCredential(agentContext, {
      credentialExchangeRecord,
      attachment: credentialAttachment,
      requestAttachment,
      offerAttachment,
    })

    // The binding uses the format's record type, which is what the credential protocol uses to
    // route deletion back to this format service
    expect(credentialExchangeRecord.credentials).toEqual([
      {
        credentialRecordType: dataIntegrityCredentialFormatService.credentialRecordType,
        credentialRecordId: expect.any(String),
      },
    ])

    const credentialRecordId = credentialExchangeRecord.credentials[0].credentialRecordId
    const w3cV2CredentialService = agentContext.dependencyManager.resolve(W3cV2CredentialService)
    const storedRecord = await w3cV2CredentialService.getCredentialRecordById(agentContext, credentialRecordId)
    expect(storedRecord).toBeInstanceOf(W3cV2CredentialRecord)

    // Delete: the record is found in the data model 2.0 store and removed from there
    await dataIntegrityCredentialFormatService.deleteCredentialById(agentContext, credentialRecordId)
    await expect(w3cV2CredentialService.getCredentialRecordById(agentContext, credentialRecordId)).rejects.toThrow(
      RecordNotFoundError
    )
    await expect(
      dataIntegrityCredentialFormatService.deleteCredentialById(agentContext, credentialRecordId)
    ).rejects.toThrow(RecordNotFoundError)
  })

  test('accepts a received credential whose claims include zero, false and an empty string', async () => {
    const { did, verificationMethod } = await createDidKidVerificationMethod(agentContext)
    agentContext.config.setTrustedIssuersForVerification(trustDids(did))
    const { offerAttachment, requestAttachment, credentialExchangeRecord } = await offerAndRequest(did, {
      name: 'John',
      minimumAge: 0,
      verified: false,
      nickname: '',
    })

    const { attachment: credentialAttachment } = await dataIntegrityCredentialFormatService.acceptRequest(
      agentContext,
      {
        credentialExchangeRecord,
        offerAttachment,
        requestAttachment,
        credentialFormats: {
          dataIntegrity: { cryptosuite: 'eddsa-jcs-2022', issuerVerificationMethod: verificationMethod.id },
        },
      }
    )

    const { credential: issuedCredential } = credentialAttachment.getDataAsJson<DataIntegrityCredential>()
    expect(issuedCredential.credentialSubject).toEqual({ name: 'John', minimumAge: 0, verified: false, nickname: '' })

    // The offered and the received subject are compared claim by claim; a falsy value is still a value
    await dataIntegrityCredentialFormatService.processCredential(agentContext, {
      credentialExchangeRecord,
      attachment: credentialAttachment,
      requestAttachment,
      offerAttachment,
    })
    expect(credentialExchangeRecord.credentials).toHaveLength(1)
  })

  test('selects a cryptosuite supporting the issuer key when none is provided', async () => {
    const { did, verificationMethod } = await createDidKidVerificationMethod(agentContext)
    const { offerAttachment, requestAttachment, credentialExchangeRecord } = await offerAndRequest(did)

    const { attachment: credentialAttachment } = await dataIntegrityCredentialFormatService.acceptRequest(
      agentContext,
      {
        credentialExchangeRecord,
        offerAttachment,
        requestAttachment,
        credentialFormats: { dataIntegrity: { issuerVerificationMethod: verificationMethod.id } },
      }
    )

    const { credential: issuedCredential } = credentialAttachment.getDataAsJson<DataIntegrityCredential>()
    expect(issuedCredential).toMatchObject({
      proof: { type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022' },
    })
  })

  test.each(['P-256', 'P-384'] as const)(
    'selects ecdsa-jcs-2019 for a %s issuer key and the holder accepts the credential',
    async (crv) => {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const { keyId } = await kms.createKey({ type: { kty: 'EC', crv } })
      const { didState } = await agentContext.dependencyManager
        .resolve(DidsApi)
        .create<KeyDidCreateOptions>({ method: 'key', options: { keyId } })
      const did = didState.did as string
      agentContext.config.setTrustedIssuersForVerification(trustDids(did))
      const verificationMethod = didState.didDocument?.dereferenceKey(
        `${did}#${DidKey.fromDid(did).publicJwk.fingerprint}`,
        ['assertionMethod']
      )
      if (!verificationMethod) throw new Error('No verification method found')

      const { offerAttachment, requestAttachment, credentialExchangeRecord } = await offerAndRequest(did)

      const { attachment: credentialAttachment } = await dataIntegrityCredentialFormatService.acceptRequest(
        agentContext,
        {
          credentialExchangeRecord,
          offerAttachment,
          requestAttachment,
          credentialFormats: { dataIntegrity: { issuerVerificationMethod: verificationMethod.id } },
        }
      )

      const { credential: issuedCredential } = credentialAttachment.getDataAsJson<DataIntegrityCredential>()
      expect(issuedCredential).toMatchObject({
        proof: { type: 'DataIntegrityProof', cryptosuite: 'ecdsa-jcs-2019', verificationMethod: verificationMethod.id },
      })

      // The holder verifies the proof before storing the credential
      const verifyProofSpy = vi.spyOn(EcdsaJcs2019Cryptosuite.prototype, 'verifyProof')
      await dataIntegrityCredentialFormatService.processCredential(agentContext, {
        credentialExchangeRecord,
        attachment: credentialAttachment,
        requestAttachment,
        offerAttachment,
      })
      expect(verifyProofSpy).toHaveBeenCalledOnce()
      await expect(verifyProofSpy.mock.results[0].value).resolves.toMatchObject({ verified: true })
      expect(credentialExchangeRecord.credentials).toHaveLength(1)
    }
  )

  test('rejects the anoncreds cryptosuite for a data model 2.0 credential', async () => {
    const { did } = await createDidKidVerificationMethod(agentContext)
    const { offerAttachment, requestAttachment, credentialExchangeRecord } = await offerAndRequest(did)

    await expect(
      dataIntegrityCredentialFormatService.acceptRequest(agentContext, {
        credentialExchangeRecord,
        offerAttachment,
        requestAttachment,
        credentialFormats: { dataIntegrity: { cryptosuite: 'anoncreds-2023' } },
      })
    ).rejects.toThrow("The 'anoncreds-2023' cryptosuite cannot be used to secure a VC Data Model 2.0 credential")
  })

  test('determines the data model version from the base context only', async () => {
    const { did } = await createDidKidVerificationMethod(agentContext)

    const credentialExchangeRecord = new DidCommCredentialExchangeRecord({
      protocolVersion: 'v2',
      role: DidCommCredentialRole.Issuer,
      state: DidCommCredentialState.ProposalReceived,
      threadId: '2b1f6e7c-8d9a-4b3c-9e1f-0a2b3c4d5e6f',
    })

    // A credential listing both base contexts is classified by the first one
    const { attachment: offerAttachment } = await dataIntegrityCredentialFormatService.createOffer(agentContext, {
      credentialExchangeRecord,
      credentialFormats: {
        dataIntegrity: {
          credential: {
            '@context': ['https://www.w3.org/ns/credentials/v2', 'https://www.w3.org/2018/credentials/v1'],
            type: ['VerifiableCredential'],
            issuer: did,
            validFrom: '2024-01-01T00:00:00Z',
            credentialSubject: { name: 'John' },
          },
          bindingRequired: false,
        },
      },
    })
    expect(offerAttachment.getDataAsJson()).toMatchObject({ data_model_versions_supported: ['2.0'] })

    await expect(
      dataIntegrityCredentialFormatService.createOffer(agentContext, {
        credentialExchangeRecord,
        credentialFormats: {
          dataIntegrity: {
            credential: {
              '@context': ['https://www.w3.org/ns/credentials/examples/v2', 'https://www.w3.org/ns/credentials/v2'],
              type: ['VerifiableCredential'],
              issuer: did,
              validFrom: '2024-01-01T00:00:00Z',
              credentialSubject: { name: 'John' },
            },
            bindingRequired: false,
          },
        },
      })
    ).rejects.toThrow('Cannot determine credential version from @context')
  })

  test('rejects the anoncreds link secret binding method for a data model 2.0 credential', async () => {
    const { did } = await createDidKidVerificationMethod(agentContext)

    const credentialExchangeRecord = new DidCommCredentialExchangeRecord({
      protocolVersion: 'v2',
      role: DidCommCredentialRole.Issuer,
      state: DidCommCredentialState.ProposalReceived,
      threadId: '9f2a1d0e-3c4b-4a1f-8f2e-7b6c5d4e3f21',
    })

    await expect(
      dataIntegrityCredentialFormatService.createOffer(agentContext, {
        credentialExchangeRecord,
        credentialFormats: {
          dataIntegrity: {
            credential: {
              '@context': ['https://www.w3.org/ns/credentials/v2'],
              type: ['VerifiableCredential'],
              issuer: did,
              validFrom: '2024-01-01T00:00:00Z',
              credentialSubject: { name: 'John' },
            },
            bindingRequired: true,
            anonCredsLinkSecretBinding: {
              credentialDefinitionId: 'did:indy:local:LjgpST2rjsoxYegQDRm7EL/anoncreds/v0/CLAIM_DEF/1/tag',
            },
          },
        },
      })
    ).rejects.toThrow('The anoncreds link secret binding method is not supported for VC Data Model 2.0 credentials.')
  })
})
