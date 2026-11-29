import { getAgentConfig, getAgentContext, mockFunction } from '../../../../../tests/helpers'
import { JsonTransformer } from '../../../../utils/JsonTransformer'
import { CacheModuleConfig, InMemoryLruCache } from '../../../cache'
import didKeyEd25519Fixture from '../../__tests__/__fixtures__/didKeyEd25519.json'
import { DidsModuleConfig, type DidsModuleConfigOptions } from '../../DidsModuleConfig'
import type { DidResolver } from '../../domain'
import { DidDocument, DidDocumentRole } from '../../domain'
import { parseDid } from '../../domain/parse'
import type { DidRepository } from '../../repository'
import { DidRecord } from '../../repository'
import { DidResolverService } from '../DidResolverService'

const didResolverMock = {
  allowsCaching: true,
  allowsLocalDidRecord: false,
  supportedMethods: ['key'],
  resolve: vi.fn(),
} as DidResolver

const recordResolverMock = {
  allowsCaching: false,
  allowsLocalDidRecord: true,
  supportedMethods: ['record'],
  resolve: vi.fn(),
} as DidResolver

const webResolverMock = {
  allowsCaching: true,
  allowsLocalDidRecord: false,
  supportedMethods: ['web'],
  resolve: vi.fn(),
} as DidResolver

const peerResolverMock = {
  allowsCaching: false,
  allowsLocalDidRecord: false,
  supportedMethods: ['peer'],
  resolve: vi.fn(),
} as DidResolver

const didRepositoryMock = {
  getCreatedDids: vi.fn(),
} as unknown as DidRepository

const cache = new InMemoryLruCache({ limit: 10 })
const agentConfig = getAgentConfig('DidResolverService')
const agentContext = getAgentContext({
  registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache })]],
})

function createDidDocument(did: string) {
  return JsonTransformer.fromJSON({ ...didKeyEd25519Fixture, id: did }, DidDocument)
}

describe('DidResolverService', () => {
  const didResolverService = new DidResolverService(
    agentConfig.logger,
    new DidsModuleConfig({
      resolvers: [didResolverMock, recordResolverMock, webResolverMock, peerResolverMock],
      cacheScope: { key: 'context' },
    }),
    didRepositoryMock
  )

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('should correctly find and call the correct resolver for a specified did', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:key:xxxx'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(didResolverMock.resolve).mockResolvedValue(returnValue)

    const result = await didResolverService.resolve(agentContext, 'did:key:xxxx', { someKey: 'string' })
    expect(result).toEqual({
      ...returnValue,
      didResolutionMetadata: {
        ...returnValue.didResolutionMetadata,
        resolutionTime: expect.any(Number),
        servedFromCache: false,
      },
    })

    expect(didResolverMock.resolve).toHaveBeenCalledTimes(1)
    expect(didResolverMock.resolve).toHaveBeenCalledWith(agentContext, 'did:key:xxxx', parseDid('did:key:xxxx'), {
      someKey: 'string',
    })
  })

  it('should return cached did document when resolved multiple times within caching duration', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:key:cached'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(didResolverMock.resolve).mockResolvedValue(returnValue)

    const result = await didResolverService.resolve(agentContext, 'did:key:cached', { someKey: 'string' })
    const cachedValue = await cache.get(agentContext, 'did:resolver:did:key:cached')

    expect(result).toEqual({
      ...returnValue,
      didResolutionMetadata: {
        ...returnValue.didResolutionMetadata,
        resolutionTime: expect.any(Number),
        servedFromCache: false,
      },
    })

    expect(cachedValue).toEqual({
      ...returnValue,
      didDocument: returnValue.didDocument.toJSON(),
      didResolutionMetadata: {
        ...returnValue.didResolutionMetadata,
        resolutionTime: expect.any(Number),
        servedFromCache: false,
      },
    })

    expect(didResolverMock.resolve).toHaveBeenCalledTimes(1)
    expect(didResolverMock.resolve).toHaveBeenCalledWith(agentContext, 'did:key:cached', parseDid('did:key:cached'), {
      someKey: 'string',
    })

    const resultCached = await didResolverService.resolve(agentContext, 'did:key:cached', { someKey: 'string' })
    expect(resultCached).toEqual({
      ...returnValue,
      didResolutionMetadata: {
        ...returnValue.didResolutionMetadata,
        resolutionTime: expect.any(Number),
        servedFromCache: true,
      },
    })

    // Still called once because served from cache
    expect(didResolverMock.resolve).toHaveBeenCalledTimes(1)
  })

  it('should not return cached did document when resolved from a different agent context sharing the cache', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:key:cross-context'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(didResolverMock.resolve).mockResolvedValue(returnValue)

    const otherAgentContext = getAgentContext({
      contextCorrelationId: 'other-tenant',
      registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache })]],
    })

    await didResolverService.resolve(agentContext, 'did:key:cross-context')
    const result = await didResolverService.resolve(otherAgentContext, 'did:key:cross-context')

    expect(result.didResolutionMetadata.servedFromCache).toBe(false)
    expect(didResolverMock.resolve).toHaveBeenCalledTimes(2)
  })

  it('should return cached did document from a different agent context for a public did method', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:web:cross-context.example'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(webResolverMock.resolve).mockResolvedValue(returnValue)

    const otherAgentContext = getAgentContext({
      contextCorrelationId: 'other-tenant',
      registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache })]],
    })

    await didResolverService.resolve(agentContext, 'did:web:cross-context.example')
    const result = await didResolverService.resolve(otherAgentContext, 'did:web:cross-context.example')

    expect(result.didResolutionMetadata.servedFromCache).toBe(true)
    expect(webResolverMock.resolve).toHaveBeenCalledTimes(1)
  })

  it('should share cached did documents across agent contexts for explicitly global did methods', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:key:custom-public'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(didResolverMock.resolve).mockResolvedValue(returnValue)

    const customDidResolverService = new DidResolverService(
      agentConfig.logger,
      new DidsModuleConfig({ resolvers: [didResolverMock], cacheScope: { key: 'global' } }),
      didRepositoryMock
    )

    const otherAgentContext = getAgentContext({
      contextCorrelationId: 'other-tenant',
      registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache })]],
    })

    await customDidResolverService.resolve(agentContext, 'did:key:custom-public')
    const result = await customDidResolverService.resolve(otherAgentContext, 'did:key:custom-public')

    expect(result.didResolutionMetadata.servedFromCache).toBe(true)
    expect(didResolverMock.resolve).toHaveBeenCalledTimes(1)
  })

  it('should resolve again after cache invalidation for a public did method', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:web:invalidated.example'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(webResolverMock.resolve).mockResolvedValue(returnValue)

    await didResolverService.resolve(agentContext, 'did:web:invalidated.example')
    await didResolverService.invalidateCacheForDid(agentContext, 'did:web:invalidated.example')

    const result = await didResolverService.resolve(agentContext, 'did:web:invalidated.example')
    expect(result.didResolutionMetadata.servedFromCache).toBe(false)
    expect(webResolverMock.resolve).toHaveBeenCalledTimes(2)
  })

  it('should resolve again after the cache is invalidated for the did', async () => {
    const returnValue = {
      didDocument: createDidDocument('did:key:invalidated'),
      didDocumentMetadata: {},
      didResolutionMetadata: {
        contentType: 'application/did+ld+json',
      },
    }
    mockFunction(didResolverMock.resolve).mockResolvedValue(returnValue)

    await didResolverService.resolve(agentContext, 'did:key:invalidated')
    await didResolverService.invalidateCacheForDid(agentContext, 'did:key:invalidated')

    const result = await didResolverService.resolve(agentContext, 'did:key:invalidated')
    expect(result.didResolutionMetadata.servedFromCache).toBe(false)
    expect(didResolverMock.resolve).toHaveBeenCalledTimes(2)
  })

  describe('method cache scope overrides', () => {
    it.each(['global', 'context'] as const)(
      'does not enable caching for a non-cacheable resolver in %s scope',
      async (scope) => {
        const did = 'did:external:uncached'
        const scopedCache = new InMemoryLruCache({ limit: 10 })
        const context = getAgentContext({
          registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache: scopedCache })]],
        })
        const resolve = vi.fn().mockResolvedValue({
          didDocument: createDidDocument(did),
          didDocumentMetadata: {},
          didResolutionMetadata: {},
        })
        const resolver: DidResolver = {
          supportedMethods: ['external'],
          allowsCaching: false,
          resolve,
        }
        const service = new DidResolverService(
          agentConfig.logger,
          new DidsModuleConfig({ resolvers: [resolver], cacheScope: { external: scope } }),
          didRepositoryMock
        )
        const get = vi.spyOn(scopedCache, 'get')
        const set = vi.spyOn(scopedCache, 'set')

        await service.resolve(context, did)
        await service.resolve(context, did)

        expect(resolve).toHaveBeenCalledTimes(2)
        expect(get).not.toHaveBeenCalled()
        expect(set).not.toHaveBeenCalled()
      }
    )

    const cases: {
      name: string
      cacheScope?: DidsModuleConfigOptions['cacheScope']
      expectedScope: 'global' | 'context'
    }[] = [
      { name: 'global override', cacheScope: { external: 'global' }, expectedScope: 'global' },
      { name: 'context override', cacheScope: { external: 'context' }, expectedScope: 'context' },
      { name: 'default scope', expectedScope: 'global' },
      { name: 'empty overrides', cacheScope: {}, expectedScope: 'global' },
      {
        name: 'unlisted method with another override',
        cacheScope: { another: 'context' },
        expectedScope: 'global',
      },
    ]

    it.each(cases)(
      'uses $name for reads, writes, and cross-context invalidation',
      async ({ cacheScope, expectedScope }) => {
        const scopedCache = new InMemoryLruCache({ limit: 10 })
        const contexts = ['tenant-a', 'tenant-b'].map((contextCorrelationId) =>
          getAgentContext({
            contextCorrelationId,
            registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache: scopedCache })]],
          })
        )
        const did = 'did:external:cache-scope'
        const resolve = vi.fn().mockResolvedValue({
          didDocument: createDidDocument(did),
          didDocumentMetadata: { versionId: '1' },
          didResolutionMetadata: {},
        })
        const resolver: DidResolver = {
          supportedMethods: ['external'],
          allowsCaching: true,
          resolve,
        }
        const service = new DidResolverService(
          agentConfig.logger,
          new DidsModuleConfig({ resolvers: [resolver], cacheScope }),
          didRepositoryMock
        )

        await service.resolve(contexts[0], did)
        expect(await scopedCache.get(contexts[0], `did:resolver:${did}`, { scope: expectedScope })).not.toBeNull()
        expect(
          await scopedCache.get(contexts[0], `did:resolver:${did}`, {
            scope: expectedScope === 'global' ? 'context' : 'global',
          })
        ).toBeNull()

        const otherResult = await service.resolve(contexts[1], did)
        expect(otherResult.didResolutionMetadata.servedFromCache).toBe(expectedScope === 'global')
        expect(resolve).toHaveBeenCalledTimes(expectedScope === 'global' ? 1 : 2)

        await service.invalidateCacheForDid(contexts[1], did)
        expect(await scopedCache.get(contexts[1], `did:resolver:${did}`, { scope: expectedScope })).toBeNull()

        const originalResult = await service.resolve(contexts[0], did)
        expect(originalResult.didResolutionMetadata.servedFromCache).toBe(expectedScope === 'context')
        await service.resolve(contexts[1], did)
        expect(resolve).toHaveBeenCalledTimes(expectedScope === 'global' ? 2 : 3)
      }
    )

    it('preserves TTL and cache controls for an external global resolver', async () => {
      vi.useFakeTimers()
      try {
        const did = 'did:external:expiry'
        const scopedCache = new InMemoryLruCache({ limit: 10 })
        const context = getAgentContext({
          registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache: scopedCache })]],
        })
        const resolve = vi.fn().mockResolvedValue({
          didDocument: createDidDocument(did),
          didDocumentMetadata: {},
          didResolutionMetadata: {},
        })
        const resolver: DidResolver = {
          supportedMethods: ['external'],
          allowsCaching: true,
          resolve,
        }
        const service = new DidResolverService(
          agentConfig.logger,
          new DidsModuleConfig({ resolvers: [resolver] }),
          didRepositoryMock
        )

        await service.resolve(context, did, { cacheDurationInSeconds: 2 })
        vi.advanceTimersByTime(2000)
        expect((await service.resolve(context, did)).didResolutionMetadata.servedFromCache).toBe(true)
        vi.advanceTimersByTime(1)
        expect(
          (await service.resolve(context, did, { persistInCache: false })).didResolutionMetadata.servedFromCache
        ).toBe(false)
        expect(await scopedCache.get(context, `did:resolver:${did}`, { scope: 'global' })).toBeNull()

        await service.resolve(context, did)
        expect(
          (await service.resolve(context, did, { useCache: false, persistInCache: false })).didResolutionMetadata
            .servedFromCache
        ).toBe(false)
        expect((await service.resolve(context, did)).didResolutionMetadata.servedFromCache).toBe(true)
        expect(resolve).toHaveBeenCalledTimes(4)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('should return local did document from did record when enabled on resolver and present in storage', async () => {
    const didDocument = new DidDocument({
      id: 'did:record:stored',
    })

    mockFunction(didRepositoryMock.getCreatedDids).mockResolvedValue([
      new DidRecord({
        did: 'did:record:stored',
        didDocument,
        role: DidDocumentRole.Created,
      }),
    ])

    const result = await didResolverService.resolve(agentContext, 'did:record:stored', { someKey: 'string' })

    expect(result).toEqual({
      didDocument,
      didDocumentMetadata: {},
      didResolutionMetadata: {
        servedFromCache: false,
        servedFromDidRecord: true,
      },
    })

    expect(didRepositoryMock.getCreatedDids).toHaveBeenCalledTimes(1)
    expect(didRepositoryMock.getCreatedDids).toHaveBeenCalledWith(agentContext, {
      did: 'did:record:stored',
    })
  })

  it("should return an error with 'invalidDid' if the did string couldn't be parsed", async () => {
    const did = 'did:__Asd:asdfa'

    const result = await didResolverService.resolve(agentContext, did)

    expect(result).toEqual({
      didDocument: null,
      didDocumentMetadata: {},
      didResolutionMetadata: {
        error: 'invalidDid',
      },
    })
  })

  it("should return an error with 'unsupportedDidMethod' if the did has no resolver", async () => {
    const did = 'did:example:asdfa'

    const result = await didResolverService.resolve(agentContext, did)

    expect(result).toEqual({
      didDocument: null,
      didDocumentMetadata: {},
      didResolutionMetadata: {
        error: 'unsupportedDidMethod',
        message: 'No did resolver registered for did method example',
      },
    })
  })

  it("should return an error with 'invalidDidDocument' if the did document id does not match the did", async () => {
    mockFunction(didResolverMock.resolve).mockResolvedValue({
      didDocument: createDidDocument('did:key:other'),
      didDocumentMetadata: {},
      didResolutionMetadata: {},
    })

    const result = await didResolverService.resolve(agentContext, 'did:key:mismatch')

    expect(result).toEqual({
      didDocument: null,
      didDocumentMetadata: {},
      didResolutionMetadata: {
        error: 'invalidDidDocument',
        message: "DID document id 'did:key:other' does not match the resolved did 'did:key:mismatch'",
        resolutionTime: expect.any(Number),
        servedFromCache: false,
      },
    })
    expect(await cache.get(agentContext, 'did:resolver:did:key:mismatch')).toBeNull()
  })

  it("should return an error with 'invalidDidDocument' for a long form document when resolving a short form did:peer:4", async () => {
    const shortFormDid = 'did:peer:4zQmUgFc9wpM9XnHRwUMoe7Q2JNR3ohxGi3X7kZSULHUoshW'
    const longFormDid = `${shortFormDid}:zqnSoyMuJhPmvnGSRJyrk4V9ENoEdPsCM5bEUsbjb4eT1GHC57x9bT3AqddWsU`
    mockFunction(peerResolverMock.resolve).mockResolvedValue({
      didDocument: createDidDocument(longFormDid),
      didDocumentMetadata: {},
      didResolutionMetadata: {},
    })

    const result = await didResolverService.resolve(agentContext, shortFormDid)

    expect(result.didDocument).toBeNull()
    expect(result.didResolutionMetadata.error).toBe('invalidDidDocument')
  })

  describe('dereferencing', () => {
    const did = 'did:deref:1'
    const didDocument = JsonTransformer.fromJSON(
      {
        id: did,
        verificationMethod: [
          { id: '#key', type: 'Multikey', controller: did, publicKeyMultibase: 'z6Mk-key' },
          { id: '#twice', type: 'Multikey', controller: did, publicKeyMultibase: 'z6Mk-first' },
          { id: 'keys/1', type: 'Multikey', controller: did, publicKeyMultibase: 'z6Mk-path' },
          { id: `${did}?key=2`, type: 'Multikey', controller: did, publicKeyMultibase: 'z6Mk-query' },
        ],
        authentication: [
          '#key',
          { id: '#twice', type: 'Multikey', controller: did, publicKeyMultibase: 'z6Mk-second' },
        ],
        service: [{ id: '#service', type: 'LinkedDomains', serviceEndpoint: 'https://example.com' }],
      },
      DidDocument
    )
    const resolve = vi.fn()
    const getCreatedDids = vi.fn()
    const resolver: DidResolver = {
      supportedMethods: ['deref'],
      allowsCaching: true,
      allowsLocalDidRecord: true,
      resolve,
    }
    const service = new DidResolverService(agentConfig.logger, new DidsModuleConfig({ resolvers: [resolver] }), {
      getCreatedDids,
    } as unknown as DidRepository)
    let context: ReturnType<typeof getAgentContext>

    beforeEach(() => {
      context = getAgentContext({
        registerInstances: [[CacheModuleConfig, new CacheModuleConfig({ cache: new InMemoryLruCache({ limit: 10 }) })]],
      })
      getCreatedDids.mockResolvedValue([])
      resolve.mockResolvedValue({
        didDocument,
        didDocumentMetadata: { versionId: '2' },
        didResolutionMetadata: {},
      })
    })

    const error = (error: string, message: unknown = expect.any(String)) => ({
      dereferencingMetadata: { error, message },
      contentStream: null,
      contentMetadata: {},
    })

    it.each(['did:__Asd:asdfa', '#key', `${did}#a#b`])('returns invalidDidUrl for %s', async (didUrl) => {
      expect(await service.dereference(context, didUrl)).toEqual(error('invalidDidUrl'))
      expect(resolve).not.toHaveBeenCalled()
    })

    it.each([
      `${did}?versionId=2#key`,
      `${did}?version%49d=2#key`,
      `${did}?key=2&versionTime=2021-02-01T00:00:00Z`,
      `${did}?service=agent`,
      `${did}?relativeRef=%2Fpath`,
      `${did}?service=agent&relativeRef=%2Fpath`,
      `${did}?hl=zQm#key`,
    ])('returns featureNotSupported for the did core parameter in %s, without resolving', async (didUrl) => {
      expect(await service.dereference(context, didUrl)).toEqual(error('featureNotSupported'))
      await expect(service.dereferenceVerificationMethod(context, didUrl)).rejects.toThrow('featureNotSupported')
      expect(resolve).not.toHaveBeenCalled()
    })

    it.each([`${did}?versionNumber=2`, `${did}?versionNumber=2#key`])(
      'passes %s to the resolver, and returns notFound as no method can dereference its own parameter yet',
      async (didUrl) => {
        expect(await service.dereference(context, didUrl)).toEqual(error('notFound'))
        await expect(service.dereferenceVerificationMethod(context, didUrl)).rejects.toThrow(
          'Unable to locate verification method'
        )
        expect(resolve).toHaveBeenLastCalledWith(context, did, parseDid(didUrl), {})
      }
    )

    it.each([
      ['path', `${did}/keys/1`, 2],
      ['query', `${did}?key=2`, 3],
    ])('returns the verification method whose id has the %s of the did url', async (_, didUrl, index) => {
      const verificationMethod = didDocument.verificationMethod?.[index]

      expect(await service.dereference(context, didUrl)).toEqual({
        dereferencingMetadata: {},
        contentStream: verificationMethod,
        contentMetadata: {},
      })
      expect((await service.dereferenceVerificationMethod(context, didUrl)).verificationMethod).toEqual(
        verificationMethod
      )
      expect(resolve).toHaveBeenCalledWith(context, did, parseDid(didUrl), {})
    })

    it('passes on the error and message of a failed resolution', async () => {
      resolve.mockResolvedValue({
        didDocument: null,
        didDocumentMetadata: {},
        didResolutionMetadata: { error: 'deactivatedByMethod', message: 'gone' },
      })

      expect(await service.dereference(context, `${did}#key`)).toEqual(error('deactivatedByMethod', 'gone'))
      await expect(service.dereferenceVerificationMethod(context, `${did}#key`)).rejects.toThrow(
        `Unable to resolve did document for did '${did}#key': deactivatedByMethod gone`
      )
    })

    it('returns notFound when a failed resolution names no error', async () => {
      resolve.mockResolvedValue({ didDocument: null, didDocumentMetadata: {}, didResolutionMetadata: {} })

      expect(await service.dereference(context, did)).toEqual({
        dereferencingMetadata: { error: 'notFound' },
        contentStream: null,
        contentMetadata: {},
      })
    })

    it('lets an error thrown by the resolver propagate', async () => {
      resolve.mockRejectedValue(new Error('network down'))

      await expect(service.dereference(context, did)).rejects.toThrow('network down')
      await expect(service.dereferenceVerificationMethod(context, `${did}#key`)).rejects.toThrow('network down')
    })

    it('returns the did document and its metadata for a bare did', async () => {
      expect(await service.dereference(context, did)).toEqual({
        dereferencingMetadata: { contentType: 'application/did+ld+json' },
        contentStream: didDocument,
        contentMetadata: { versionId: '2' },
      })
    })

    it.each([
      ['verification method', `${did}#key`, didDocument.verificationMethod?.[0]],
      ['service', `${did}#service`, didDocument.service?.[0]],
    ])('returns the %s identified by a fragment', async (_, didUrl, resource) => {
      const result = await service.dereference(context, didUrl)

      expect(result).toEqual({ dereferencingMetadata: {}, contentStream: resource, contentMetadata: {} })
    })

    it.each([
      `${did}#missing`,
      `${did}#`,
      `${did}/`,
      `${did}?`,
      `${did}/missing`,
      `${did}?key=3`,
      `${did}?#key`,
      `${did}/keys/1#part`,
    ])('returns notFound for %s', async (didUrl) => {
      expect(await service.dereference(context, didUrl)).toEqual(error('notFound'))
    })

    it('returns invalidDidDocument for conflicting definitions', async () => {
      expect(await service.dereference(context, `${did}#twice`)).toEqual(
        error('invalidDidDocument', `Conflicting definitions of '${did}#twice' in did document '${did}'`)
      )
    })

    it('uses the resolver, then the cache unless disabled', async () => {
      await service.dereference(context, `${did}#key`)
      await service.dereference(context, `${did}#key`)
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(resolve).toHaveBeenCalledWith(context, did, parseDid(`${did}#key`), {})

      await service.dereference(context, `${did}#key`, { resolutionOptions: { useCache: false } })
      await service.dereferenceVerificationMethod(context, `${did}#key`, { resolutionOptions: { useCache: false } })
      expect(resolve).toHaveBeenCalledTimes(3)
    })

    it('uses a local did record unless disabled', async () => {
      getCreatedDids.mockResolvedValue([new DidRecord({ did, didDocument, role: DidDocumentRole.Created })])

      expect((await service.dereference(context, `${did}#key`)).contentStream).toBe(didDocument.verificationMethod?.[0])
      expect(resolve).not.toHaveBeenCalled()

      await service.dereference(context, `${did}#key`, { resolutionOptions: { useLocalCreatedDidRecord: false } })
      expect(resolve).toHaveBeenCalledTimes(1)
    })

    it('returns invalidDidUrl for a parameter name whose percent-encoding is not utf-8, without resolving', async () => {
      expect(await service.dereference(context, `${did}?%FF=1`)).toEqual(error('invalidDidUrl'))
      await expect(service.dereferenceVerificationMethod(context, `${did}?%FF=1#key`)).rejects.toThrow(
        'Invalid percent-encoding'
      )
      expect(resolve).not.toHaveBeenCalled()
    })

    it.each([`${did}?versionId=1`, `${did}?anything`, `${did}?`])(
      'does not read or write the cache or local record for %s',
      async (didUrl) => {
        getCreatedDids.mockResolvedValue([new DidRecord({ did, didDocument, role: DidDocumentRole.Created })])

        await service.resolve(context, didUrl)
        await service.resolve(context, didUrl)
        expect(resolve).toHaveBeenCalledTimes(2)
        expect(getCreatedDids).not.toHaveBeenCalled()

        getCreatedDids.mockResolvedValue([])
        expect((await service.resolve(context, did)).didResolutionMetadata.servedFromCache).toBe(false)
        expect(resolve).toHaveBeenCalledTimes(3)
      }
    )

    it('does not serve a cached document for a did url with a query', async () => {
      await service.resolve(context, did)

      expect((await service.resolve(context, `${did}?versionId=1`)).didResolutionMetadata.servedFromCache).toBe(false)
      expect(resolve).toHaveBeenCalledTimes(2)
    })

    it('resolves once per call', async () => {
      const spy = vi.spyOn(service, 'resolve')

      await service.dereference(context, `${did}#key`)
      expect(spy).toHaveBeenCalledTimes(1)

      await service.dereferenceVerificationMethod(context, `${did}#key`)
      expect(spy).toHaveBeenCalledTimes(2)
      spy.mockRestore()
    })

    it('does not refresh a cached document for a missing fragment', async () => {
      await service.dereference(context, did)

      expect(await service.dereference(context, `${did}#missing`)).toEqual(error('notFound'))
      await expect(service.dereferenceVerificationMethod(context, `${did}#missing`)).rejects.toThrow(
        `Unable to locate verification method with id '${did}#missing'`
      )
      expect(resolve).toHaveBeenCalledTimes(1)
    })

    it('returns a verification method listed under an allowed purpose, with its did document', async () => {
      const result = await service.dereferenceVerificationMethod(context, `${did}#key`, {
        allowedPurposes: ['authentication'],
      })

      expect(result.verificationMethod.id).toBe('#key')
      expect(result.didDocument.id).toBe(did)
    })

    it.each([
      ['a purpose it is not listed under', `${did}#key`, ['keyAgreement' as const]],
      ['a service', `${did}#service`, undefined],
      ['a bare did', did, undefined],
    ])('does not return a verification method for %s', async (_, didUrl, allowedPurposes) => {
      await expect(service.dereferenceVerificationMethod(context, didUrl, { allowedPurposes })).rejects.toThrow(
        'Unable to locate verification method'
      )
    })
  })
})
