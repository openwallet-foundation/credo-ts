import type { AgentContext, Constructable, SdJwtVc, X509CertificateExtensionsOptions } from '@credo-ts/core'
import {
  Agent,
  CacheModuleConfig,
  CredoError,
  DidKey,
  DidsModule,
  getDomainFromUrl,
  Hasher,
  JsonEncoder,
  JwsService,
  JwtPayload,
  KeyDidRegistrar,
  KeyDidResolver,
  parseDid,
  TokenStatusListApi,
  TokenStatusListModuleConfig,
  TypedArrayEncoder,
  X509Certificate,
  X509ExtendedKeyUsage,
  X509KeyUsage,
  X509ModuleConfig,
  X509Service,
  X509ValidationError,
} from '@credo-ts/core'
import { createHeaderAndPayload, SLException, StatusList } from '@owf/token-status-list'
import { decodeSdJwtSync, getClaimsSync, Jwt, SDJwt } from '@sd-jwt/core'
import { SDJwtVcInstance } from '@sd-jwt/sd-jwt-vc'
import { randomUUID } from 'crypto'
import nock from 'nock'
import { type Mock, onTestFinished, vi } from 'vitest'
import { transformSeedToPrivateJwk } from '../../../../../askar/src'
import { getAgentOptions, mockProperty } from '../../../../tests'
import { PublicJwk } from '../../kms'
import { decodeSdJwtVc } from '../decodeSdJwtVc'
import {
  applyDisclosuresForPaths,
  applyDisclosuresForPayload,
  buildPresentationFrameForPaths,
} from '../disclosureFrame'
import { SdJwtVcRecord, SdJwtVcRepository } from '../repository'
import {
  type CustomStatusListFetcher,
  type CustomTypeMetadataResolver,
  SdJwtVcModuleConfig,
} from '../SdJwtVcModuleConfig'
import type { IDisclosureFrame, SdJwtVcHeader, SdJwtVcPayload } from '../SdJwtVcOptions'
import { SdJwtVcService } from '../SdJwtVcService'
import {
  complexSdJwtVc,
  complexSdJwtVcPresentation,
  contentChangedSdJwtVc,
  expiredSdJwtVc,
  funkeX509,
  notBeforeInFutureSdJwtVc,
  sdJwtVcPid,
  sdJwtVcWithSingleDisclosure,
  sdJwtVcWithSingleDisclosurePresentation,
  signatureInvalidSdJwtVc,
  simpleJwtVc,
  simpleJwtVcPresentation,
  simpleJwtVcWithoutHolderBinding,
  simpleSdJwtVcWithStatus,
  simpleX509,
  simpleX509WithoutIss,
} from './sdjwtvc.fixtures'

const extractJwt = SDJwt.extractJwt
const mockJwtDecode = (mockedPayload: Partial<Jwt>) =>
  mockProperty(
    SDJwt,
    'extractJwt',
    async <Header extends Record<string, unknown>, Payload extends Record<string, unknown>>() =>
      mockedPayload as Jwt<Header, Payload>
  )

vi.mock('../repository/SdJwtVcRepository', () => ({
  SdJwtVcRepository: vi.fn(
    class SdJwtVcRepository {
      save = vi.fn()
    }
  ),
}))
const SdJwtVcRepositoryMock = SdJwtVcRepository as unknown as Constructable<SdJwtVcRepository>

const agent = new Agent(
  getAgentOptions(
    'sdjwtvcserviceagent',
    {},
    {},
    {
      dids: new DidsModule({
        resolvers: [new KeyDidResolver()],
        registrars: [new KeyDidRegistrar()],
      }),
    }
  )
)

const staticSalt = () => TypedArrayEncoder.fromUtf8String('salt')
agent.kms.randomBytes = vi.fn(staticSalt)

// Disclosure salts must be unique within a single sd-jwt, so tests issuing multiple disclosures need unique salts
const mockUniqueSalts = () => {
  let counter = 0
  vi.mocked(agent.kms.randomBytes).mockImplementation(() => TypedArrayEncoder.fromUtf8String(`salt${counter++}`))
}
Date.prototype.getTime = vi.fn(function () {
  return 1698151532000
})
Date.now = vi.fn(function () {
  return 1698151532000
})

const simpleX509Certificate = X509Certificate.fromEncodedCertificate(simpleX509.trustedCertificate)

const generateStatusList = async (
  agentContext: AgentContext,
  key: PublicJwk,
  issuerDidUrl: string,
  length: number,
  revokedIndexes: number[],
  // `createHeaderAndPayload` always sets the `typ`, so a wrong `typ` is set on the JWS header instead
  overrides: { typ?: string; sub?: string; kid?: string; ttl?: number } = {}
): Promise<string> => {
  const statusList = new StatusList(
    Array.from({ length }, (_, i) => (revokedIndexes.includes(i) ? 1 : 0)),
    1
  )

  const [did, keyId] = issuerDidUrl.split('#')
  const { header, payload } = createHeaderAndPayload(
    statusList,
    {
      iss: did,
      sub: overrides.sub ?? 'https://example.com/status-list',
      iat: Date.now() / 1000,
      ...(overrides.ttl ? { ttl: overrides.ttl } : {}),
    },
    {
      alg: 'EdDSA',
      typ: 'statuslist+jwt',
      kid: overrides.kid ?? `#${keyId}`,
    }
  )

  const jwsService = agentContext.dependencyManager.resolve(JwsService)
  return jwsService.createJwsCompact(agentContext, {
    key: { keyId: key.keyId },
    payload: JwtPayload.fromJson(payload),
    protectedHeaderOptions: {
      ...header,
      alg: 'EdDSA',
      ...(overrides.typ ? { typ: overrides.typ } : {}),
    },
  })
}

// Generates a status list JWT signed with an `x5c` header (x509), instead of a `kid` (did).
const generateX509StatusList = async (
  agentContext: AgentContext,
  key: PublicJwk,
  certificate: X509Certificate,
  length: number,
  revokedIndexes: number[]
): Promise<string> => {
  const statusList = new StatusList(
    Array.from({ length }, (_, i) => (revokedIndexes.includes(i) ? 1 : 0)),
    1
  )

  const { payload } = createHeaderAndPayload(
    statusList,
    {
      iss: 'https://example.com',
      sub: 'https://example.com/status-list',
      iat: Date.now() / 1000,
    },
    {
      alg: 'ES256',
      typ: 'statuslist+jwt',
    }
  )

  const jwsService = agentContext.dependencyManager.resolve(JwsService)
  return jwsService.createJwsCompact(agentContext, {
    key: { keyId: key.keyId },
    payload: JwtPayload.fromJson(payload),
    protectedHeaderOptions: {
      alg: 'ES256',
      typ: 'statuslist+jwt',
      x5c: [certificate.toString('base64')],
    },
  })
}

describe('SdJwtVcService', () => {
  const verifierDid = 'did:key:zUC74VEqqhEHQcgv4zagSPkqFJxuNWuoBPKjJuHETEUeHLoSqWt92viSsmaWjy82y'
  let issuerDidUrl: string
  let issuerKey: PublicJwk
  let holderKey: PublicJwk
  let sdJwtVcService: SdJwtVcService

  // As a holder that stored the fixtures passes them, with the key id of their holder key
  const withHolderKey = (compact: string): SdJwtVc => ({ ...decodeSdJwtVc(compact), kmsKeyId: holderKey.keyId })

  const mockStatusList = (statusList: string) =>
    nock('https://example.com')
      .get('/status-list')
      .matchHeader('accept', 'application/statuslist+jwt')
      .reply(200, statusList, { 'Content-Type': 'application/statuslist+jwt' })

  afterEach(async () => {
    nock.cleanAll()
    // The tests serve different status lists at the same uri
    await agent.context
      .resolve(CacheModuleConfig)
      .cache.remove(agent.context, 'token-status-list:v1:jwt:https://example.com/status-list', {
        scope: 'global',
      })
  })

  beforeAll(async () => {
    await agent.initialize()

    const issuerPrivateJwk = transformSeedToPrivateJwk({
      seed: TypedArrayEncoder.fromUtf8String('00000000000000000000000000000000'),
      type: {
        crv: 'Ed25519',
        kty: 'OKP',
      },
    }).privateJwk
    issuerKey = PublicJwk.fromPublicJwk(
      (
        await agent.kms.importKey({
          privateJwk: issuerPrivateJwk,
        })
      ).publicJwk
    )

    const issuerDidKey = new DidKey(issuerKey)
    const issuerDidDocument = issuerDidKey.didDocument
    issuerDidUrl = (issuerDidDocument.verificationMethod ?? [])[0].id
    await agent.dids.import({
      didDocument: issuerDidDocument,
      did: issuerDidDocument.id,
      keys: [
        {
          didDocumentRelativeKeyId: `#${issuerDidUrl.split('#')[1]}`,
          kmsKeyId: issuerKey.keyId,
        },
      ],
    })

    simpleX509Certificate.keyId = issuerKey.keyId

    const holderPrivateJwk = transformSeedToPrivateJwk({
      seed: TypedArrayEncoder.fromUtf8String('00000000000000000000000000000001'),
      type: {
        crv: 'Ed25519',
        kty: 'OKP',
      },
    }).privateJwk

    // We use hardcoded SD-JWT VCs which don't have a `kid` in the credential JWK
    // So we set the kid to the legacy key id
    holderPrivateJwk.kid = TypedArrayEncoder.toBase58(PublicJwk.fromPublicJwk(holderPrivateJwk).publicKey.publicKey)

    holderKey = PublicJwk.fromPublicJwk(
      (
        await agent.kms.importKey({
          privateJwk: holderPrivateJwk,
        })
      ).publicJwk
    )
    const holderDidKey = new DidKey(holderKey)
    const holderDidDocument = holderDidKey.didDocument
    const holderDidUrl = (holderDidDocument.verificationMethod ?? [])[0].id
    await agent.dids.import({
      didDocument: holderDidDocument,
      did: holderDidDocument.id,
      keys: [
        {
          kmsKeyId: holderKey.keyId,
          didDocumentRelativeKeyId: `#${holderDidUrl.split('#')[1]}`,
        },
      ],
    })

    const sdJwtVcRepositoryMock = new SdJwtVcRepositoryMock()
    sdJwtVcService = new SdJwtVcService(sdJwtVcRepositoryMock)
  })

  describe('SdJwtVcService.sign', () => {
    afterEach(() => {
      vi.mocked(agent.kms.randomBytes).mockImplementation(staticSalt)
    })

    test('Sign (x509) sd-jwt-vc with an issuer claim that does not match the certificate', async () => {
      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'x5c',
          x5c: [simpleX509Certificate],
          issuer: 'some-issuer',
        },
      })

      expect(sdJwtVcService.fromCompact(compact).payload.iss).toEqual('some-issuer')
    })

    test('Sign (x509) sd-jwt-vc from a basic payload without disclosures', async () => {
      const { compact, issuer } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          iat: Math.floor(Date.now() / 1000),
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'x5c',
          x5c: [simpleX509Certificate],
          issuer: simpleX509.certificateIssuer,
        },
        headerType: 'vc+sd-jwt',
      })

      expect(compact).toStrictEqual(simpleX509.sdJwtVc)

      const sdJwtVc = sdJwtVcService.fromCompact(compact)
      expect(sdJwtVc.header).toEqual({
        typ: 'vc+sd-jwt',
        alg: 'EdDSA',
        x5c: [simpleX509.trustedCertificate],
      })

      // Decoding leaves the certificates encoded, the same as the signed credential
      expect(sdJwtVc.issuer).toEqual({
        method: 'x5c',
        x5c: [simpleX509.trustedCertificate],
        issuer: simpleX509.certificateIssuer,
      })
      expect(issuer).toEqual(sdJwtVc.issuer)

      expect(sdJwtVc.prettyClaims).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: simpleX509.certificateIssuer,
        cnf: { jwk: holderKey.toJson() },
      })
    })

    test('Sign (x509) sd-jwt-vc without issuer claim', async () => {
      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          iat: Math.floor(Date.now() / 1000),
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'x5c',
          x5c: [simpleX509Certificate],
        },
      })

      expect(compact).toStrictEqual(simpleX509WithoutIss.sdJwtVc)

      const sdJwtVc = sdJwtVcService.fromCompact(compact)
      expect(sdJwtVc.header).toEqual({
        typ: 'dc+sd-jwt',
        alg: 'EdDSA',
        x5c: [simpleX509WithoutIss.trustedCertificate],
      })

      expect(sdJwtVc.prettyClaims).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: undefined,
        cnf: { jwk: holderKey.toJson() },
      })
    })

    test('Sign sd-jwt-vc with iat explicitly set to null should not include iat in the issued credential', async () => {
      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          iat: null,
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
      })

      const sdJwtVc = sdJwtVcService.fromCompact(compact)

      expect(sdJwtVc.payload).not.toHaveProperty('iat')
      expect(sdJwtVc.prettyClaims).not.toHaveProperty('iat')
      expect(sdJwtVc.prettyClaims).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iss: parseDid(issuerDidUrl).did,
        cnf: { jwk: holderKey.toJson() },
      })
    })

    test('Sign sd-jwt-vc with iat in payload should preserve the provided iat value', async () => {
      const customIat = 1700000000

      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          iat: customIat,
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
      })

      const sdJwtVc = sdJwtVcService.fromCompact(compact)
      expect(sdJwtVc.payload.iat).toEqual(customIat)
    })

    test('Sign sd-jwt-vc from a basic payload without disclosures', async () => {
      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          iat: Math.floor(Date.now() / 1000),
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
        headerType: 'vc+sd-jwt',
      })

      expect(compact).toStrictEqual(simpleJwtVc)

      const sdJwtVc = sdJwtVcService.fromCompact(compact)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.prettyClaims).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: parseDid(issuerDidUrl).did,
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })

    test('Sign sd-jwt-vc from a basic payload without holder binding', async () => {
      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          iat: Math.floor(Date.now() / 1000),
        },
        headerType: 'vc+sd-jwt',
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
      })

      expect(compact).toStrictEqual(simpleJwtVcWithoutHolderBinding)

      const sdJwtVc = sdJwtVcService.fromCompact(compact)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.prettyClaims).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: parseDid(issuerDidUrl).did,
      })
    })

    test('Sign sd-jwt-vc from a basic payload including false boolean values', async () => {
      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          claim: 'some-claim',
          vct: 'IdentityCredential',
          value: false,
          discloseableValue: false,
          iat: Math.floor(Date.now() / 1000),
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
      })

      const sdJwtVc = sdJwtVcService.fromCompact(compact)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'dc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.prettyClaims).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: parseDid(issuerDidUrl).did,
        value: false,
        discloseableValue: false,
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })

    test('Create sd-jwt-vc from a basic payload with a disclosure', async () => {
      const { compact, header, prettyClaims, payload } = await sdJwtVcService.sign(agent.context, {
        payload: { claim: 'some-claim', vct: 'IdentityCredential', iat: Math.floor(Date.now() / 1000) },
        disclosureFrame: { _sd: ['claim'] },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
        headerType: 'vc+sd-jwt',
      })

      expect(compact).toStrictEqual(sdJwtVcWithSingleDisclosure)

      expect(header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(payload).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: issuerDidUrl.split('#')[0],
        _sd: ['LHLZVlumA3_k-zntrSL6ocULVh_uz0PQoupZS4hu15M'],
        _sd_alg: 'sha-256',
        cnf: {
          jwk: holderKey.toJson(),
        },
      })

      expect(prettyClaims).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: issuerDidUrl.split('#')[0],
        claim: 'some-claim',
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })

    test('Create sd-jwt-vc with a hashing algorithm other than sha-256', async () => {
      const iat = 1698151532
      const { compact, payload, prettyClaims } = await sdJwtVcService.sign(agent.context, {
        payload: { claim: 'some-claim', vct: 'IdentityCredential', iat },
        disclosureFrame: { _sd: ['claim'] },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
        hashingAlgorithm: 'sha-512',
      })

      const [, encodedDisclosure] = compact.split('~')

      expect(payload).toEqual({
        vct: 'IdentityCredential',
        iat,
        iss: issuerDidUrl.split('#')[0],
        _sd: [TypedArrayEncoder.toBase64Url(Hasher.hash(encodedDisclosure, 'sha-512'))],
        _sd_alg: 'sha-512',
        cnf: {
          jwk: holderKey.toJson(),
        },
      })

      // The digests must be resolvable using the algorithm from `_sd_alg`
      expect(prettyClaims.claim).toStrictEqual('some-claim')
      expect(sdJwtVcService.fromCompact(compact).prettyClaims.claim).toStrictEqual('some-claim')
    })

    test('Create sd-jwt-vc with sha-1 as hashing algorithm and fails', async () => {
      await expect(
        sdJwtVcService.sign(agent.context, {
          payload: { claim: 'some-claim', vct: 'IdentityCredential' },
          disclosureFrame: { _sd: ['claim'] },
          issuer: {
            method: 'did',
            didUrl: issuerDidUrl,
          },
          // `sha-1` is excluded on a type level, but JavaScript callers can still provide it
          hashingAlgorithm: 'sha-1' as never,
        })
      ).rejects.toThrow(
        "Unsupported hashing algorithm 'sha-1' for the disclosure digests of an SD-JWT. Supported hashing algorithms are sha-256, sha-384, sha-512"
      )
    })

    test('Create sd-jwt-vc from a basic payload with multiple (nested) disclosure', async () => {
      mockUniqueSalts()
      const { header, payload, prettyClaims } = await sdJwtVcService.sign(agent.context, {
        disclosureFrame: {
          _sd: ['is_over_65', 'is_over_21', 'is_over_18', 'birthdate', 'email', 'given_name'],
          address: {
            _sd: ['region', 'country'],
          },
        },
        payload: {
          vct: 'IdentityCredential',
          given_name: 'John',
          family_name: 'Doe',
          email: 'johndoe@example.com',
          phone_number: '+1-202-555-0101',
          address: {
            street_address: '123 Main St',
            locality: 'Anytown',
            region: 'Anystate',
            country: 'US',
          },
          birthdate: '1940-01-01',
          is_over_18: true,
          is_over_21: true,
          is_over_65: true,
          iat: Math.floor(Date.now() / 1000),
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
        headerType: 'vc+sd-jwt',
      })

      expect(header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(payload).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        address: {
          _sd: ['-5id9AETSlfSgueABbi7AxNO_jMnixiMAK0Y-RFSg1M', 'k1UUbHcbyjSI3lqKAIUXdqgVrVA8W_SlgPmL0DGSvcA'],
          locality: 'Anytown',
          street_address: '123 Main St',
        },
        phone_number: '+1-202-555-0101',
        family_name: 'Doe',
        iss: issuerDidUrl.split('#')[0],
        _sd: [
          'GRuP81jhLKxUXmVTvd_wNCdbIoc_mxx75PNavKn_XKI',
          'OXrkrM39EeoiWKZMLCOJxzImLUseRo9kdUgQfeOSnEQ',
          'YrwUmkjIZz4ZRW1vfPvMunqKaEn-bCpSFEJO-RFwVTs',
          'gjCZSKGwu9bO3mqnBVfhakDSzFrKhfeWWrhZpcnZLzo',
          'o1MzUdDNDx5gOAW2FaaVhGald8-3Jb4A6S_FBhzn5zk',
          'ws7qipcgSSOKTtgPFd7u0fwpOLoK4rIKgGqQoM1ORi0',
        ],
        _sd_alg: 'sha-256',
        cnf: {
          jwk: holderKey.toJson(),
        },
      })

      expect(prettyClaims).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        address: {
          region: 'Anystate',
          country: 'US',
          locality: 'Anytown',
          street_address: '123 Main St',
        },
        email: 'johndoe@example.com',
        given_name: 'John',
        phone_number: '+1-202-555-0101',
        family_name: 'Doe',
        iss: issuerDidUrl.split('#')[0],
        birthdate: '1940-01-01',
        is_over_18: true,
        is_over_21: true,
        is_over_65: true,
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })

    test('Create sd-jwt-vc from a basic payload with multiple (nested) disclosure where a disclosure contains other disclosures', async () => {
      mockUniqueSalts()
      const { header, payload, prettyClaims } = await sdJwtVcService.sign(agent.context, {
        disclosureFrame: {
          _sd: ['is_over_65', 'is_over_21', 'is_over_18', 'birthdate', 'email', 'given_name', 'address'],
          address: {
            _sd: ['region', 'country'],
          },
        },
        payload: {
          vct: 'IdentityCredential',
          given_name: 'John',
          family_name: 'Doe',
          email: 'johndoe@example.com',
          phone_number: '+1-202-555-0101',
          address: {
            street_address: '123 Main St',
            locality: 'Anytown',
            region: 'Anystate',
            country: 'US',
          },
          birthdate: '1940-01-01',
          is_over_18: true,
          is_over_21: true,
          is_over_65: true,
          iat: Math.floor(Date.now() / 1000),
        },
        holder: {
          method: 'jwk',
          jwk: holderKey,
        },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
      })

      expect(header).toEqual({
        alg: 'EdDSA',
        typ: 'dc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(payload).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        phone_number: '+1-202-555-0101',
        family_name: 'Doe',
        iss: issuerDidUrl.split('#')[0],
        _sd: [
          'LYk_sFxcqWbJvdoB_qrXkMRJwu3FafsVe_1RJwz3L-8',
          'SUShCtoCQQ_YUfyfmhSKwqyQHjqH1X9ZiurnWNvfHI4',
          'YrwUmkjIZz4ZRW1vfPvMunqKaEn-bCpSFEJO-RFwVTs',
          'gjCZSKGwu9bO3mqnBVfhakDSzFrKhfeWWrhZpcnZLzo',
          'hu-enwvnFozp9eH1NTcQnl_g3-gqlmHRBFD8lreDM4s',
          'keoVRCHpUVfOQEma48MMA0sYCjox8yS2IPEc9MQgzGM',
          'mvwvkBPwUX28Bm8dwhDHyXT9_SeLsPHPPUFMSTAyRK4',
        ],
        _sd_alg: 'sha-256',
        cnf: {
          jwk: holderKey.toJson(),
        },
      })

      expect(prettyClaims).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        address: {
          region: 'Anystate',
          country: 'US',
          locality: 'Anytown',
          street_address: '123 Main St',
        },
        email: 'johndoe@example.com',
        given_name: 'John',
        phone_number: '+1-202-555-0101',
        family_name: 'Doe',
        iss: issuerDidUrl.split('#')[0],
        birthdate: '1940-01-01',
        is_over_18: true,
        is_over_21: true,
        is_over_65: true,
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })
  })

  describe('SdJwtVcService.receive', () => {
    test('throws for a jwk-bound credential without key id and warns without backend', async () => {
      const warn = vi.spyOn(agent.context.config.logger, 'warn')

      await sdJwtVcService.store(agent.context, {
        record: new SdJwtVcRecord({ credentialInstances: [{ compactSdJwtVc: simpleJwtVcWithoutHolderBinding }] }),
      })
      expect(warn).not.toHaveBeenCalled()

      await expect(
        sdJwtVcService.store(agent.context, {
          record: new SdJwtVcRecord({ credentialInstances: [{ compactSdJwtVc: simpleJwtVc }] }),
        })
      ).rejects.toThrow('(key without key id or backend)')

      await sdJwtVcService.store(agent.context, {
        record: new SdJwtVcRecord({ credentialInstances: [{ compactSdJwtVc: simpleJwtVc, kmsKeyId: 'key-id' }] }),
      })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("('key-id' without backend)"))

      warn.mockRestore()
    })

    test('Receive sd-jwt-vc from a basic payload without disclosures', async () => {
      const sdJwtVc = sdJwtVcService.fromCompact(simpleJwtVc)
      const sdJwtVcRecord = await sdJwtVcService.store(agent.context, {
        record: new SdJwtVcRecord({
          credentialInstances: [
            {
              compactSdJwtVc: simpleJwtVc,
              kmsKeyId: holderKey.keyId,
            },
          ],
        }),
      })
      expect(sdJwtVcRecord.encoded).toEqual(simpleJwtVc)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.payload).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: issuerDidUrl.split('#')[0],
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })

    test('Receive sd-jwt-vc without holder binding', async () => {
      const sdJwtVc = sdJwtVcService.fromCompact(simpleJwtVcWithoutHolderBinding)
      const sdJwtVcRecord = await sdJwtVcService.store(agent.context, {
        record: new SdJwtVcRecord({
          credentialInstances: [
            {
              compactSdJwtVc: simpleJwtVcWithoutHolderBinding,
            },
          ],
        }),
      })
      expect(sdJwtVcRecord.encoded).toEqual(simpleJwtVcWithoutHolderBinding)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.payload).toEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: issuerDidUrl.split('#')[0],
      })
    })

    test('Receive sd-jwt-vc from a basic payload with a disclosure', async () => {
      const sdJwtVc = sdJwtVcService.fromCompact(sdJwtVcWithSingleDisclosure)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.payload).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        iss: issuerDidUrl.split('#')[0],
        _sd: ['LHLZVlumA3_k-zntrSL6ocULVh_uz0PQoupZS4hu15M'],
        _sd_alg: 'sha-256',
        cnf: {
          jwk: holderKey.toJson(),
        },
      })

      expect(sdJwtVc.payload).not.toHaveProperty('claim')
    })

    test('Receive sd-jwt-vc from a basic payload with multiple (nested) disclosure', async () => {
      const sdJwtVc = sdJwtVcService.fromCompact(complexSdJwtVc)

      expect(sdJwtVc.header).toEqual({
        alg: 'EdDSA',
        typ: 'vc+sd-jwt',
        kid: '#z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
      })

      expect(sdJwtVc.payload).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        family_name: 'Doe',
        iss: issuerDidUrl.split('#')[0],
        address: {
          _sd: ['8Kl-6KGl7JjFrlN0ZKDPKzeRfo0oJ5Tv0F6cXgpmOCY', 'cxH6g51BOh8vDiQXW88Kq896DEVLZZ4mbuLO6z__5ds'],
          locality: 'Anytown',
          street_address: '123 Main St',
        },
        _sd_alg: 'sha-256',
        phone_number: '+1-202-555-0101',
        _sd: [
          '1oLbHVhfmVs2oA3vhFNTXhMw4lGu7ql9dZ0T7p-vWqE',
          '2xuzS3kUrT6VPJD-MySIkQ47HIB-gcyzF5NDY19cPBw',
          'hn1gcrO_Q2HskW2Z_nzIrIl6KpgqldvScozutJdbhWM',
          'jc73t3yBoDs_pDYb03lEYKYvCbtCq9NhuJ6_5A7QNSs',
          'lKI_sY05pDIs9MDrjCO4v8XoDM963JXxrp9T2FNLyTY',
          'sl0hkY5LeVwy3rIjNaCl4P4CJ3C3v8Ip-GH2lB9Sd_A',
        ],
        cnf: {
          jwk: holderKey.toJson(),
        },
      })

      const unwantedKeys = [
        'address.region',
        'address.country',
        'email',
        'given_name',
        'birthdate',
        'is_over_18',
        'is_over_21',
        'is_over_65',
      ]
      for (const key of unwantedKeys) {
        expect(sdJwtVc.payload).not.toHaveProperty(key)
      }

      expect(sdJwtVc.prettyClaims).toEqual({
        vct: 'IdentityCredential',
        iat: Math.floor(Date.now() / 1000),
        family_name: 'Doe',
        iss: issuerDidUrl.split('#')[0],
        phone_number: '+1-202-555-0101',
        email: 'johndoe@example.com',
        given_name: 'John',
        birthdate: '1940-01-01',
        is_over_18: true,
        is_over_21: true,
        is_over_65: true,
        address: {
          region: 'Anystate',
          country: 'US',
          locality: 'Anytown',
          street_address: '123 Main St',
        },
        cnf: {
          jwk: holderKey.toJson(),
        },
      })
    })
  })

  describe('applyDisclosuresForPayload', () => {
    test('Applies disclosures for given payload', async () => {
      const presentation = sdJwtVcService.fromCompact(
        applyDisclosuresForPayload(sdJwtVcPid, {
          given_name: 'ERIKA',
          birthdate: '1964-08-12',
          family_name: 'MUSTERMANN',
        })
      )

      expect(presentation.prettyClaims).toStrictEqual({
        place_of_birth: {},
        address: {},
        issuing_country: 'DE',
        vct: 'https://example.bmi.bund.de/credential/pid/1.0',
        issuing_authority: 'DE',
        iss: 'https://demo.pid-issuer.bundesdruckerei.de/c1',
        cnf: {
          jwk: {
            kty: 'EC',
            crv: 'P-256',
            x: 'NeX_ZniwxDOJD_Kyqf678V-Yx3f3-DZ0yD9XerpFmcc',
            y: 'gpo5H0zWaPM9yc7M2rex4IZ6Geb9J2842T3t6X8frAM',
          },
        },
        exp: 1733709514,
        iat: 1732499914,
        age_equal_or_over: {},
        given_name: 'ERIKA',
        birthdate: '1964-08-12',
        family_name: 'MUSTERMANN',
      })
    })

    test('Supports payload that results in no disclosures', async () => {
      const presentation = sdJwtVcService.fromCompact(
        applyDisclosuresForPayload(simpleJwtVc, {
          claim: 'some-claim',
        })
      )

      expect(presentation.prettyClaims).toStrictEqual({
        claim: 'some-claim',
        vct: 'IdentityCredential',
        cnf: {
          jwk: {
            kty: 'OKP',
            crv: 'Ed25519',
            kid: 'BnbnQW5VWoys6x6qYxEUVrEKGYW2GS5vG71vCMwwfsYm',
            x: 'oENVsxOUiH54X8wJLaVkicCRk00wBIQ4sRgbk54N8Mo',
          },
        },
        iss: 'did:key:z6MktqtXNG8CDUY9PrrtoStFzeCnhpMmgxYL1gikcW3BzvNW',
        iat: 1698151532,
      })

      expect(presentation.compact).toEqual(simpleJwtVc)
    })
  })

  describe('applyDisclosuresForPaths', () => {
    beforeEach(() => {
      mockUniqueSalts()
    })

    afterEach(() => {
      vi.mocked(agent.kms.randomBytes).mockImplementation(staticSalt)
    })

    const sign = (payload: Record<string, unknown>, disclosureFrame: IDisclosureFrame) =>
      sdJwtVcService.sign(agent.context, {
        payload: { vct: 'IdentityCredential', ...payload },
        disclosureFrame,
        holder: { method: 'jwk', jwk: holderKey },
        issuer: { method: 'did', didUrl: issuerDidUrl },
      })

    test('Returns the SD-JWT VC with only the disclosures for the paths', async () => {
      const { compact } = await sign(
        { given_name: 'Erika', family_name: 'Mustermann' },
        { _sd: ['given_name', 'family_name'] }
      )

      const sdJwtVc = sdJwtVcService.fromCompact(applyDisclosuresForPaths(compact, [['given_name']]).compact)

      expect(sdJwtVc.prettyClaims.given_name).toBe('Erika')
      expect(sdJwtVc.prettyClaims).not.toHaveProperty('family_name')
    })

    test('Discloses only the array elements at the given positions', async () => {
      const { compact } = await sign({ nationalities: ['DE', 'NL', 'FR'] }, { nationalities: { _sd: [0, 1, 2] } })

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['nationalities', 1]])

      expect(prettyClaims.nationalities).toStrictEqual(['NL'])
      expect(disclosedPaths.filter((path) => path[0] === 'nationalities')).toStrictEqual([['nationalities', 1]])
    })

    test('Discloses all elements of an array whose elements are not selectively disclosable', async () => {
      const { compact } = await sign({ nationalities: ['DE', 'NL', 'FR'] }, { _sd: ['nationalities'] })

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['nationalities', 1]])

      expect(prettyClaims.nationalities).toStrictEqual(['DE', 'NL', 'FR'])
      expect(disclosedPaths.filter((path) => path[0] === 'nationalities')).toStrictEqual([['nationalities']])
    })

    test('Discloses claims in selectively disclosable array elements', async () => {
      const { compact } = await sign(
        {
          addresses: [
            { street: 'Main St', city: 'Anytown' },
            { street: 'Second St', city: 'Othertown' },
          ],
        },
        { addresses: { _sd: [0, 1], 0: { _sd: ['street', 'city'] }, 1: { _sd: ['street', 'city'] } } }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['addresses', 1, 'city']])

      expect(prettyClaims.addresses).toStrictEqual([{ city: 'Othertown' }])
      expect(disclosedPaths.filter((path) => path[0] === 'addresses')).toStrictEqual([['addresses', 1, 'city']])
    })

    test('Discloses the selectively disclosable claims nested in a requested object', async () => {
      const { compact } = await sign(
        {
          address: {
            street: 'Main St',
            city: 'Anytown',
            country: { code: 'DE', name: 'Germany' },
          },
        },
        { _sd: ['address'], address: { _sd: ['street', 'city', 'country'], country: { _sd: ['code', 'name'] } } }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['address']])

      expect(prettyClaims.address).toStrictEqual({
        street: 'Main St',
        city: 'Anytown',
        country: { code: 'DE', name: 'Germany' },
      })
      expect(disclosedPaths.filter((path) => path[0] === 'address')).toStrictEqual([['address']])
    })

    test('Discloses the selectively disclosable claims on the way to a requested claim', async () => {
      const { compact } = await sign(
        { address: { street: 'Main St', country: { code: 'DE', name: 'Germany' } } },
        { _sd: ['address'], address: { _sd: ['street', 'country'], country: { _sd: ['code', 'name'] } } }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['address', 'country', 'code']])

      expect(prettyClaims.address).toStrictEqual({ country: { code: 'DE' } })
      expect(disclosedPaths.filter((path) => path[0] === 'address')).toStrictEqual([['address', 'country', 'code']])
    })

    test('Has a single path for a requested array with many nested selectively disclosable claims', async () => {
      const drivingPrivileges = Array.from({ length: 1000 }, (_, index) => ({
        vehicle_category_code: `C${index}`,
        codes: [{ code: 'D', sign: '=', value: String(index) }],
      }))

      const { compact } = await sign(
        { driving_privileges: drivingPrivileges },
        {
          _sd: ['driving_privileges'],
          driving_privileges: {
            _sd: drivingPrivileges.map((_, index) => index),
            ...Object.fromEntries(
              drivingPrivileges.map((_, index) => [index, { _sd: ['vehicle_category_code', 'codes'] }])
            ),
          },
        }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['driving_privileges']])

      expect(prettyClaims.driving_privileges).toStrictEqual(drivingPrivileges)
      expect(disclosedPaths.filter((path) => path[0] === 'driving_privileges')).toStrictEqual([['driving_privileges']])
    })

    test('Builds a presentation frame that discloses everything below a path', async () => {
      const { compact } = await sign(
        { address: { street: 'Main St', country: { code: 'DE', name: 'Germany' } } },
        { _sd: ['address'], address: { _sd: ['street', 'country'], country: { _sd: ['code', 'name'] } } }
      )

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(compact),
        presentationFrame: buildPresentationFrameForPaths(compact, [['address']]),
      })

      expect(sdJwtVcService.fromCompact(presentation).prettyClaims.address).toStrictEqual({
        street: 'Main St',
        country: { code: 'DE', name: 'Germany' },
      })
    })

    test('Only discloses the requested claims nested in an object', async () => {
      const { compact } = await sign(
        { address: { street: 'Main St', city: 'Anytown' } },
        { _sd: ['address'], address: { _sd: ['street', 'city'] } }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['address', 'city']])

      expect(prettyClaims.address).toStrictEqual({ city: 'Anytown' })
      expect(disclosedPaths.filter((path) => path[0] === 'address')).toStrictEqual([['address', 'city']])
    })

    test('Includes the path to a disclosed claim with a null value', async () => {
      const { compact } = await sign({ middle_name: null, given_name: 'Erika' }, { _sd: ['given_name'] })

      const { disclosedPaths } = applyDisclosuresForPaths(compact, [])

      expect(disclosedPaths).toContainEqual(['middle_name'])
      expect(disclosedPaths).not.toContainEqual(['given_name'])
    })

    // Builds an SD-JWT that is not signed, for payloads that sign() does not create
    const buildUnsignedSdJwt = (
      buildPayload: (digest: (disclosure: unknown[]) => string) => object,
      alg = 'sha-256'
    ) => {
      const toBase64Url = (value: unknown) =>
        TypedArrayEncoder.toBase64Url(TypedArrayEncoder.fromUtf8String(JSON.stringify(value)))

      const disclosures: string[] = []
      const payload = buildPayload((disclosure) => {
        const encoded = toBase64Url(disclosure)
        disclosures.push(encoded)
        return TypedArrayEncoder.toBase64Url(Hasher.hash(encoded, alg))
      })

      return `${toBase64Url({ alg: 'ES256' })}.${toBase64Url(payload)}.signature~${disclosures.map((disclosure) => `${disclosure}~`).join('')}`
    }

    // The claims of an SD-JWT, which unlike fromCompact() does not need an issuer
    const getClaims = (compact: string) => {
      const { jwt, disclosures } = decodeSdJwtSync(compact, Hasher.hash)
      return getClaimsSync(jwt.payload, disclosures, Hasher.hash) as Record<string, unknown>
    }

    test('Gives array elements after a decoy digest the position they have in the claims', async () => {
      const compact = buildUnsignedSdJwt((digest) => ({
        vct: 'IdentityCredential',
        nationalities: [
          { '...': digest(['salt1', 'DE']) },
          { '...': TypedArrayEncoder.toBase64Url(Hasher.hash('decoy', 'sha-256')) },
          { '...': digest(['salt2', 'FR']) },
        ],
      }))
      expect(getClaims(compact).nationalities).toStrictEqual(['DE', 'FR'])

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['nationalities', 1]])
      expect(prettyClaims.nationalities).toStrictEqual(['FR'])
      expect(disclosedPaths.filter((path) => path[0] === 'nationalities')).toStrictEqual([['nationalities', 1]])

      // The unsigned credential has no issuer to decode, and present only reads the compact form
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: { compact } as SdJwtVc,
        presentationFrame: buildPresentationFrameForPaths(compact, disclosedPaths),
      })
      expect(getClaims(presentation).nationalities).toStrictEqual(['FR'])
    })

    test('Does not disclose the claims on the way to a path without a claim', async () => {
      const { compact } = await sign(
        { address: { street: 'Main St', city: 'Anytown' } },
        { _sd: ['address'], address: { _sd: ['street', 'city'] } }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['address', 'country']])

      expect(prettyClaims.address).toBeUndefined()
      expect(disclosedPaths.filter((path) => path[0] === 'address')).toStrictEqual([])
      expect(buildPresentationFrameForPaths(compact, [['address', 'country']])).not.toHaveProperty('address')
    })

    test('Only has a single path for a nested claim when everything below it is disclosed', async () => {
      const { compact } = await sign(
        { address: { street: 'Main St', country: { code: 'DE', name: 'Germany' } } },
        { _sd: ['address'], address: { _sd: ['street'], country: { _sd: ['name'] } } }
      )

      const { prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['address', 'street']])

      expect(prettyClaims.address).toStrictEqual({ street: 'Main St', country: { code: 'DE' } })
      expect(disclosedPaths.filter((path) => path[0] === 'address')).toStrictEqual([
        ['address', 'country', 'code'],
        ['address', 'street'],
      ])
    })

    test('Selects an array element only by a number, and a property only by a string', async () => {
      const { compact } = await sign(
        { list: ['a', 'b'], object: { '0': 'zero', '1': 'one' } },
        { list: { _sd: [0, 1] }, object: { _sd: ['0', '1'] } }
      )

      const claimsFor = (paths: Array<Array<string | number>>) => applyDisclosuresForPaths(compact, paths).prettyClaims

      expect(claimsFor([['list', 0]]).list).toStrictEqual(['a'])
      expect(claimsFor([['list', '0']]).list).toStrictEqual([])
      expect(claimsFor([['object', '0']]).object).toStrictEqual({ '0': 'zero' })
      expect(claimsFor([['object', 0]]).object).toStrictEqual({})
    })

    test('Uses the hash algorithm of the SD-JWT', () => {
      const compact = buildUnsignedSdJwt(
        (digest) => ({
          vct: 'IdentityCredential',
          _sd_alg: 'sha-384',
          _sd: [digest(['salt1', 'given_name', 'Erika']), digest(['salt2', 'family_name', 'Mustermann'])],
        }),
        'sha-384'
      )

      const { compact: disclosed, prettyClaims, disclosedPaths } = applyDisclosuresForPaths(compact, [['given_name']])

      expect(prettyClaims).toStrictEqual({ vct: 'IdentityCredential', given_name: 'Erika' })
      expect(disclosedPaths).toStrictEqual([['vct'], ['given_name']])
      expect(getClaims(disclosed)).toStrictEqual({
        vct: 'IdentityCredential',
        given_name: 'Erika',
      })
    })
  })

  describe('SdJwtVcService.present', () => {
    test('requires the kms key id of a jwk-bound credential to create a KB-JWT', async () => {
      await expect(
        sdJwtVcService.present(agent.context, {
          sdJwtVc: decodeSdJwtVc(simpleJwtVc),
          presentationFrame: {},
          verifierMetadata: { issuedAt: Date.now() / 1000, audience: verifierDid, nonce: 'salt' },
        })
      ).rejects.toThrow("Set 'kmsKeyId' on the SD-JWT VC")

      // Without a KB-JWT the holder key isn't needed
      await expect(
        sdJwtVcService.present(agent.context, { sdJwtVc: decodeSdJwtVc(simpleJwtVc), presentationFrame: {} })
      ).resolves.toEqual(expect.any(String))
    })

    test('stores a jwk-bound credential only with the kms key id of its holder key', () => {
      expect(() => SdJwtVcRecord.fromSdJwtVc(decodeSdJwtVc(simpleJwtVc))).toThrow("Set 'kmsKeyId' on the SD-JWT VC")
      expect(SdJwtVcRecord.fromSdJwtVc(withHolderKey(simpleJwtVc)).credentialInstances[0].kmsKeyId).toEqual(
        holderKey.keyId
      )
      expect(() => SdJwtVcRecord.fromSdJwtVc(decodeSdJwtVc(simpleJwtVcWithoutHolderBinding))).not.toThrow()

      // A record stored before the key id was stored uses the legacy key id
      const record = new SdJwtVcRecord({ credentialInstances: [{ compactSdJwtVc: simpleJwtVc }] })
      expect(record.firstCredential.kmsKeyId).toEqual(holderKey.legacyKeyId)
    })

    test('Present sd-jwt-vc from a basic payload without disclosures', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleJwtVc),
        presentationFrame: {},
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
      })

      expect(presentation).toStrictEqual(simpleJwtVcPresentation)
    })

    test('Present sd-jwt-vc without holder binding', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleJwtVcWithoutHolderBinding),
        presentationFrame: {},
      })

      // Input should be the same as output
      expect(presentation).toStrictEqual(simpleJwtVcWithoutHolderBinding)
    })

    test('Errors when providing verifier metadata but SD-JWT VC has no cnf claim', async () => {
      await expect(
        sdJwtVcService.present(agent.context, {
          sdJwtVc: withHolderKey(simpleJwtVcWithoutHolderBinding),
          presentationFrame: {},
          verifierMetadata: {
            audience: 'verifier',
            issuedAt: Date.now() / 1000,
            nonce: randomUUID(),
          },
        })
      ).rejects.toThrow("Verifier metadata provided, but credential has no 'cnf' claim to create a KB-JWT from")
    })

    test('Present sd-jwt-vc from a basic payload with a disclosure', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(sdJwtVcWithSingleDisclosure),
        presentationFrame: { claim: true },
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
      })

      expect(presentation).toStrictEqual(sdJwtVcWithSingleDisclosurePresentation)
    })

    test('Present sd-jwt-vc from a basic payload with multiple (nested) disclosure', async () => {
      const presentation = await sdJwtVcService.present<
        {
          is_over_65: boolean
          is_over_21: boolean
          email: boolean
          address: { country: string }
          given_name: boolean
        } & SdJwtVcPayload
      >(agent.context, {
        sdJwtVc: withHolderKey(complexSdJwtVc),
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
        presentationFrame: {
          is_over_65: true,
          is_over_21: true,
          email: true,
          address: {
            country: true,
          },
          given_name: true,
        },
      })

      expect(presentation).toStrictEqual(complexSdJwtVcPresentation)
    })
  })

  describe('SdJwtVcService.verify', () => {
    test('Verify an already decoded sd-jwt-vc', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleJwtVc),
        presentationFrame: {},
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
      })

      const sdJwtVc = sdJwtVcService.fromCompact(presentation)

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })
      expect(verificationResult.isValid).toBe(true)

      // The same as verifying the compact form
      expect(
        await sdJwtVcService.verify(agent.context, {
          sdJwtVc: presentation,
          keyBinding: { audience: verifierDid, nonce: 'salt' },
          requiredClaimKeys: ['claim'],
        })
      ).toEqual(verificationResult)

      // A wrong nonce is still rejected
      expect(
        await sdJwtVcService.verify(agent.context, { sdJwtVc, keyBinding: { audience: verifierDid, nonce: 'other' } })
      ).toMatchObject({ isValid: false })
    })

    test('Verify sd-jwt-vc without disclosures', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleJwtVc),
        // no disclosures
        presentationFrame: {},
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify x509 protected sd-jwt-vc without disclosures', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleX509.sdJwtVc),
        // no disclosures
        presentationFrame: {},
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
      })

      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)
      x509ModuleConfig.addTrustedCertificate(simpleX509.trustedCertificate)

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify x509 protected sd-jwt-vc without iss', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleX509WithoutIss.sdJwtVc),
        // no disclosures
        presentationFrame: {},
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
      })

      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)
      x509ModuleConfig.addTrustedCertificate(simpleX509WithoutIss.trustedCertificate)

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify sd-jwt-vc without holder binding', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleJwtVcWithoutHolderBinding),
        // no disclosures
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify x509 chain protected sd-jwt-vc', async () => {
      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)
      x509ModuleConfig.addTrustedCertificate(funkeX509.trustedCertificate)

      Date.prototype.getTime = vi.fn(function () {
        return 1717498204 * 1000
      })
      Date.now = vi.fn(function () {
        return 1717498204 * 1000
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: funkeX509.sdJwtVc,
        requiredClaimKeys: ['issuing_country'],
      })

      Date.prototype.getTime = vi.fn(function () {
        return 1698151532000
      })
      Date.now = vi.fn(function () {
        return 1698151532000
      })

      const sdJwtIss = verificationResult.sdJwtVc?.payload.iss
      expect(sdJwtIss).toEqual('https://demo.pid-issuer.bundesdruckerei.de/c')
      expect(getDomainFromUrl(sdJwtIss as string)).toEqual('demo.pid-issuer.bundesdruckerei.de')

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify sd-jwt-vc with status where credential is not revoked', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)

      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [])

      // Mock call to status list
      nock('https://example.com')
        .get('/status-list')
        .matchHeader('accept', 'application/statuslist+jwt')
        .reply(200, statusList, { 'Content-Type': 'application/statuslist+jwt' })

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify sd-jwt-vc with status where the status list is larger than the fetch limit and fails', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)

      nock('https://example.com')
        .get('/status-list')
        .reply(200, 'a'.repeat(agent.config.fetchLimits.maxResponseBytes + 1), {
          'Content-Type': 'application/statuslist+jwt',
        })

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        error: expect.objectContaining({ message: expect.stringMatching(/too large|exceeded limit/) }),
      })
    })

    test('Verify sd-jwt-vc with status where the status list cannot be fetched names the uri and the reason', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)

      // How Node's fetch fails when the host doesn't resolve
      const fetchSpy = vi
        .spyOn(agent.context.config, 'fetch')
        .mockRejectedValueOnce(new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND example.com') }))
      onTestFinished(() => fetchSpy.mockRestore())

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        error: expect.objectContaining({
          message: expect.stringContaining(
            "Failed to fetch status list from 'https://example.com/status-list': fetch failed (getaddrinfo ENOTFOUND example.com)"
          ),
        }),
      })
    })

    test('Verify sd-jwt-vc with status serves a verified status list with a ttl from the cache', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      const cache = agent.context.resolve(CacheModuleConfig).cache
      const cacheKey = 'token-status-list:v1:jwt:https://example.com/status-list'

      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [], { ttl: 60 })
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      try {
        // Only one response is mocked, so a second fetch would fail the verification
        const scope = mockStatusList(statusList)
        for (let i = 0; i < 2; i++) {
          const verificationResult = await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })
          expect(verificationResult.isValid).toBe(true)
        }
        expect(scope.isDone()).toBe(true)
        expect(await cache.get(agent.context, cacheKey, { scope: 'global' })).toEqual({
          format: 'jwt',
          token: statusList,
        })
      } finally {
        await cache.remove(agent.context, cacheKey, { scope: 'global' })
      }
    })

    test('Verify sd-jwt-vc with status caches a status list without ttl and exp for 30 seconds', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      const cache = agent.context.resolve(CacheModuleConfig).cache
      const cacheKey = 'token-status-list:v1:jwt:https://example.com/status-list'
      const setSpy = vi.spyOn(cache, 'set')
      onTestFinished(() => setSpy.mockRestore())

      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [])
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      mockStatusList(statusList)
      expect((await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })).isValid).toBe(true)
      expect(setSpy).toHaveBeenCalledWith(agent.context, cacheKey, { format: 'jwt', token: statusList }, 30, {
        scope: 'global',
      })
    })

    test('Verify sd-jwt-vc with status fetches the status list again once it is removed from the cache', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [], { ttl: 60 }))
      expect((await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })).isValid).toBe(true)

      // The issuer revokes the credential and publishes the new list
      mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [12], { ttl: 60 }))
      await agent.context
        .resolve(TokenStatusListApi)
        .removeCachedTokenStatusList({ uri: 'https://example.com/status-list' })
      expect((await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })).isValid).toBe(false)
    })

    test('Verify sd-jwt-vc with status does not use the status list an mdoc verification cached for the uri', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      const cache = agent.context.resolve(CacheModuleConfig).cache
      const mdocCacheKey = 'token-status-list:v1:cwt,jwt:https://example.com/status-list'
      onTestFinished(() => cache.remove(agent.context, mdocCacheKey, { scope: 'global' }))
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      // The uri serves an mdoc verification a different list, in which the credential is revoked
      const mdocStatusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [12], { ttl: 60 })
      await cache.set(agent.context, mdocCacheKey, { format: 'jwt', token: mdocStatusList }, 60, { scope: 'global' })
      const scope = mockStatusList(
        await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [], { ttl: 60 })
      )

      expect((await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })).isValid).toBe(true)
      expect(scope.isDone()).toBe(true)
    })

    test('Verify sd-jwt-vc with status does not cache a status list with an invalid signature', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      const cache = agent.context.resolve(CacheModuleConfig).cache
      const cacheKey = 'token-status-list:v1:jwt:https://example.com/status-list'

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const otherKey = await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
      mockStatusList(
        await generateStatusList(agent.context, PublicJwk.fromPublicJwk(otherKey.publicJwk), issuerDidUrl, 24, [], {
          ttl: 60,
        })
      )
      expect((await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })).isValid).toBe(false)
      expect(await cache.get(agent.context, cacheKey, { scope: 'global' })).toBeNull()
    })

    test('Verify sd-jwt-vc with status where credential is revoked and fails', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)

      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [12])

      // Mock call to status list
      nock('https://example.com')
        .get('/status-list')
        .matchHeader('accept', 'application/statuslist+jwt')
        .reply(200, statusList, { 'Content-Type': 'application/statuslist+jwt' })

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        error: expect.objectContaining({
          name: 'SDJWTException',
          message: 'Status is not valid',
          code: 'STATUS_INVALID',
        }),
      })
    })

    test('Verify sd-jwt-vc with status where status list is not valid and fails', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)

      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 8, [])

      // Mock call to status list
      nock('https://example.com')
        .get('/status-list')
        .matchHeader('accept', 'application/statuslist+jwt')
        .reply(200, statusList, { 'Content-Type': 'application/statuslist+jwt' })

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        error: new Error('Index out of bounds'),
      })
    })

    test('Verify sd-jwt-vc with a disclosure', async () => {
      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(sdJwtVcWithSingleDisclosure),
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
        presentationFrame: { claim: true },
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['vct', 'cnf', 'claim', 'iat'],
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify sd-jwt-vc with multiple (nested) disclosure', async () => {
      const presentation = await sdJwtVcService.present<
        {
          is_over_65: boolean
          is_over_21: boolean
          email: boolean
          address: { country: string }
          given_name: boolean
        } & SdJwtVcPayload
      >(agent.context, {
        sdJwtVc: withHolderKey(complexSdJwtVc),
        verifierMetadata: {
          issuedAt: Date.now() / 1000,
          audience: verifierDid,
          nonce: 'salt',
        },
        presentationFrame: {
          is_over_65: true,
          is_over_21: true,
          email: true,
          address: {
            country: true,
          },
          given_name: true,
        },
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        // FIXME: this should be a requiredFrame to be consistent with the other methods
        // using frames
        requiredClaimKeys: [
          'vct',
          'family_name',
          'phone_number',
          'address',
          'cnf',
          'iss',
          'iat',
          'is_over_65',
          'is_over_21',
          'email',
          'given_name',
          'address.street_address',
          'address.locality',
          'address.country',
        ],
      })

      expect(verificationResult).toEqual({
        isValid: true,
        sdJwtVc: expect.any(Object),
      })
    })

    test('Verify did holder-bound sd-jwt-vc with disclosures and kb-jwt', async () => {
      const verificationResult = await sdJwtVcService.verify<
        SdJwtVcHeader,
        { address: { country: string } } & SdJwtVcPayload
      >(agent.context, {
        sdJwtVc:
          'eyJ0eXAiOiJ2YytzZC1qd3QiLCJhbGciOiJFZERTQSIsImtpZCI6IiN6Nk1rdHF0WE5HOENEVVk5UHJydG9TdEZ6ZUNuaHBNbWd4WUwxZ2lrY1czQnp2TlcifQ.eyJ2Y3QiOiJPcGVuQmFkZ2VDcmVkZW50aWFsIiwiZGVncmVlIjoiYmFjaGVsb3IiLCJjbmYiOnsiandrIjp7Imt0eSI6Ik9LUCIsImNydiI6IkVkMjU1MTkiLCJ4Ijoib0VOVnN4T1VpSDU0WDh3SkxhVmtpY0NSazAwd0JJUTRzUmdiazU0TjhNbyJ9fSwiaXNzIjoiZGlkOmtleTp6Nk1rdHF0WE5HOENEVVk5UHJydG9TdEZ6ZUNuaHBNbWd4WUwxZ2lrY1czQnp2TlciLCJpYXQiOjE2OTgxNTE1MzIsIl9zZCI6WyJLbE5PM0VfYjRmdUwyOUd2QXdwTGczTGZHZTlxdDdhakUxMzlfU1pIbWk4Il0sIl9zZF9hbGciOiJzaGEtMjU2In0.TBWIECIMmNKNqVtjwHARSnR0Ii9Fefy871sXEK-zfThbTBALdvXBTBQ6iKvvI-CxsniSH1hJMEJTu1vK7esTDg~WyJzYWx0IiwidW5pdmVyc2l0eSIsImlubnNicnVjayJd~eyJ0eXAiOiJrYitqd3QiLCJhbGciOiJFZERTQSJ9.eyJpYXQiOjE2OTgxNTE1MzIsIm5vbmNlIjoic2FsdCIsImF1ZCI6ImRpZDprZXk6elVDNzRWRXFxaEVIUWNndjR6YWdTUGtxRkp4dU5XdW9CUEtqSnVIRVRFVWVITG9TcVd0OTJ2aVNzbWFXank4MnkiLCJzZF9oYXNoIjoiODlyX3JrSjdvb3RuSGJ3TXdjMW9sNzZncU03WU1zNVUzVnpkMHN6N3VkbyJ9.VkrxL06aP8t-G_lVtlAZNgJC2gouqR__rXDgJQPParq5OGxna3ZoQQbjv7e3I2TUaVaMV6xUpJY1KufZlPDwAg',
        keyBinding: {
          audience: 'did:key:zUC74VEqqhEHQcgv4zagSPkqFJxuNWuoBPKjJuHETEUeHLoSqWt92viSsmaWjy82y',
          nonce: 'salt',
        },
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('verify expired sd-jwt-vc and fails', async () => {
      // 31 seconds due to the skew of 30 seconds
      Date.prototype.getTime = vi.fn(function () {
        return 1716111919 * 1000 + 31000
      })
      Date.now = vi.fn(function () {
        return 1716111919 * 1000 + 31000
      })
      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: expiredSdJwtVc,
      })

      Date.prototype.getTime = vi.fn(function () {
        return 1698151532000
      })
      Date.now = vi.fn(function () {
        return 1698151532000
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({
          name: 'JwtTimeClaimException',
          message: 'Verify Error: JWT is expired',
          code: 'JWT_EXPIRED',
        }),
        sdJwtVc: expect.any(Object),
      })
    })

    test('verify sd-jwt-vc with nbf in future and fails', async () => {
      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: notBeforeInFutureSdJwtVc,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({
          name: 'JwtTimeClaimException',
          message: 'Verify Error: JWT is not yet valid',
          code: 'JWT_NOT_YET_VALID',
        }),
        sdJwtVc: expect.any(Object),
      })
    })

    test('verify sd-jwt-vc with content changed and fails', async () => {
      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: contentChangedSdJwtVc,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({
          name: 'SDJWTException',
          message: 'Verify Error: Invalid JWT Signature',
          code: 'INVALID_JWT_SIGNATURE',
        }),
        sdJwtVc: expect.any(Object),
      })
    })

    test('verify sd-jwt-vc with an x5c entry that is not a certificate and fails', async () => {
      const [header, ...rest] = simpleX509.sdJwtVc.split('.')
      const invalidHeader = JsonEncoder.toBase64Url({
        ...JsonEncoder.fromBase64Url(header),
        x5c: ['not-a-certificate'],
      })

      // Decoding does not parse the certificates, so only verification fails
      const sdJwtVc = sdJwtVcService.fromCompact([invalidHeader, ...rest].join('.'))
      expect(sdJwtVc.issuer).toMatchObject({ method: 'x5c', x5c: ['not-a-certificate'] })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc,
        trustedCertificates: [simpleX509.trustedCertificate],
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({ message: "Argument 'base64Text' is not Base64 encoded" }),
        sdJwtVc: expect.any(Object),
      })
    })

    test('verify sd-jwt-vc with invalid signature and fails', async () => {
      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: signatureInvalidSdJwtVc,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({
          name: 'SDJWTException',
          message: 'Verify Error: Invalid JWT Signature',
          code: 'INVALID_JWT_SIGNATURE',
        }),
        sdJwtVc: expect.any(Object),
      })
    })

    test('verify sd-jwt-vc signed with a sha-1 based signature algorithm and fails', async () => {
      // SHA-1 based signature algorithms (such as RS1) are not registered JWA signature algorithms,
      // and thus can never be used to sign or verify an sd-jwt-vc
      const [jwt, ...disclosures] = simpleJwtVc.split('~')
      const [encodedHeader, encodedPayload, signature] = jwt.split('.')
      const header = JsonEncoder.fromBase64Url(encodedHeader)

      const sha1SignedSdJwtVc = [
        [JsonEncoder.toBase64Url({ ...header, alg: 'RS1' }), encodedPayload, signature].join('.'),
        ...disclosures,
      ].join('~')

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: sha1SignedSdJwtVc,
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: new CredoError("Expected JWT header 'alg' to be a known JWA signature algorithm, found 'RS1'"),
        sdJwtVc: expect.any(Object),
      })
    })

    test('verify x509 protected sd-jwt-vc with a selectively disclosed iss and fails', async () => {
      // @sd-jwt/sd-jwt-vc refuses to issue this, so we skip that check to create a non-compliant credential
      const validateDisclosureFrameSpy = vi
        .spyOn(SDJwtVcInstance.prototype, 'validateDisclosureFrame')
        .mockImplementation(() => {})

      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: { claim: 'some-claim', vct: 'IdentityCredential' },
        disclosureFrame: { _sd: ['iss'] },
        issuer: {
          method: 'x5c',
          x5c: [simpleX509Certificate],
          issuer: simpleX509.certificateIssuer,
        },
      })
      validateDisclosureFrameSpy.mockRestore()

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: compact,
        trustedCertificates: [simpleX509.trustedCertificate],
      })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({
          name: 'SDJWTException',
          message: 'Protected claims must not be selectively disclosed: iss',
          code: 'INVALID_SD_JWT',
        }),
        sdJwtVc: expect.objectContaining({
          prettyClaims: expect.objectContaining({ iss: simpleX509.certificateIssuer }),
        }),
      })
    })

    test('verify sd-jwt-vc with a selectively disclosable status sub-claim that is not disclosed and fails', async () => {
      // @sd-jwt/sd-jwt-vc refuses to issue this, so we skip that check to create a non-compliant credential
      const validateDisclosureFrameSpy = vi
        .spyOn(SDJwtVcInstance.prototype, 'validateDisclosureFrame')
        .mockImplementation(() => {})

      const { compact } = await sdJwtVcService.sign(agent.context, {
        payload: {
          vct: 'IdentityCredential',
          status: { status_list: { idx: 0, uri: 'https://example.com/status-list' } },
        },
        disclosureFrame: { status: { _sd: ['status_list'] } },
        issuer: {
          method: 'did',
          didUrl: issuerDidUrl,
        },
      })
      validateDisclosureFrameSpy.mockRestore()

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(compact),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, { sdJwtVc: presentation })

      expect(verificationResult).toEqual({
        isValid: false,
        error: expect.objectContaining({
          name: 'SDJWTException',
          message: 'Protected claims must not have selectively disclosable parts: status',
          code: 'INVALID_SD_JWT',
        }),
        sdJwtVc: expect.any(Object),
      })
    })
  })

  describe('SdJwtVcService.verify with getTrustedIssuersForVerification', () => {
    const presentDid = () =>
      sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleJwtVc),
        presentationFrame: {},
        verifierMetadata: { issuedAt: Date.now() / 1000, audience: verifierDid, nonce: 'salt' },
      })

    const presentX509 = () =>
      sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleX509.sdJwtVc),
        presentationFrame: {},
        verifierMetadata: { issuedAt: Date.now() / 1000, audience: verifierDid, nonce: 'salt' },
      })

    afterEach(() => {
      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)
      agent.context.config.setTrustedIssuersForVerification(undefined)
      x509ModuleConfig.setTrustedCertificatesForVerification(undefined)
      x509ModuleConfig.setTrustedCertificates(undefined)
    })

    test('did issuer is accepted when returned as a trusted issuer', async () => {
      const presentation = await presentDid()
      const issuerDid = issuerDidUrl.split('#')[0]
      agent.context.config.setTrustedIssuersForVerification(async () => ({
        trustedIssuers: [{ method: 'did', issuance: issuerDid }],
      }))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('did issuer is rejected when not in the trusted issuers', async () => {
      const presentation = await presentDid()
      agent.context.config.setTrustedIssuersForVerification(async () => ({
        trustedIssuers: [
          { method: 'did', issuance: 'did:key:zUC74VEqqhEHQcgv4zagSPkqFJxuNWuoBPKjJuHETEUeHLoSqWt92viSsmaWjy82y' },
        ],
      }))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(false)
      if (!verificationResult.isValid) {
        expect(verificationResult.error?.message).toContain('is not trusted')
      }
    })

    test('x509 issuer is accepted when its certificate is returned as a trusted issuer', async () => {
      const presentation = await presentX509()
      agent.context.config.setTrustedIssuersForVerification(async () => ({
        trustedIssuers: [{ method: 'x509', issuance: [simpleX509.trustedCertificate] }],
      }))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('x509 issuer is rejected when a different certificate is trusted', async () => {
      const presentation = await presentX509()
      agent.context.config.setTrustedIssuersForVerification(async () => ({
        trustedIssuers: [{ method: 'x509', issuance: [funkeX509.trustedCertificate] }],
      }))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(false)
    })

    test('returning an empty trusted issuers array hard-rejects an x509 issuer', async () => {
      const presentation = await presentX509()
      agent.context.config.setTrustedIssuersForVerification(async () => ({ trustedIssuers: [] }))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(false)
    })

    test('the generic callback takes precedence over the deprecated x509 callback', async () => {
      const presentation = await presentX509()

      // Deprecated x509 callback would trust the correct certificate...
      agent.context.dependencyManager
        .resolve(X509ModuleConfig)
        .setTrustedCertificatesForVerification(async () => [simpleX509.trustedCertificate])
      // ...but the generic callback takes precedence and trusts a different certificate.
      agent.context.config.setTrustedIssuersForVerification(async () => ({
        trustedIssuers: [{ method: 'x509', issuance: [funkeX509.trustedCertificate] }],
      }))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(false)
    })

    test('did issuer is allowed by default when no trusted issuers are configured', async () => {
      const presentation = await presentDid()

      // No `getTrustedIssuersForVerification` callback set: did issuers remain allowed by default,
      // preserving the pre-existing (v0.7.0) behavior.
      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('falls back to the deprecated x509 callback when no generic callback is set', async () => {
      const presentation = await presentX509()
      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)
      x509ModuleConfig.setTrustedCertificates(undefined)

      // Only the deprecated x509 callback is configured (no generic callback): it must still gate
      // verification, exactly as in v0.7.0.
      x509ModuleConfig.setTrustedCertificatesForVerification(async () => [simpleX509.trustedCertificate])

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('falls back to statically configured trusted certificates when no callback is set', async () => {
      const presentation = await presentX509()
      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)

      // Neither callback configured: the static `trustedCertificates` list is the final fallback.
      x509ModuleConfig.setTrustedCertificates([simpleX509.trustedCertificate])

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        keyBinding: { audience: verifierDid, nonce: 'salt' },
        requiredClaimKeys: ['claim'],
      })

      expect(verificationResult.isValid).toBe(true)
    })
  })

  describe('SdJwtVcService.verify status list against the matched trusted issuer', () => {
    const issuerDid = () => issuerDidUrl.split('#')[0]

    const createSigningCertificate = async (commonName: string) => {
      const key = PublicJwk.fromPublicJwk((await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk)
      const certificate = await X509Service.createCertificate(agent.context, {
        authorityKey: key,
        issuer: { commonName },
        validity: { notBefore: new Date('2020-01-01'), notAfter: new Date('2035-01-01') },
      })
      certificate.keyId = key.keyId
      return { key, certificate }
    }

    const signX509CredentialWithStatus = async (certificate: X509Certificate) => {
      const signed = await sdJwtVcService.sign(agent.context, {
        payload: {
          vct: 'IdentityCredential',
          claim: 'some-claim',
          status: { status_list: { idx: 12, uri: 'https://example.com/status-list' } },
        } as SdJwtVcPayload,
        issuer: { method: 'x5c', x5c: [certificate] },
      })

      return sdJwtVcService.present(agent.context, { sdJwtVc: signed, presentationFrame: {} })
    }

    afterEach(() => {
      const x509ModuleConfig = agent.context.dependencyManager.resolve(X509ModuleConfig)
      agent.context.config.setTrustedIssuersForVerification(undefined)
      x509ModuleConfig.setTrustedCertificatesForVerification(undefined)
      x509ModuleConfig.setTrustedCertificates(undefined)
    })

    test('did: status list signed by the trusted issuer did is accepted', async () => {
      mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, []))

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'did', issuance: issuerDid() }],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('did: status list signed by a different did is rejected', async () => {
      const otherKey = PublicJwk.fromPublicJwk(
        (await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      )
      const otherDidDocument = new DidKey(otherKey).didDocument
      const otherDidUrl = (otherDidDocument.verificationMethod ?? [])[0].id
      await agent.dids.import({
        didDocument: otherDidDocument,
        did: otherDidDocument.id,
        keys: [{ didDocumentRelativeKeyId: `#${otherDidUrl.split('#')[1]}`, kmsKeyId: otherKey.keyId }],
      })

      mockStatusList(await generateStatusList(agent.context, otherKey, otherDidUrl, 24, []))

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'did', issuance: issuerDid() }],
      })

      expect(verificationResult.isValid).toBe(false)
      if (!verificationResult.isValid) {
        expect(verificationResult.error?.message).toContain('Status List JWT verification failed')
      }
    })

    test('did: status list with the trusted issuer did as iss but an absolute kid of a different did is rejected', async () => {
      const otherKey = PublicJwk.fromPublicJwk(
        (await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      )
      const otherDidUrl = (new DidKey(otherKey).didDocument.verificationMethod ?? [])[0].id

      mockStatusList(await generateStatusList(agent.context, otherKey, issuerDidUrl, 24, [], { kid: otherDidUrl }))

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'did', issuance: issuerDid() }],
      })

      expect(verificationResult.isValid).toBe(false)
      if (!verificationResult.isValid) {
        expect(verificationResult.error?.message).toContain(
          `kid in header is an absolute DID URL, but the did (${otherDidUrl.split('#')[0]}) does not match with the 'iss' did (${issuerDid()})`
        )
      }
    })

    test('status validation can be disabled even when the credential is revoked', async () => {
      mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [12]))

      const presentation = await sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'did', issuance: issuerDid() }],
        disableStatusValidation: true,
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('x509: status list signed by a dedicated trusted status certificate is accepted', async () => {
      const issuance = await createSigningCertificate('Issuance')
      const status = await createSigningCertificate('Status')

      const presentation = await signX509CredentialWithStatus(issuance.certificate)
      mockStatusList(await generateX509StatusList(agent.context, status.key, status.certificate, 24, []))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [issuance.certificate.toString('base64')],
            status: [status.certificate.toString('base64')],
          },
        ],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('x509: status list signed by a certificate not in the status certificates is rejected', async () => {
      const issuance = await createSigningCertificate('Issuance')
      const status = await createSigningCertificate('Status')

      const presentation = await signX509CredentialWithStatus(issuance.certificate)
      mockStatusList(await generateX509StatusList(agent.context, status.key, status.certificate, 24, []))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [issuance.certificate.toString('base64')],
            // Status list is signed by `status`, but only `issuance` is trusted to sign status lists.
            status: [issuance.certificate.toString('base64')],
          },
        ],
      })

      expect(verificationResult.isValid).toBe(false)
      if (!verificationResult.isValid) {
        expect(verificationResult.error?.message).toContain('Status List JWT verification failed')
      }
    })

    test('x509: falls back to the issuance certificates when no status certificates are configured', async () => {
      const issuance = await createSigningCertificate('Issuance')

      const presentation = await signX509CredentialWithStatus(issuance.certificate)
      // Status list is signed by the issuance certificate (same as the credential signer).
      mockStatusList(await generateX509StatusList(agent.context, issuance.key, issuance.certificate, 24, []))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'x509', issuance: [issuance.certificate.toString('base64')] }],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('x509: falls back to issuance certs for a leaf-under-root chain when no status certs are configured', async () => {
      const rootKey = PublicJwk.fromPublicJwk(
        (await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
      )
      const leafKey = PublicJwk.fromPublicJwk(
        (await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
      )

      const rootCertificate = await X509Service.createCertificate(agent.context, {
        authorityKey: rootKey,
        issuer: { commonName: 'Root' },
        validity: { notBefore: new Date('2020-01-01'), notAfter: new Date('2035-01-01') },
        extensions: { basicConstraints: { ca: true } },
      })
      rootCertificate.keyId = rootKey.keyId

      const leafCertificate = await X509Service.createCertificate(agent.context, {
        authorityKey: rootKey,
        subjectPublicKey: leafKey,
        issuer: { commonName: 'Root' },
        subject: { commonName: 'Leaf' },
        validity: { notBefore: new Date('2020-01-01'), notAfter: new Date('2035-01-01') },
      })
      leafCertificate.keyId = leafKey.keyId

      const presentation = await signX509CredentialWithStatus(leafCertificate)
      // Status list is signed by the same leaf as the credential.
      mockStatusList(await generateX509StatusList(agent.context, leafKey, leafCertificate, 24, []))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'x509', issuance: [rootCertificate.toString('base64')] }],
      })

      expect(verificationResult.isValid).toBe(true)
    })

    test('x509: an empty status certificates array rejects any status list', async () => {
      const issuance = await createSigningCertificate('Issuance')

      const presentation = await signX509CredentialWithStatus(issuance.certificate)
      mockStatusList(await generateX509StatusList(agent.context, issuance.key, issuance.certificate, 24, []))

      const verificationResult = await sdJwtVcService.verify(agent.context, {
        sdJwtVc: presentation,
        trustedIssuers: [{ method: 'x509', issuance: [issuance.certificate.toString('base64')], status: [] }],
      })

      expect(verificationResult.isValid).toBe(false)
      if (!verificationResult.isValid) {
        expect(verificationResult.error?.message).toContain('Status List JWT verification failed')
      }
    })

    describe('with the status signing key purpose required', () => {
      type StatusExtensions = {
        leafExtensions?: X509CertificateExtensionsOptions
        rootExtensions?: X509CertificateExtensionsOptions
      }

      const createStatusRootAndLeaf = async ({ leafExtensions, rootExtensions }: StatusExtensions) => {
        const rootKey = PublicJwk.fromPublicJwk(
          (await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
        )
        const leafKey = PublicJwk.fromPublicJwk(
          (await agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
        )
        const validity = { notBefore: new Date('2020-01-01'), notAfter: new Date('2035-01-01') }

        const rootCertificate = await X509Service.createCertificate(agent.context, {
          authorityKey: rootKey,
          issuer: { commonName: 'Status Root' },
          validity,
          extensions: { basicConstraints: { ca: true }, ...rootExtensions },
        })
        const leafCertificate = await X509Service.createCertificate(agent.context, {
          authorityKey: rootKey,
          subjectPublicKey: leafKey,
          issuer: { commonName: 'Status Root' },
          subject: { commonName: 'Status Leaf' },
          validity,
          extensions: leafExtensions,
        })
        leafCertificate.keyId = leafKey.keyId

        return { rootCertificate, leafKey, leafCertificate }
      }

      // Only the status root is trusted, so a check on the wrong end of the chain fails these tests.
      const verifyWithStatusRoot = async (statusExtensions: StatusExtensions = {}) => {
        const issuance = await createSigningCertificate('Issuance')
        const status = await createStatusRootAndLeaf(statusExtensions)

        const presentation = await signX509CredentialWithStatus(issuance.certificate)
        mockStatusList(await generateX509StatusList(agent.context, status.leafKey, status.leafCertificate, 24, []))

        return sdJwtVcService.verify(agent.context, {
          sdJwtVc: presentation,
          trustedIssuers: [
            {
              method: 'x509',
              issuance: [issuance.certificate.toString('base64')],
              status: [status.rootCertificate.toString('base64')],
            },
          ],
        })
      }

      beforeEach(() => {
        agent.context.dependencyManager.registerInstance(
          TokenStatusListModuleConfig,
          new TokenStatusListModuleConfig({ requireStatusSigningKeyPurpose: true })
        )
      })

      afterEach(() => {
        agent.context.dependencyManager.registerInstance(TokenStatusListModuleConfig, new TokenStatusListModuleConfig())
      })

      test('x509: a status leaf with the extended key usage is accepted', async () => {
        const verificationResult = await verifyWithStatusRoot({
          leafExtensions: {
            extendedKeyUsage: { usages: [X509ExtendedKeyUsage.OauthStatusSigning] },
            keyUsage: { usages: [X509KeyUsage.DigitalSignature] },
          },
        })

        expect(verificationResult.isValid).toBe(true)
      })

      const statusListChainError =
        'Status List JWT verification failed: The status list certificate chain could not be validated against the trusted status certificates.'
      const missingStatusSigningMessage = `${statusListChainError} Certificate 'CN=Status Leaf' does not have the required extended key usages: OauthStatusSigning (1.3.6.1.5.5.7.3.45)`

      test('x509: a status leaf without the extended key usage is rejected', async () => {
        const verificationResult = await verifyWithStatusRoot()

        expect(verificationResult.isValid).toBe(false)
        if (!verificationResult.isValid) {
          expect(verificationResult.error?.message).toBe(missingStatusSigningMessage)

          // The key purpose is checked as part of the chain validation.
          const chainValidationError = (verificationResult.error?.cause as Error | undefined)?.cause
          expect(chainValidationError).toBeInstanceOf(X509ValidationError)
          expect(
            (chainValidationError as X509ValidationError).validationResult.validations.extendedKeyUsage?.isValid
          ).toBe(false)
        }
      })

      test('x509: the extended key usage only on the trusted status root is rejected', async () => {
        const verificationResult = await verifyWithStatusRoot({
          rootExtensions: { extendedKeyUsage: { usages: [X509ExtendedKeyUsage.OauthStatusSigning] } },
        })

        expect(verificationResult.isValid).toBe(false)
        if (!verificationResult.isValid) {
          expect(verificationResult.error?.message).toBe(missingStatusSigningMessage)
        }
      })

      test('x509: a status leaf with a different extended key usage is rejected', async () => {
        const verificationResult = await verifyWithStatusRoot({
          leafExtensions: { extendedKeyUsage: { usages: [X509ExtendedKeyUsage.CodeSigning] } },
        })

        expect(verificationResult.isValid).toBe(false)
        if (!verificationResult.isValid) {
          expect(verificationResult.error?.message).toBe(missingStatusSigningMessage)
        }
      })

      test('x509: a status leaf whose key usage excludes signing is rejected', async () => {
        const verificationResult = await verifyWithStatusRoot({
          leafExtensions: {
            extendedKeyUsage: { usages: [X509ExtendedKeyUsage.OauthStatusSigning] },
            keyUsage: { usages: [X509KeyUsage.KeyEncipherment] },
          },
        })

        expect(verificationResult.isValid).toBe(false)
        if (!verificationResult.isValid) {
          expect(verificationResult.error?.message).toBe(
            `${statusListChainError} Certificate 'CN=Status Leaf' does not have the required key usages: DigitalSignature`
          )
        }
      })

      test('x509: the credential issuer certificate does not need the extended key usage', async () => {
        const issuance = await createSigningCertificate('Issuance')

        const presentation = await signX509CredentialWithStatus(issuance.certificate)
        mockStatusList(await generateX509StatusList(agent.context, issuance.key, issuance.certificate, 24, []))

        const verificationResult = await sdJwtVcService.verify(agent.context, {
          sdJwtVc: presentation,
          trustedIssuers: [{ method: 'x509', issuance: [issuance.certificate.toString('base64')] }],
        })

        expect(verificationResult.isValid).toBe(true)
      })

      test('x509: the credential issuer certificate as a dedicated status certificate does not need the extended key usage', async () => {
        const issuance = await createSigningCertificate('Issuance')

        const presentation = await signX509CredentialWithStatus(issuance.certificate)
        mockStatusList(await generateX509StatusList(agent.context, issuance.key, issuance.certificate, 24, []))

        const verificationResult = await sdJwtVcService.verify(agent.context, {
          sdJwtVc: presentation,
          trustedIssuers: [
            {
              method: 'x509',
              issuance: [issuance.certificate.toString('base64')],
              status: [issuance.certificate.toString('base64')],
            },
          ],
        })

        expect(verificationResult.isValid).toBe(true)
      })

      test('x509: a renewed credential issuer certificate with the same key does not need the extended key usage', async () => {
        const issuance = await createSigningCertificate('Issuance')
        const renewedCertificate = await X509Service.createCertificate(agent.context, {
          authorityKey: issuance.key,
          issuer: { commonName: 'Issuance' },
          validity: { notBefore: new Date('2021-01-01'), notAfter: new Date('2036-01-01') },
        })
        renewedCertificate.keyId = issuance.key.keyId

        const presentation = await signX509CredentialWithStatus(issuance.certificate)
        mockStatusList(await generateX509StatusList(agent.context, issuance.key, renewedCertificate, 24, []))

        const verificationResult = await sdJwtVcService.verify(agent.context, {
          sdJwtVc: presentation,
          trustedIssuers: [
            {
              method: 'x509',
              issuance: [issuance.certificate.toString('base64')],
              status: [renewedCertificate.toString('base64')],
            },
          ],
        })

        expect(verificationResult.isValid).toBe(true)
      })

      test('did: a status list is not affected', async () => {
        mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, []))

        const presentation = await sdJwtVcService.present(agent.context, {
          sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
          presentationFrame: {},
        })

        const verificationResult = await sdJwtVcService.verify(agent.context, {
          sdJwtVc: presentation,
          trustedIssuers: [{ method: 'did', issuance: issuerDid() }],
        })

        expect(verificationResult.isValid).toBe(true)
      })
    })
  })

  describe('SdJwtVcService.verify fetches the status list', () => {
    const statusListUri = 'https://example.com/status-list'

    const presentWithStatus = async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      return sdJwtVcService.present(agent.context, {
        sdJwtVc: withHolderKey(simpleSdJwtVcWithStatus),
        presentationFrame: {},
      })
    }

    const verify = async (compactSdJwtVc: string) => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      return sdJwtVcService.verify(agent.context, { sdJwtVc: compactSdJwtVc })
    }

    afterEach(() => {
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, new SdJwtVcModuleConfig())
    })

    test('uses the custom status list fetcher instead of an HTTP GET', async () => {
      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [])
      const customStatusListFetcher = vi.fn(async () => statusList)
      agent.context.dependencyManager.registerInstance(
        SdJwtVcModuleConfig,
        new SdJwtVcModuleConfig({ customStatusListFetcher })
      )

      const verificationResult = await verify(await presentWithStatus())

      expect(verificationResult.isValid).toBe(true)
      expect(customStatusListFetcher).toHaveBeenCalledWith(statusListUri, {
        defaultFetcher: expect.any(Function),
      })
    })

    test('the custom status list fetcher can delegate to the default fetcher', async () => {
      const scope = mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, []))
      let defaultFetcher: Mock<() => Promise<string>> | undefined
      const customStatusListFetcher: CustomStatusListFetcher = async (_uri, options) => {
        defaultFetcher = vi.fn(options.defaultFetcher)
        return defaultFetcher()
      }
      agent.context.dependencyManager.registerInstance(
        SdJwtVcModuleConfig,
        new SdJwtVcModuleConfig({ customStatusListFetcher })
      )

      const verificationResult = await verify(await presentWithStatus())

      expect(verificationResult.isValid).toBe(true)
      expect(defaultFetcher).toHaveBeenCalledTimes(1)
      expect(scope.isDone()).toBe(true)
    })

    test('verifies the status against the status list JWT the custom status list fetcher returns', async () => {
      const statusList = await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [12])
      agent.context.dependencyManager.registerInstance(
        SdJwtVcModuleConfig,
        new SdJwtVcModuleConfig({ customStatusListFetcher: async () => statusList })
      )

      const verificationResult = await verify(await presentWithStatus())

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        error: expect.objectContaining({
          name: 'SDJWTException',
          message: 'Status is not valid',
          code: 'STATUS_INVALID',
        }),
      })
    })

    test("rejects a status list JWT whose 'typ' is not 'statuslist+jwt'", async () => {
      mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [], { typ: 'JWT' }))

      const verificationResult = await verify(await presentWithStatus())

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        error: expect.objectContaining({
          name: 'SLException',
          message: "The typ header 'JWT' must be equal to 'statuslist+jwt'",
        }),
      })
    })

    test("accepts a status list JWT whose 'typ' is 'application/statuslist+jwt'", async () => {
      mockStatusList(
        await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [], { typ: 'application/statuslist+jwt' })
      )

      const verificationResult = await verify(await presentWithStatus())

      expect(verificationResult.isValid).toBe(true)
    })

    test('rejects an http status list uri when insecure http urls are not allowed', async () => {
      const sdJwtVcService = agent.dependencyManager.resolve(SdJwtVcService)
      const fetchSpy = vi.spyOn(agent.context.config, 'fetch')
      const signed = await sdJwtVcService.sign(agent.context, {
        payload: {
          vct: 'IdentityCredential',
          status: { status_list: { idx: 12, uri: 'http://example.com/status-list' } },
        } as SdJwtVcPayload,
        issuer: { method: 'did', didUrl: issuerDidUrl },
      })

      const verificationResult = await verify(
        await sdJwtVcService.present(agent.context, { sdJwtVc: signed, presentationFrame: {} })
      )

      expect(verificationResult.isValid).toBe(false)
      if (!verificationResult.isValid) {
        expect(verificationResult.error?.message).toContain('Only https urls are supported')
      }
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    test("rejects a status list JWT whose 'sub' is not the uri of the status claim", async () => {
      const otherUri = 'https://example.com/other-status-list'
      mockStatusList(await generateStatusList(agent.context, issuerKey, issuerDidUrl, 24, [], { sub: otherUri }))

      const verificationResult = await verify(await presentWithStatus())

      expect(verificationResult).toEqual({
        isValid: false,
        sdJwtVc: expect.any(Object),
        // `@sd-jwt/sd-jwt-vc` does this check
        error: new SLException(`The subject claim '${otherUri}' must be equal to the uri '${statusListUri}'`),
      })
    })
  })

  describe('SdJwtVcService.fetchTypeMetadata', () => {
    test('Fetch type metadata from new vct URL path', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
        description: 'A credential for identity verification',
      }

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, mockMetadata)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Serves type metadata from the cache for the max-age of the response', async () => {
      const vct = 'https://example.com/credentials/cached'
      const mockMetadata = { vct, name: 'Cached Credential' }
      mockJwtDecode({ payload: { vct } })

      // Only one response is mocked, so a second fetch would throw
      const scope = nock('https://example.com')
        .get('/credentials/cached')
        .reply(200, mockMetadata, { 'Cache-Control': 'public, max-age=60' })

      for (let i = 0; i < 2; i++) {
        const result = await sdJwtVcService.fetchTypeMetadata(agent.context, { payload: { vct } } as unknown as SdJwtVc)
        expect(result?.typeMetadataChain).toEqual([mockMetadata])
      }
      expect(scope.isDone()).toBe(true)
    })

    test('Fetches type metadata again when the response has no freshness lifetime', async () => {
      const vct = 'https://example.com/credentials/not-cached'
      const mockMetadata = { vct, name: 'Not Cached Credential' }
      mockJwtDecode({ payload: { vct } })

      const scope = nock('https://example.com').get('/credentials/not-cached').times(2).reply(200, mockMetadata)

      for (let i = 0; i < 2; i++) {
        await sdJwtVcService.fetchTypeMetadata(agent.context, { payload: { vct } } as unknown as SdJwtVc)
      }
      expect(scope.isDone()).toBe(true)
    })

    test('Fetch type metadata from legacy vct URL path when new path fails', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
        description: 'A credential for identity verification',
      }

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(404)

      nock('https://example.com').get('/.well-known/vct/credentials/identity').reply(200, mockMetadata)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata from legacy vct URL path when new path throws error', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
        description: 'A credential for identity verification',
      }

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').replyWithError('CORS error')

      nock('https://example.com').get('/.well-known/vct/credentials/identity').reply(200, mockMetadata)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with nested path', async () => {
      const mockMetadata = {
        vct: 'https://example.com/v1/credentials/identity/verified',
        name: 'Verified Identity Credential',
      }

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/v1/credentials/identity/verified',
        },
      })

      nock('https://example.com').get('/v1/credentials/identity/verified').reply(404)

      nock('https://example.com').get('/.well-known/vct/v1/credentials/identity/verified').reply(200, mockMetadata)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/v1/credentials/identity/verified',
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/v1/credentials/identity/verified'],
      })
    })

    test('Fetch type metadata throws error when the type metadata describes another vct', async () => {
      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      // The holder of the URL claims another type, which a verifier could be requesting
      nock('https://example.com')
        .get('/credentials/identity')
        .reply(200, { vct: 'urn:eudi:pid:1', name: 'Identity Credential' })

      await expect(
        sdJwtVcService.fetchTypeMetadata(
          agent.context,
          {
            payload: {
              vct: 'https://example.com/credentials/identity',
            },
          } as unknown as SdJwtVc,
          { throwErrorOnFetchError: false, throwErrorOnUnsupportedVctValue: false }
        )
      ).rejects.toThrow(
        "Type metadata fetched for vct 'https://example.com/credentials/identity' describes vct 'urn:eudi:pid:1'"
      )
    })

    test('Fetch type metadata throws error for non-https vct', async () => {
      mockJwtDecode({
        payload: {
          vct: 'http://example.com/credentials/identity',
        },
      })

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'http://example.com/credentials/identity',
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow(
        "Unable to resolve type metadata for vct 'http://example.com/credentials/identity'. Only https supported"
      )
    })

    test('Fetch type metadata returns undefined for non-url vct if throwErrorOnUnsupportedVctValue is set to false', async () => {
      mockJwtDecode({
        payload: {
          vct: 'IdentityCredential',
        },
      })

      await expect(
        sdJwtVcService.fetchTypeMetadata(
          agent.context,
          {
            payload: {
              vct: 'IdentityCredential',
            },
          } as unknown as SdJwtVc,
          {
            throwErrorOnUnsupportedVctValue: false,
          }
        )
      ).resolves.toBeUndefined()
    })

    test('Fetch type metadata throws error for non-url vct', async () => {
      mockJwtDecode({
        payload: {
          vct: 'IdentityCredential',
        },
      })

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'IdentityCredential',
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow("Unable to resolve type metadata for vct 'IdentityCredential'. Only https supported")
    })

    test('Fetch type metadata throws error when both new and legacy paths fail', async () => {
      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(404, 'Not Found')

      nock('https://example.com').get('/.well-known/vct/credentials/identity').reply(404)

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'https://example.com/credentials/identity',
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow(
        "Unable to resolve type metadata vct 'https://example.com/credentials/identity'. Fetch returned a non-successful 404 response. Not Found."
      )
    })

    test('Fetch type metadata throws error when new path throws and legacy path fails', async () => {
      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').replyWithError('Network error')

      nock('https://example.com').get('/.well-known/vct/credentials/identity').reply(500)

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'https://example.com/credentials/identity',
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow(
        "Unable to resolve type metadata vct 'https://example.com/credentials/identity'. Fetch returned a non-successful response."
      )
    })

    test('Fetch type metadata throws error when both paths throw', async () => {
      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').replyWithError('Network error')

      nock('https://example.com').get('/.well-known/vct/credentials/identity').replyWithError('Legacy network error')

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'https://example.com/credentials/identity',
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow(
        "Unable to resolve type metadata vct 'https://example.com/credentials/identity'. Fetch returned a non-successful response."
      )
    })

    test('Fetch type metadata throws error when the response is larger than the fetch limit', async () => {
      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com')
        .get('/credentials/identity')
        .reply(200, {
          vct: 'https://example.com/credentials/identity',
          name: 'a'.repeat(agent.config.fetchLimits.maxResponseBytes),
        })

      nock('https://example.com').get('/.well-known/vct/credentials/identity').reply(404)

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'https://example.com/credentials/identity',
          },
        } as unknown as SdJwtVc)
      ).rejects.toMatchObject({
        message:
          "Unable to resolve type metadata vct 'https://example.com/credentials/identity'. Fetch returned a non-successful response.",
        cause: expect.objectContaining({ message: expect.stringMatching(/too large|exceeded limit/) }),
      })
    })

    test('Fetch type metadata with valid vct#integrity (sha256) should succeed', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
        description: 'A credential for identity verification',
      }

      const metadataJson = JSON.stringify(mockMetadata)
      // Compute the actual sha256 hash of the metadata
      const hash = TypedArrayEncoder.toBase64(Hasher.hash(TypedArrayEncoder.fromUtf8String(metadataJson), 'sha-256'))
      const integrityMetadata = `sha256-${hash}`

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, metadataJson, {
        'Content-Type': 'application/json',
      })

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with valid vct#integrity (sha384) should succeed', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
      }

      const metadataJson = JSON.stringify(mockMetadata)
      const hash = TypedArrayEncoder.toBase64(Hasher.hash(TypedArrayEncoder.fromUtf8String(metadataJson), 'sha-384'))
      const integrityMetadata = `sha384-${hash}`

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, metadataJson, {
        'Content-Type': 'application/json',
      })

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with valid vct#integrity (sha512) should succeed', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
      }

      const metadataJson = JSON.stringify(mockMetadata)
      const hash = TypedArrayEncoder.toBase64(Hasher.hash(TypedArrayEncoder.fromUtf8String(metadataJson), 'sha-512'))
      const integrityMetadata = `sha512-${hash}`

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, metadataJson, {
        'Content-Type': 'application/json',
      })

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with invalid vct#integrity should fail', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
      }

      const metadataJson = JSON.stringify(mockMetadata)
      // Use an incorrect hash
      const incorrectHash = 'invalidhash1234567890abcdef='
      const integrityMetadata = `sha256-${incorrectHash}`

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, metadataJson, {
        'Content-Type': 'application/json',
      })

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'https://example.com/credentials/identity',
            'vct#integrity': integrityMetadata,
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow('Integrity check failed. None of the provided hashes match the computed hash for the response.')
    })

    test('Fetch type metadata with multiple integrity values (strongest algorithm wins)', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
      }

      const metadataJson = JSON.stringify(mockMetadata)
      const sha256Hash = TypedArrayEncoder.toBase64(
        Hasher.hash(TypedArrayEncoder.fromUtf8String(metadataJson), 'sha-256')
      )
      const sha512Hash = TypedArrayEncoder.toBase64(
        Hasher.hash(TypedArrayEncoder.fromUtf8String(metadataJson), 'sha-512')
      )
      // Provide both sha256 and sha512, the verifier should use sha512 as it's stronger
      const integrityMetadata = `sha256-${sha256Hash} sha512-${sha512Hash}`

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, metadataJson, {
        'Content-Type': 'application/json',
      })

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with invalid vct#integrity type (non-string) should fail', async () => {
      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': 12345,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(
        200,
        {},
        {
          'Content-Type': 'application/json',
        }
      )
      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'https://example.com/credentials/identity',
            'vct#integrity': 12345,
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow("Found 'vct#integrity' with value '12345' but value was not of type 'string'.")
    })

    test('Fetch type metadata with vct#integrity where only sha256 is wrong but sha512 is correct', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
      }

      const metadataJson = JSON.stringify(mockMetadata)
      const incorrectSha256Hash = 'invalidhash1234567890abcdef='
      const sha512Hash = TypedArrayEncoder.toBase64(
        Hasher.hash(TypedArrayEncoder.fromUtf8String(metadataJson), 'sha-512')
      )
      // sha512 is stronger and correct, so it should succeed even if sha256 is wrong
      const integrityMetadata = `sha256-${incorrectSha256Hash} sha512-${sha512Hash}`

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, metadataJson, {
        'Content-Type': 'application/json',
      })

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
          'vct#integrity': integrityMetadata,
        },
      } as unknown as SdJwtVc)

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with custom resolver for non-https vct', async () => {
      const mockMetadata = {
        vct: 'urn:custom:namespace:identity',
        name: 'Custom Identity Credential',
        description: 'A custom credential type',
      }

      const customResolver = vi.fn((async (vct, integrity, options) => {
        if (vct === 'urn:custom:namespace:identity') {
          return mockMetadata
        }
        throw new Error('Unsupported vct')
      }) satisfies CustomTypeMetadataResolver)

      mockJwtDecode({
        payload: {
          vct: 'urn:custom:namespace:identity',
        },
      })

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'urn:custom:namespace:identity',
        },
      } as unknown as SdJwtVc)

      expect(customResolver).toHaveBeenCalledWith(
        'urn:custom:namespace:identity',
        undefined,
        expect.objectContaining({
          isExtendedVct: false,
          defaultResolver: expect.any(Function),
        })
      )

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['urn:custom:namespace:identity'],
      })
    })

    test('Fetch type metadata with custom resolver that uses default resolver for https URLs', async () => {
      const mockMetadata = {
        vct: 'https://example.com/credentials/identity',
        name: 'Identity Credential',
      }

      const customResolver = vi.fn((async (vct, integrity, options) => {
        // Use default resolver for HTTPS URLs
        if (vct.startsWith('https://')) {
          return options.defaultResolver({})
        }
        throw new Error('Unsupported vct')
      }) satisfies CustomTypeMetadataResolver)

      mockJwtDecode({
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      })

      nock('https://example.com').get('/credentials/identity').reply(200, mockMetadata)

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'https://example.com/credentials/identity',
        },
      } as unknown as SdJwtVc)

      expect(customResolver).toHaveBeenCalledWith(
        'https://example.com/credentials/identity',
        undefined,
        expect.objectContaining({
          isExtendedVct: false,
          defaultResolver: expect.any(Function),
        })
      )

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['https://example.com/credentials/identity'],
      })
    })

    test('Fetch type metadata with custom resolver and extends field', async () => {
      const baseMetadata = {
        vct: 'urn:base:credential',
        name: 'Base Credential',
        claims: [{ path: ['claim1'] }],
      }

      const extendedMetadata = {
        vct: 'urn:extended:credential',
        name: 'Extended Credential',
        extends: 'urn:base:credential',
        claims: [{ path: ['claim2'] }],
      }

      const customResolver = vi.fn(async (vct: string, _integrity, _options) => {
        if (vct === 'urn:extended:credential') {
          return extendedMetadata
        }
        if (vct === 'urn:base:credential') {
          return baseMetadata
        }
        throw new Error('Unsupported vct')
      })

      mockJwtDecode({
        payload: {
          vct: 'urn:extended:credential',
        },
      })

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'urn:extended:credential',
        },
      } as unknown as SdJwtVc)

      // Should be called twice: once for the extended vct, once for the base vct
      expect(customResolver).toHaveBeenCalledTimes(2)
      expect(customResolver).toHaveBeenCalledWith(
        'urn:extended:credential',
        undefined,
        expect.objectContaining({
          isExtendedVct: false,
        })
      )
      expect(customResolver).toHaveBeenCalledWith(
        'urn:base:credential',
        undefined,
        expect.objectContaining({
          isExtendedVct: true,
        })
      )

      expect(result?.vctValues).toEqual(['urn:extended:credential', 'urn:base:credential'])
      expect(result?.typeMetadataChain).toEqual([extendedMetadata, baseMetadata])
      // Merged metadata should combine claims from both
      expect(result?.mergedTypeMetadata.claims).toHaveLength(2)
    })

    test('Fetch type metadata with custom resolver that throws error', async () => {
      const customResolver = vi.fn(async (_vct: string, _integrity, _options) => {
        throw new Error('Custom resolver error')
      })

      mockJwtDecode({
        payload: {
          vct: 'urn:custom:namespace:identity',
        },
      })

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      await expect(
        sdJwtVcService.fetchTypeMetadata(agent.context, {
          payload: {
            vct: 'urn:custom:namespace:identity',
          },
        } as unknown as SdJwtVc)
      ).rejects.toThrow('Custom resolver error')

      expect(customResolver).toHaveBeenCalledWith(
        'urn:custom:namespace:identity',
        undefined,
        expect.objectContaining({
          isExtendedVct: false,
        })
      )
    })

    test('Fetch type metadata with custom resolver that returns undefined for non-extended vct', async () => {
      const customResolver = vi.fn((async (vct, integrity, options) => {
        // Only return undefined if not extended (as extended vcts must return a value)
        if (!options.isExtendedVct && !options.throwErrorOnUnsupportedVctValue) {
          return undefined
        }

        throw new Error('Unsupported vct')
      }) satisfies CustomTypeMetadataResolver)

      mockJwtDecode({
        payload: {
          vct: 'urn:custom:namespace:identity',
        },
      })

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      const result = await sdJwtVcService.fetchTypeMetadata(
        agent.context,
        {
          payload: {
            vct: 'urn:custom:namespace:identity',
          },
        } as unknown as SdJwtVc,
        {
          throwErrorOnUnsupportedVctValue: false,
        }
      )

      expect(customResolver).toHaveBeenCalledWith(
        'urn:custom:namespace:identity',
        undefined,
        expect.objectContaining({
          isExtendedVct: false,
        })
      )

      expect(result).toBeUndefined()
    })

    test('Fetch type metadata with custom resolver handling integrity', async () => {
      const mockMetadata = {
        vct: 'urn:custom:namespace:identity',
        name: 'Custom Identity Credential',
      }

      const customIntegrity = 'sha256-abc123'

      const customResolver = vi.fn(async (_vct: string, integrity: string | undefined, _options) => {
        expect(integrity).toBe(customIntegrity)
        return mockMetadata
      })

      mockJwtDecode({
        payload: {
          vct: 'urn:custom:namespace:identity',
          'vct#integrity': customIntegrity,
        },
      })

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        payload: {
          vct: 'urn:custom:namespace:identity',
          'vct#integrity': customIntegrity,
        },
      } as unknown as SdJwtVc)

      expect(customResolver).toHaveBeenCalledWith('urn:custom:namespace:identity', customIntegrity, expect.any(Object))

      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['urn:custom:namespace:identity'],
      })
    })

    test('Fetch type metadata from a vct and vct#integrity', async () => {
      const mockMetadata = { vct: 'urn:custom:namespace:identity', name: 'Custom Identity Credential' }
      const customResolver = vi.fn((async () => mockMetadata) satisfies CustomTypeMetadataResolver)

      mockProperty(SDJwt, 'extractJwt', extractJwt)
      agent.context.dependencyManager.registerInstance(
        SdJwtVcModuleConfig,
        new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      )

      const result = await sdJwtVcService.fetchTypeMetadata(agent.context, {
        vct: 'urn:custom:namespace:identity',
        'vct#integrity': 'sha256-abc123',
      })

      expect(customResolver).toHaveBeenCalledWith(
        'urn:custom:namespace:identity',
        'sha256-abc123',
        expect.objectContaining({ isExtendedVct: false })
      )
      expect(result).toEqual({
        mergedTypeMetadata: mockMetadata,
        typeMetadataChain: [mockMetadata],
        vctValues: ['urn:custom:namespace:identity'],
      })
    })

    test('Fetch type metadata with custom resolver respecting throwErrorOnUnsupportedVctValue option', async () => {
      const customResolver = vi.fn((async (vct, integrity, options) => {
        if (!options.throwErrorOnUnsupportedVctValue) {
          return undefined
        }
        throw new Error('Unsupported vct')
      }) satisfies CustomTypeMetadataResolver)

      mockJwtDecode({
        payload: {
          vct: 'urn:unsupported',
        },
      })

      const customConfig = new SdJwtVcModuleConfig({ customTypeMetadataResolver: customResolver })
      agent.context.dependencyManager.registerInstance(SdJwtVcModuleConfig, customConfig)

      const result = await sdJwtVcService.fetchTypeMetadata(
        agent.context,
        {
          payload: {
            vct: 'urn:unsupported',
          },
        } as unknown as SdJwtVc,
        {
          throwErrorOnUnsupportedVctValue: false,
        }
      )

      expect(customResolver).toHaveBeenCalledWith(
        'urn:unsupported',
        undefined,
        expect.objectContaining({
          isExtendedVct: false,
          defaultResolver: expect.any(Function),
        })
      )

      expect(result).toBeUndefined()
    })
  })
})
