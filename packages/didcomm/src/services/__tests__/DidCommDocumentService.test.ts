import type { AgentContext, VerificationMethod } from '@credo-ts/core'
import {
  DidCommV1Service,
  DidDocument,
  DidDocumentBuilder,
  DidKey,
  DidRepository,
  DidResolverService,
  didDocumentToNumAlgo2Did,
  didDocumentToNumAlgo4Did,
  didToNumAlgo4DidDocument,
  getEd25519VerificationKey2018,
  getX25519KeyAgreementKey2019,
  IndyAgentService,
  JsonTransformer,
  Kms,
  NewDidCommV2Service,
  NewDidCommV2ServiceEndpoint,
  RecordNotFoundError,
  TypedArrayEncoder,
  verkeyToPublicJwk,
} from '@credo-ts/core'
import type { MockedClassConstructor } from '../../../../../tests/types'
import { getAgentContext, mockFunction } from '../../../../core/tests/helpers'
import { DidCommDocumentService } from '../DidCommDocumentService'

vi.mock('../../../../core/src/modules/dids/services/DidResolverService')
const DidResolverServiceMock = DidResolverService as MockedClassConstructor<typeof DidResolverService>

vi.mock('../../../../core/src/modules/dids/services/DidResolverService')
const DidRepositoryMock = DidRepository as MockedClassConstructor<typeof DidRepository>

describe('DidCommDocumentService', () => {
  let didCommDocumentService: DidCommDocumentService
  let didResolverService: DidResolverService
  let didRepository: DidRepository
  let agentContext: AgentContext

  beforeEach(async () => {
    didResolverService = new DidResolverServiceMock()
    // Built on the mocked resolveDidDocument, which the tests set up and check
    mockFunction(didResolverService.dereferenceVerificationMethod).mockImplementation(
      async (agentContext, didUrl, { allowedPurposes } = {}) => {
        const didDocument = await didResolverService.resolveDidDocument(agentContext, didUrl)
        return { verificationMethod: didDocument.dereferenceKey(didUrl, allowedPurposes), didDocument }
      }
    )
    didRepository = new DidRepositoryMock()
    didCommDocumentService = new DidCommDocumentService(didResolverService, didRepository)
    agentContext = getAgentContext()
  })

  describe('resolveServicesFromDid', () => {
    test('throw error when resolveDidDocument fails', async () => {
      const error = new Error('test')
      mockFunction(didResolverService.resolveDidDocument).mockRejectedValue(error)

      await expect(didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:alice')).rejects.toThrow(
        error
      )
    })

    test('resolves IndyAgentService', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
          service: [
            new IndyAgentService({
              id: 'test-id',
              serviceEndpoint: 'https://test.com',
              recipientKeys: ['Q4zqM7aXqm7gDQkUVLng9h'],
              routingKeys: ['DADEajsDSaksLng9h'],
              priority: 5,
            }),
          ],
        })
      )

      const resolved = await didCommDocumentService.resolveServicesFromDid(
        agentContext,
        'did:sov:Q4zqM7aXqm7gDQkUVLng9h'
      )
      expect(didResolverService.resolveDidDocument).toHaveBeenCalledWith(agentContext, 'did:sov:Q4zqM7aXqm7gDQkUVLng9h')

      expect(resolved).toHaveLength(1)
      expect(resolved[0]).toMatchObject({
        id: 'test-id',
        serviceEndpoint: 'https://test.com',
        recipientKeys: [verkeyToPublicJwk('Q4zqM7aXqm7gDQkUVLng9h')],
        routingKeys: [verkeyToPublicJwk('DADEajsDSaksLng9h')],
      })
    })

    test('resolves DidCommV1Service', async () => {
      const publicKeyBase58Ed25519 = 'GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8'
      const publicKeyBase58X25519 = 'S3AQEEKkGYrrszT9D55ozVVX2XixYp8uynqVm4okbud'

      const Ed25519VerificationMethod: VerificationMethod = {
        type: 'Ed25519VerificationKey2018',
        controller: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
        id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h#key-1',
        publicKeyBase58: publicKeyBase58Ed25519,
      }
      const X25519VerificationMethod: VerificationMethod = {
        type: 'X25519KeyAgreementKey2019',
        controller: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
        id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h#key-agreement-1',
        publicKeyBase58: publicKeyBase58X25519,
      }

      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: [
            'https://w3id.org/did/v1',
            'https://w3id.org/security/suites/ed25519-2018/v1',
            'https://w3id.org/security/suites/x25519-2019/v1',
          ],
          id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
          verificationMethod: [Ed25519VerificationMethod, X25519VerificationMethod],
          authentication: [Ed25519VerificationMethod.id],
          keyAgreement: [X25519VerificationMethod.id],
          service: [
            new DidCommV1Service({
              id: 'test-id',
              serviceEndpoint: 'https://test.com',
              recipientKeys: [X25519VerificationMethod.id],
              routingKeys: [Ed25519VerificationMethod.id],
              priority: 5,
            }),
          ],
        })
      )

      const resolved = await didCommDocumentService.resolveServicesFromDid(
        agentContext,
        'did:sov:Q4zqM7aXqm7gDQkUVLng9h'
      )
      expect(didResolverService.resolveDidDocument).toHaveBeenCalledWith(agentContext, 'did:sov:Q4zqM7aXqm7gDQkUVLng9h')

      const ed25519Key = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'Ed25519',
        publicKey: TypedArrayEncoder.fromBase58(publicKeyBase58Ed25519),
      })
      expect(resolved).toHaveLength(1)
      expect(resolved[0].id).toEqual('test-id')
      expect(resolved[0].serviceEndpoint).toEqual('https://test.com')
      expect(resolved[0].recipientKeys[0].equals(ed25519Key)).toBe(true)
      expect(resolved[0].routingKeys[0].equals(ed25519Key)).toBe(true)
    })

    test('resolves specific DidCommV1Service', async () => {
      const publicKeyBase58Ed25519 = 'GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8'
      const publicKeyBase58X25519 = 'S3AQEEKkGYrrszT9D55ozVVX2XixYp8uynqVm4okbud'

      const Ed25519VerificationMethod: VerificationMethod = {
        type: 'Ed25519VerificationKey2018',
        controller: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
        id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h#key-1',
        publicKeyBase58: publicKeyBase58Ed25519,
      }
      const X25519VerificationMethod: VerificationMethod = {
        type: 'X25519KeyAgreementKey2019',
        controller: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
        id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h#key-agreement-1',
        publicKeyBase58: publicKeyBase58X25519,
      }

      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: [
            'https://w3id.org/did/v1',
            'https://w3id.org/security/suites/ed25519-2018/v1',
            'https://w3id.org/security/suites/x25519-2019/v1',
          ],
          id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
          verificationMethod: [Ed25519VerificationMethod, X25519VerificationMethod],
          authentication: [Ed25519VerificationMethod.id],
          keyAgreement: [X25519VerificationMethod.id],
          service: [
            new DidCommV1Service({
              id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h#test-id',
              serviceEndpoint: 'https://test.com',
              recipientKeys: [X25519VerificationMethod.id],
              routingKeys: [Ed25519VerificationMethod.id],
              priority: 5,
            }),
            new DidCommV1Service({
              id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h#test-id-2',
              serviceEndpoint: 'wss://test.com',
              recipientKeys: [X25519VerificationMethod.id],
              routingKeys: [Ed25519VerificationMethod.id],
              priority: 6,
            }),
          ],
        })
      )

      let resolved = await didCommDocumentService.resolveServicesFromDid(
        agentContext,
        'did:sov:Q4zqM7aXqm7gDQkUVLng9h#test-id'
      )
      expect(didResolverService.resolveDidDocument).toHaveBeenCalledWith(agentContext, 'did:sov:Q4zqM7aXqm7gDQkUVLng9h')

      expect(resolved).toHaveLength(1)
      const ed25519Key = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'Ed25519',
        publicKey: TypedArrayEncoder.fromBase58(publicKeyBase58Ed25519),
      })
      expect(resolved).toHaveLength(1)
      expect(resolved[0].id).toEqual('did:sov:Q4zqM7aXqm7gDQkUVLng9h#test-id')
      expect(resolved[0].serviceEndpoint).toEqual('https://test.com')
      expect(resolved[0].recipientKeys[0].equals(ed25519Key)).toBe(true)
      expect(resolved[0].routingKeys[0].equals(ed25519Key)).toBe(true)

      resolved = await didCommDocumentService.resolveServicesFromDid(
        agentContext,
        'did:sov:Q4zqM7aXqm7gDQkUVLng9h#test-id-2'
      )
      expect(didResolverService.resolveDidDocument).toHaveBeenCalledWith(agentContext, 'did:sov:Q4zqM7aXqm7gDQkUVLng9h')

      expect(resolved[0].id).toEqual('did:sov:Q4zqM7aXqm7gDQkUVLng9h#test-id-2')
      expect(resolved[0].serviceEndpoint).toEqual('wss://test.com')
      expect(resolved[0].recipientKeys[0].equals(ed25519Key)).toBe(true)
      expect(resolved[0].routingKeys[0].equals(ed25519Key)).toBe(true)
      expect(resolved).toHaveLength(1)
    })

    describe('a DID URL for a service with a relative id', () => {
      const did = 'did:example:relative'
      const recipientKey: VerificationMethod = {
        type: 'Ed25519VerificationKey2018',
        controller: did,
        id: '#key-1',
        publicKeyBase58: 'GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8',
      }
      const createService = (id: string, serviceEndpoint: string) =>
        new DidCommV1Service({ id, serviceEndpoint, recipientKeys: [recipientKey.id], priority: 0 })

      test('resolves the service it identifies', async () => {
        mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
          new DidDocument({
            id: did,
            verificationMethod: [recipientKey],
            authentication: [recipientKey.id],
            service: [
              createService('#inline-0', 'https://first.example'),
              createService('#inline-1', 'https://second.example'),
            ],
          })
        )

        const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, `${did}#inline-1`)

        expect(resolved.map(({ serviceEndpoint }) => serviceEndpoint)).toEqual(['https://second.example'])
      })

      test('throws when two services have the same id', async () => {
        mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
          new DidDocument({
            id: did,
            verificationMethod: [recipientKey],
            authentication: [recipientKey.id],
            service: [
              createService('#inline-0', 'https://first.example'),
              createService('#inline-0', 'https://second.example'),
            ],
          })
        )

        await expect(didCommDocumentService.resolveServicesFromDid(agentContext, `${did}#inline-0`)).rejects.toThrow(
          /Conflicting definitions/
        )
      })
    })

    test('resolves the did without the query of a did url, which could select another version', async () => {
      const did = 'did:example:versioned'
      const recipientKey = {
        type: 'Ed25519VerificationKey2018',
        controller: did,
        id: '#key-1',
        publicKeyBase58: 'GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8',
      }
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          id: did,
          verificationMethod: [recipientKey],
          authentication: [recipientKey.id],
          service: [
            new DidCommV1Service({
              id: '#inline-0',
              serviceEndpoint: 'https://current.example',
              recipientKeys: [recipientKey.id],
              priority: 0,
            }),
          ],
        })
      )
      const didUrl = `${did}?versionTime=2021-01-01T00:00:00Z`

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, didUrl)
      const { versions } = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(agentContext, didUrl)

      expect(resolved.map(({ serviceEndpoint }) => serviceEndpoint)).toEqual(['https://current.example'])
      expect(versions).toEqual(['v1'])
      expect(mockFunction(didResolverService.resolveDidDocument).mock.calls).toEqual([
        [agentContext, did],
        [agentContext, did],
      ])
    })

    test('resolves NewDidCommV2Service routingKeys for mediation (DIDCommMessaging endpoint)', async () => {
      const publicKeyBase58Ed25519 = 'GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8'
      const publicKeyBase58X25519 = 'S3AQEEKkGYrrszT9D55ozVVX2XixYp8uynqVm4okbud'

      const Ed25519VerificationMethod: VerificationMethod = {
        type: 'Ed25519VerificationKey2018',
        controller: 'did:example:mobile',
        id: 'did:example:mobile#key-1',
        publicKeyBase58: publicKeyBase58Ed25519,
      }
      const X25519VerificationMethod: VerificationMethod = {
        type: 'X25519KeyAgreementKey2019',
        controller: 'did:example:mobile',
        id: 'did:example:mobile#key-agreement-1',
        publicKeyBase58: publicKeyBase58X25519,
      }

      const holderDoc = new DidDocument({
        context: [
          'https://w3id.org/did/v1',
          'https://w3id.org/security/suites/ed25519-2018/v1',
          'https://w3id.org/security/suites/x25519-2019/v1',
        ],
        id: 'did:example:mobile',
        verificationMethod: [Ed25519VerificationMethod, X25519VerificationMethod],
        authentication: [Ed25519VerificationMethod.id],
        keyAgreement: [X25519VerificationMethod.id],
        service: [
          new NewDidCommV2Service({
            id: 'did:example:mobile#dm',
            serviceEndpoint: new NewDidCommV2ServiceEndpoint({
              uri: 'wss://mediator.example/didcomm',
              accept: ['didcomm/v2'],
              routingKeys: [Ed25519VerificationMethod.id],
            }),
          }),
        ],
      })

      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(holderDoc)

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:mobile')
      expect(resolved).toHaveLength(1)
      expect(resolved[0].serviceEndpoint).toEqual('wss://mediator.example/didcomm')
      expect(resolved[0].routingKeys).toHaveLength(1)
      const ed25519Key = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'Ed25519',
        publicKey: TypedArrayEncoder.fromBase58(publicKeyBase58Ed25519),
      })
      expect(resolved[0].routingKeys[0].equals(ed25519Key)).toBe(true)
    })

    test('resolves one service per serviceEndpoint entry of a DIDComm v2 service, in order', async () => {
      const aliceDoc = new DidDocument({
        id: 'did:example:alice',
        service: [
          new NewDidCommV2Service({
            id: 'did:example:alice#dm',
            serviceEndpoint: [
              new NewDidCommV2ServiceEndpoint({ uri: 'https://primary.example/didcomm' }),
              new NewDidCommV2ServiceEndpoint({ uri: 'wss://fallback.example/didcomm' }),
            ],
          }),
        ],
      })
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(aliceDoc)

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:alice')

      expect(resolved.map((service) => service.serviceEndpoint)).toEqual([
        'https://primary.example/didcomm',
        'wss://fallback.example/didcomm',
      ])
      expect(resolved.map((service) => service.id)).toEqual(['did:example:alice#dm', 'did:example:alice#dm'])
    })

    test('skips a serviceEndpoint entry whose routing keys do not resolve and keeps the others', async () => {
      const aliceDoc = new DidDocument({
        id: 'did:example:alice',
        service: [
          new NewDidCommV2Service({
            id: 'did:example:alice#dm',
            serviceEndpoint: [
              new NewDidCommV2ServiceEndpoint({
                uri: 'https://primary.example/didcomm',
                routingKeys: ['did:example:mediator#key-1'],
              }),
              new NewDidCommV2ServiceEndpoint({ uri: 'wss://fallback.example/didcomm' }),
            ],
          }),
        ],
      })
      mockFunction(didResolverService.resolveDidDocument).mockImplementation(async (_agentContext, did) => {
        if (did === 'did:example:alice') return aliceDoc
        throw new Error(`Unable to resolve ${did}`)
      })

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:alice')

      expect(resolved.map((service) => service.serviceEndpoint)).toEqual(['wss://fallback.example/didcomm'])
    })

    test('throws when no serviceEndpoint entry of a DIDComm v2 service resolves', async () => {
      const aliceDoc = new DidDocument({
        id: 'did:example:alice',
        service: [
          new NewDidCommV2Service({
            id: 'did:example:alice#dm',
            serviceEndpoint: new NewDidCommV2ServiceEndpoint({
              uri: 'https://primary.example/didcomm',
              routingKeys: ['did:example:mediator#key-1'],
            }),
          }),
        ],
      })
      mockFunction(didResolverService.resolveDidDocument).mockImplementation(async (_agentContext, did) => {
        if (did === 'did:example:alice') return aliceDoc
        throw new Error(`Unable to resolve ${did}`)
      })

      await expect(didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:alice')).rejects.toThrow(
        'Unable to resolve did:example:mediator#key-1'
      )
    })

    test('resolves keyAgreement routing keys for a DIDComm v2 service', async () => {
      const mediatorKeyAgreementKey = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'X25519',
        publicKey: new Uint8Array(32).fill(7),
      })
      const bareDidKeyRoutingKey = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'X25519',
        publicKey: TypedArrayEncoder.fromBase58('S3AQEEKkGYrrszT9D55ozVVX2XixYp8uynqVm4okbud'),
      })
      const mediatorDoc = new DidDocument({
        context: ['https://w3id.org/did/v1', 'https://w3id.org/security/suites/x25519-2019/v1'],
        id: 'did:example:mediator',
        verificationMethod: [
          {
            id: 'did:example:mediator#kx',
            type: 'X25519KeyAgreementKey2019',
            controller: 'did:example:mediator',
            publicKeyBase58: TypedArrayEncoder.toBase58(mediatorKeyAgreementKey.publicKey.publicKey),
          },
        ],
        keyAgreement: ['did:example:mediator#kx'],
      })
      const aliceDoc = new DidDocument({
        id: 'did:example:alice',
        service: [
          new NewDidCommV2Service({
            id: 'did:example:alice#dm',
            serviceEndpoint: new NewDidCommV2ServiceEndpoint({
              uri: 'https://mediator.example/didcomm',
              routingKeys: ['did:example:mediator#kx', new DidKey(bareDidKeyRoutingKey).did],
            }),
          }),
        ],
      })
      mockFunction(didResolverService.resolveDidDocument).mockImplementation(async (_, did) =>
        did.startsWith('did:example:mediator') ? mediatorDoc : aliceDoc
      )

      const [resolved] = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:alice')

      expect(resolved.routingKeys).toHaveLength(2)
      expect(resolved.routingKeys[0].equals(mediatorKeyAgreementKey)).toBe(true)
      expect(resolved.routingKeys[0].keyId).toBe('did:example:mediator#kx')
      expect(resolved.routingKeys[1].equals(bareDidKeyRoutingKey)).toBe(true)
    })

    test('resolves a DIDComm v2.0 service whose serviceEndpoint is a string', async () => {
      const mediatorKeyAgreementKey = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'X25519',
        publicKey: new Uint8Array(32).fill(7),
      })
      const mediatorDoc = new DidDocument({
        id: 'did:example:mediator',
        verificationMethod: [
          {
            id: 'did:example:mediator#kx',
            type: 'X25519KeyAgreementKey2019',
            controller: 'did:example:mediator',
            publicKeyBase58: TypedArrayEncoder.toBase58(mediatorKeyAgreementKey.publicKey.publicKey),
          },
        ],
        keyAgreement: ['did:example:mediator#kx'],
      })
      // Parsed from JSON, as resolvers do, so the service keeps its DIDCommMessaging type
      const aliceDoc = JsonTransformer.fromJSON(
        {
          id: 'did:example:alice',
          service: [
            {
              id: 'did:example:alice#dm',
              type: 'DIDCommMessaging',
              serviceEndpoint: 'https://mediator.example/didcomm',
              routingKeys: ['did:example:mediator#kx'],
              accept: ['didcomm/v2'],
            },
          ],
        },
        DidDocument
      )
      mockFunction(didResolverService.resolveDidDocument).mockImplementation(async (_, did) =>
        did.startsWith('did:example:mediator') ? mediatorDoc : aliceDoc
      )

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:alice')

      expect(resolved).toHaveLength(1)
      expect(resolved[0].serviceEndpoint).toBe('https://mediator.example/didcomm')
      expect(resolved[0].routingKeys).toHaveLength(1)
      expect(resolved[0].routingKeys[0].equals(mediatorKeyAgreementKey)).toBe(true)
    })

    test('uses one keyAgreement hop for a DIDComm v2 mediator DID endpoint', async () => {
      const mediatorKeyAgreementKey = Kms.PublicJwk.fromPublicKey({
        kty: 'OKP',
        crv: 'X25519',
        publicKey: new Uint8Array(32).fill(7),
      })
      const mediatorDid = didDocumentToNumAlgo2Did(
        new DidDocumentBuilder('')
          .addAuthentication(
            getEd25519VerificationKey2018({
              id: '#key-1',
              publicJwk: Kms.PublicJwk.fromPublicKey({
                kty: 'OKP',
                crv: 'Ed25519',
                publicKey: TypedArrayEncoder.fromBase58('GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8'),
              }),
              controller: '#id',
            })
          )
          .addKeyAgreement(
            getX25519KeyAgreementKey2019({ id: '#key-2', publicJwk: mediatorKeyAgreementKey, controller: '#id' })
          )
          .addKeyAgreement(
            getX25519KeyAgreementKey2019({
              id: '#key-3',
              publicJwk: Kms.PublicJwk.fromPublicKey({
                kty: 'OKP',
                crv: 'X25519',
                publicKey: new Uint8Array(32).fill(9),
              }),
              controller: '#id',
            })
          )
          .addService(
            new NewDidCommV2Service({
              id: '#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: 'https://mediator.example/didcomm' }),
            })
          )
          .build()
      )
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          id: 'did:example:bob',
          service: [
            new NewDidCommV2Service({
              id: 'did:example:bob#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: mediatorDid }),
            }),
          ],
        })
      )

      const [resolved] = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:bob')

      expect(resolved.serviceEndpoint).toBe('https://mediator.example/didcomm')
      expect(resolved.routingKeys).toHaveLength(1)
      expect(resolved.routingKeys[0].equals(mediatorKeyAgreementKey)).toBe(true)
    })

    test('keeps a forward hop for a DIDComm v2 mediator DID endpoint without keyAgreement', async () => {
      const mediatorRoutingKey = Kms.PublicJwk.fromFingerprint('z6MkiP5ghmdLFh1GyGRQQQLVJhJtjQjTpxUY3AnY3h5gu3BE')
      const mediatorDid = didDocumentToNumAlgo2Did(
        new DidDocumentBuilder('')
          .addAuthentication(
            getEd25519VerificationKey2018({
              id: '#key-1',
              publicJwk: mediatorRoutingKey as Kms.PublicJwk<Kms.Ed25519PublicJwk>,
              controller: '#id',
            })
          )
          .addService(
            new NewDidCommV2Service({
              id: '#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: 'https://mediator.example/didcomm' }),
            })
          )
          .build()
      )
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          id: 'did:example:bob',
          service: [
            new NewDidCommV2Service({
              id: 'did:example:bob#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: mediatorDid }),
            }),
          ],
        })
      )

      const [resolved] = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:example:bob')

      expect(resolved.serviceEndpoint).toBe('https://mediator.example/didcomm')
      expect(resolved.routingKeys).toHaveLength(1)
      expect(resolved.routingKeys[0].equals(mediatorRoutingKey)).toBe(true)
    })

    test('uses the keyAgreement verification method id as DIDComm v2 recipient key id', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1', 'https://w3id.org/security/suites/jws-2020/v1'],
          id: 'did:web:bob.example',
          verificationMethod: [
            {
              id: '#key-1',
              type: 'JsonWebKey2020',
              controller: 'did:web:bob.example',
              publicKeyJwk: {
                kty: 'EC',
                crv: 'P-256',
                x: 'acbIQiuMs3i8_uszEjJ2tpTtRM4EU3yz91PH6CdH2V0',
                y: '_KcyLj9vWMptnmKtm46GqDz8wf74I5LKgrl2GzH3nSE',
                kid: 'key-1',
              },
            },
          ],
          keyAgreement: ['#key-1'],
          service: [
            new NewDidCommV2Service({
              id: 'did:web:bob.example#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: 'https://bob.example/didcomm' }),
            }),
          ],
        })
      )

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:web:bob.example')

      expect(resolved[0].recipientKeys[0].keyId).toBe('did:web:bob.example#key-1')
    })

    test('skips an Ed25519 keyAgreement verification method for a DIDComm v2 service', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: [
            'https://w3id.org/did/v1',
            'https://w3id.org/security/suites/ed25519-2018/v1',
            'https://w3id.org/security/suites/x25519-2019/v1',
          ],
          id: 'did:web:bob.example',
          verificationMethod: [
            {
              id: '#key-1',
              type: 'Ed25519VerificationKey2018',
              controller: 'did:web:bob.example',
              publicKeyBase58: 'GyYtYWU1vjwd5PFJM4VSX5aUiSV3TyZMuLBJBTQvfdF8',
            },
            {
              id: '#key-2',
              type: 'X25519KeyAgreementKey2019',
              controller: 'did:web:bob.example',
              publicKeyBase58: 'S3AQEEKkGYrrszT9D55ozVVX2XixYp8uynqVm4okbud',
            },
          ],
          keyAgreement: ['#key-1', '#key-2'],
          service: [
            new NewDidCommV2Service({
              id: 'did:web:bob.example#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: 'https://bob.example/didcomm' }),
            }),
          ],
        })
      )

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, 'did:web:bob.example')

      expect(resolved[0].recipientKeys.map((key) => key.keyId)).toEqual(['did:web:bob.example#key-2'])
    })
  })

  describe('getSupportedDidCommVersionsFromDidDoc', () => {
    test('v1 when only IndyAgent is present', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:sov:Q4zqM7aXqm7gDQkUVLng9h',
          service: [
            new IndyAgentService({
              id: 'test-id',
              serviceEndpoint: 'https://test.com',
              recipientKeys: ['Q4zqM7aXqm7gDQkUVLng9h'],
              routingKeys: [],
              priority: 5,
            }),
          ],
        })
      )
      const result = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(
        agentContext,
        'did:sov:Q4zqM7aXqm7gDQkUVLng9h'
      )
      expect(result.versions).toEqual(['v1'])
    })

    test('v2 when only DIDCommMessaging is present', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:example:holder',
          service: [
            new NewDidCommV2Service({
              id: 'did:example:holder#dm',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({
                uri: 'https://example.com',
                accept: ['didcomm/v2'],
              }),
            }),
          ],
        })
      )
      const result = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(
        agentContext,
        'did:example:holder'
      )
      expect(result.versions).toEqual(['v2'])
    })

    test('both v1 and v2 when dual-stack DID', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:example:both',
          service: [
            new DidCommV1Service({
              id: 'did:example:both#v1',
              serviceEndpoint: 'https://v1.example',
              recipientKeys: ['did:example:both#key-1'],
            }),
            new NewDidCommV2Service({
              id: 'did:example:both#v2',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({
                uri: 'https://v2.example',
                accept: ['didcomm/v2'],
              }),
            }),
          ],
        })
      )
      const result = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(
        agentContext,
        'did:example:both'
      )
      expect(result.versions).toContain('v1')
      expect(result.versions).toContain('v2')
      expect(result.versions).toHaveLength(2)
    })

    test('throws when no DIDComm services are present', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:example:none',
          service: [],
        })
      )
      await expect(
        didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(agentContext, 'did:example:none')
      ).rejects.toThrow(/No DIDComm-compatible services found/)
    })

    test('throws when fragment references non-existent service', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:example:frag',
          service: [
            new DidCommV1Service({
              id: 'did:example:frag#v1',
              serviceEndpoint: 'https://v1.example',
              recipientKeys: ['did:example:frag#key-1'],
            }),
          ],
        })
      )
      await expect(
        didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(agentContext, 'did:example:frag#v2')
      ).rejects.toThrow(/No DIDComm service found for DID URL/)
    })

    test('v2 only when fragment selects v2 service', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:example:frag',
          service: [
            new DidCommV1Service({
              id: 'did:example:frag#v1',
              serviceEndpoint: 'https://v1.example',
              recipientKeys: ['did:example:frag#key-1'],
            }),
            new NewDidCommV2Service({
              id: 'did:example:frag#v2',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({
                uri: 'https://v2.example',
                accept: ['didcomm/v2'],
              }),
            }),
          ],
        })
      )
      const result = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(
        agentContext,
        'did:example:frag#v2'
      )
      expect(result.versions).toEqual(['v2'])
    })

    test('v1 only when fragment selects a v1 service with a relative id', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        new DidDocument({
          context: ['https://w3id.org/did/v1'],
          id: 'did:example:frag',
          service: [
            new DidCommV1Service({
              id: '#v1',
              serviceEndpoint: 'https://v1.example',
              recipientKeys: ['did:example:frag#key-1'],
            }),
            new NewDidCommV2Service({
              id: '#v2',
              serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri: 'https://v2.example', accept: ['didcomm/v2'] }),
            }),
          ],
        })
      )
      const result = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(
        agentContext,
        'did:example:frag#v1'
      )
      expect(result.versions).toEqual(['v1'])
    })
  })

  describe('short-form did:peer:4 DID URL', () => {
    const placeholderDid = 'did:example:placeholder'
    const keyAgreementKey: VerificationMethod = {
      type: 'X25519KeyAgreementKey2019',
      controller: placeholderDid,
      id: '#key-1',
      publicKeyBase58: 'S3AQEEKkGYrrszT9D55ozVVX2XixYp8uynqVm4okbud',
    }
    const createService = (id: string, uri: string) =>
      new NewDidCommV2Service({ id, serviceEndpoint: new NewDidCommV2ServiceEndpoint({ uri }) })
    // PeerDidResolver contextualizes the stored long form for the short form, with the short form as id
    const { shortFormDid, longFormDid } = didDocumentToNumAlgo4Did(
      new DidDocument({
        id: placeholderDid,
        verificationMethod: [keyAgreementKey],
        keyAgreement: [keyAgreementKey.id],
        service: [
          createService('#service-0', 'https://first.example'),
          createService('#service-1', 'https://second.example'),
        ],
      })
    )

    test('resolveServicesFromDid resolves the service the DID URL identifies', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        didToNumAlgo4DidDocument(longFormDid, shortFormDid)
      )

      const resolved = await didCommDocumentService.resolveServicesFromDid(agentContext, `${shortFormDid}#service-1`)

      expect(resolved.map(({ serviceEndpoint }) => serviceEndpoint)).toEqual(['https://second.example'])
    })

    test('getSupportedDidCommVersionsFromDidDoc finds the service the DID URL identifies', async () => {
      mockFunction(didResolverService.resolveDidDocument).mockResolvedValue(
        didToNumAlgo4DidDocument(longFormDid, shortFormDid)
      )

      const result = await didCommDocumentService.getSupportedDidCommVersionsFromDidDoc(
        agentContext,
        `${shortFormDid}#service-1`
      )

      expect(result.versions).toEqual(['v2'])
    })
  })

  describe('resolveCreatedDidDocumentWithKeysByRecipientKey', () => {
    test('throws RecordNotFoundError when the Ed25519 key has no X25519 counterpart', async () => {
      vi.spyOn(didRepository, 'findCreatedDidByRecipientKey').mockResolvedValue(null)

      // Bytes that a legacy ~service presents as an Ed25519 verkey are not always a valid Ed25519 point
      const publicJwk = Kms.PublicJwk.fromFingerprint('z6MkqRYqQiSgvZQdnBytw86Qbs2ZWUkGv22od935YF4s8M7V')
      vi.spyOn(publicJwk, 'convertTo').mockImplementation(() => {
        throw new Error('Invalid Ed25519 point')
      })

      await expect(
        didCommDocumentService.resolveCreatedDidDocumentWithKeysByRecipientKey(agentContext, publicJwk)
      ).rejects.toThrow(RecordNotFoundError)

      // Only the Ed25519 lookup ran; the failed conversion did not stop the caller from trying other lookups
      expect(didRepository.findCreatedDidByRecipientKey).toHaveBeenCalledTimes(1)
    })
  })
})
