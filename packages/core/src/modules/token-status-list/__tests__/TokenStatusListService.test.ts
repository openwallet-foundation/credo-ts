import { getListFromStatusListJWT, StatusListCwt, StatusType } from '@owf/token-status-list'
import { getAgentOptions } from '../../../../tests'
import { Agent } from '../../../agent/Agent'
import { JwsService, Jwt } from '../../../crypto'
import { CredoError } from '../../../error'
import { KeyManagementApi, KnownJwaSignatureAlgorithms, PublicJwk } from '../../../modules/kms'
import { JsonEncoder } from '../../../utils'
import { DidKey, getPublicJwkFromVerificationMethod, parseDid } from '../../dids'
import { getIssuerDidUrl, resolveDidUrl } from '../../sd-jwt-vc/utils'
import { X509Certificate, X509Service } from '../../x509'
import type { CreateTokenStatusListOptions, UpdateTokenStatusListOptions } from '../TokenStatusListOptions'
import { TokenStatusListService } from '../TokenStatusListService'

describe('TokenStatusListService', () => {
  const agent = new Agent(getAgentOptions('TokenStatusListService'))
  const agentContext = agent.context

  const tokenStatusListService = agent.context.dependencyManager.resolve(TokenStatusListService)
  const kms = agent.context.dependencyManager.resolve(KeyManagementApi)

  let didUrl: string
  let key: PublicJwk
  let certificate: X509Certificate

  beforeAll(async () => {
    const currentDate = new Date()
    currentDate.setDate(currentDate.getDate() - 1)
    const nextDay = new Date(currentDate)
    nextDay.setDate(currentDate.getDate() + 2)
    const issuerKey = await kms.createKey({
      type: {
        kty: 'EC',
        crv: 'P-256',
      },
    })
    const issuerDidKey = new DidKey(PublicJwk.fromPublicJwk(issuerKey.publicJwk))
    const issuerDidDocument = issuerDidKey.didDocument
    didUrl = (issuerDidDocument.verificationMethod ?? [])[0].id
    await agent.dids.import({
      didDocument: issuerDidDocument,
      did: issuerDidDocument.id,
      keys: [
        {
          didDocumentRelativeKeyId: `#${didUrl.split('#')[1]}`,
          kmsKeyId: issuerKey.keyId,
        },
      ],
    })

    key = PublicJwk.fromPublicJwk(issuerKey.publicJwk)
    certificate = await X509Service.createCertificate(agent.context, {
      authorityKey: PublicJwk.fromPublicJwk(issuerKey.publicJwk),
      validity: {
        notBefore: currentDate,
        notAfter: nextDay,
      },
      issuer: 'C=DE',
    })
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  describe('createTokenStatusList', () => {
    test('creates a CWT status list with sign1', async () => {
      const options = {
        format: 'cwt',
        alg: KnownJwaSignatureAlgorithms.ES256,
        statusList: {
          statusListLength: 16,
          bitsPerStatus: 1,
        },
        statusListUri: 'https://example.com/status/1',
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      } satisfies CreateTokenStatusListOptions

      const sign = vi.spyOn(kms, 'sign')
      const result = await tokenStatusListService.createTokenStatusList(agentContext, options)

      // The COSE key has no key id, the context finds the KMS key by its public key
      expect(sign).toHaveBeenCalledWith(expect.objectContaining({ keyId: certificate.keyId }))
      sign.mockRestore()
      expect(result).toBeDefined()
      expect(result.statusList).toBeInstanceOf(Uint8Array)
      expect(result.format).toStrictEqual('cwt')

      // Verify it's a valid CWT
      const cwt = StatusListCwt.fromToken(result.statusList as Uint8Array)
      expect(cwt.payload).toBeDefined()
      expect(cwt.payload.statusList).toBeDefined()
      expect(cwt.payload.statusList.statusList.length).toBe(16)
    })

    test('throws when the x5c certificate does not match the signing key', async () => {
      const otherKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
      const mismatchedCertificate = X509Certificate.fromRawCertificate(certificate.rawCertificate)
      mismatchedCertificate.keyId = otherKey.keyId

      await expect(
        tokenStatusListService.createTokenStatusList(agentContext, {
          format: 'cwt',
          alg: KnownJwaSignatureAlgorithms.ES256,
          statusList: { statusListLength: 16, bitsPerStatus: 1 },
          statusListUri: 'https://example.com/status/1',
          signer: { method: 'x5c', x5c: [mismatchedCertificate] },
        })
      ).rejects.toMatchObject({
        cause: { message: expect.stringContaining(`Key with key id '${otherKey.keyId}' does not match the expected`) },
      })
    })

    test('throws error for unsupported format', async () => {
      const options = {
        format: 'invalid' as const,
        alg: KnownJwaSignatureAlgorithms.ES256,
        statusList: {
          statusListLength: 16,
          bitsPerStatus: 1,
        },
        statusListUri: 'https://example.com/status/1',
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      }

      // @ts-expect-error: invalid format on purpose to test the code
      await expect(tokenStatusListService.createTokenStatusList(agentContext, options)).rejects.toThrow(CredoError)
    })

    test('throws error when no algorithm is given', async () => {
      const options = {
        format: 'cwt',
        statusList: {
          statusListLength: 16,
          bitsPerStatus: 1,
        },
        statusListUri: 'https://example.com/status/1',
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      } as unknown as CreateTokenStatusListOptions

      await expect(tokenStatusListService.createTokenStatusList(agentContext, options)).rejects.toThrow(CredoError)
    })

    test('create token status list with did', async () => {
      const options = {
        format: 'jwt',
        alg: KnownJwaSignatureAlgorithms.ES256,
        statusList: {
          statusListLength: 16,
          bitsPerStatus: 1,
        },
        statusListUri: 'https://example.com/status/1',
        signer: {
          method: 'did',
          didUrl: didUrl,
        },
      } satisfies CreateTokenStatusListOptions

      const result = await tokenStatusListService.createTokenStatusList(agentContext, options)

      expect(result).toBeDefined()
      expect(result.statusList).toBeTypeOf('string')
      expect(result.format).toStrictEqual('jwt')

      const jwsService = agentContext.dependencyManager.resolve(JwsService)

      const { header, payload } = Jwt.fromSerializedJwt(result.statusList as string)
      expect(header.kid).toStrictEqual(`#${parseDid(didUrl).fragment}`)
      expect(payload.iss).toStrictEqual(parseDid(didUrl).did)
      expect(payload.additionalClaims.status_list).toBeDefined()

      await expect(
        jwsService.verifyJws(agentContext, {
          jws: result.statusList as string,
          resolveJwsSigner: () => ({ method: 'did', didUrl, jwk: key }),
        })
      ).resolves.toBeTruthy()
    })
  })

  test('create token status list with invalid did', async () => {
    const options = {
      format: 'jwt',
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: {
        statusListLength: 16,
        bitsPerStatus: 1,
      },
      statusListUri: 'https://example.com/status/1',
      signer: {
        method: 'did',
        didUrl: 'did:invalid',
      },
    } satisfies CreateTokenStatusListOptions

    await expect(tokenStatusListService.createTokenStatusList(agentContext, options)).rejects.toThrow(
      "Error parsing did 'did:invalid'"
    )
  })

  test('create token status list with did in cwt format, not supported', async () => {
    const options = {
      format: 'cwt',
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: {
        statusListLength: 16,
        bitsPerStatus: 1,
      },
      statusListUri: 'https://example.com/status/1',
      signer: {
        method: 'did',
        didUrl: didUrl,
      },
    } satisfies CreateTokenStatusListOptions

    await expect(tokenStatusListService.createTokenStatusList(agentContext, options)).rejects.toThrow(
      'Unable to authenticate or sign the token status list'
    )
  })

  describe('updateTokenStatusList', () => {
    test('updates a CWT status list', async () => {
      // First create a CWT status list
      const createOptions: CreateTokenStatusListOptions = {
        format: 'cwt',
        alg: KnownJwaSignatureAlgorithms.ES256,
        statusList: {
          statusListLength: 16,
          bitsPerStatus: 1,
        },
        statusListUri: 'https://example.com/status/1',
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      }

      const { statusList } = await tokenStatusListService.createTokenStatusList(agentContext, createOptions)

      // Now update it
      const result = await tokenStatusListService.updateTokenStatusList(agentContext, {
        format: 'cwt',
        alg: KnownJwaSignatureAlgorithms.ES256,
        token: statusList as Uint8Array,
        status: { index: 3, status: StatusType.Invalid },
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      })

      expect(result).toBeDefined()
      expect(result.statusList).toBeInstanceOf(Uint8Array)

      // Verify the status was updated
      const cwt = StatusListCwt.fromToken(result.statusList as Uint8Array)
      expect(cwt.payload.statusList.getStatus(3)).toBe(1)
    })

    test('throws error when updating with invalid token type', async () => {
      const options = {
        token: 123 as unknown as Uint8Array,
        status: { index: 0, status: StatusType.Invalid },
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      }

      await expect(
        tokenStatusListService.updateTokenStatusList(agentContext, options as UpdateTokenStatusListOptions)
      ).rejects.toThrow(CredoError)
    })

    describe('JWT', () => {
      const createCertificateForKey = (publicJwk: PublicJwk, validForDays = 1) =>
        X509Service.createCertificate(agentContext, {
          authorityKey: publicJwk,
          validity: {
            notBefore: new Date(Date.now() - 24 * 60 * 60 * 1000),
            notAfter: new Date(Date.now() + validForDays * 24 * 60 * 60 * 1000),
          },
          issuer: 'C=DE',
        })

      const createJwtStatusList = async (
        signer: CreateTokenStatusListOptions['signer'],
        additionalPayload?: Record<string, unknown>
      ) => {
        const { statusList } = await tokenStatusListService.createTokenStatusList(agentContext, {
          format: 'jwt',
          alg: KnownJwaSignatureAlgorithms.ES256,
          statusList: { statusListLength: 16, bitsPerStatus: 1 },
          statusListUri: 'https://example.com/status/1',
          signer,
          additionalPayload,
        })
        return statusList as string
      }

      const updateJwtStatusList = async (token: string, signer: UpdateTokenStatusListOptions['signer']) => {
        const { statusList } = await tokenStatusListService.updateTokenStatusList(agentContext, {
          format: 'jwt',
          alg: KnownJwaSignatureAlgorithms.ES256,
          token,
          status: { index: 3, status: StatusType.Invalid },
          signer,
        })
        return statusList as string
      }

      const verifyWithCertificate = (jws: string, trustedCertificate: X509Certificate) =>
        agentContext.dependencyManager.resolve(JwsService).verifyJws(agentContext, {
          jws,
          allowedJwsSignerMethods: ['x5c'],
          trustedCertificates: [trustedCertificate],
        })

      const verifyWithDid = (jws: string) =>
        agentContext.dependencyManager.resolve(JwsService).verifyJws(agentContext, {
          jws,
          allowedJwsSignerMethods: ['did'],
          // Finds the key from `iss` and `kid`, like a verifier of the status list does
          resolveJwsSigner: async ({ protectedHeader, payload }) => {
            const signerDidUrl = getIssuerDidUrl(JsonEncoder.fromBase64Url(payload).iss, protectedHeader.kid)
            const { verificationMethod } = await resolveDidUrl(agentContext, signerDidUrl)
            return { method: 'did', didUrl: signerDidUrl, jwk: getPublicJwkFromVerificationMethod(verificationMethod) }
          },
        })

      test('uses the certificate of a new key', async () => {
        const newKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
        const newCertificate = await createCertificateForKey(PublicJwk.fromPublicJwk(newKey.publicJwk))

        const token = await createJwtStatusList({ method: 'x5c', x5c: [certificate] })
        const updated = await updateJwtStatusList(token, { method: 'x5c', x5c: [newCertificate] })

        expect(Jwt.fromSerializedJwt(updated).header.x5c).toStrictEqual([newCertificate.toString('base64')])
        expect(getListFromStatusListJWT(updated).getStatus(3)).toBe(StatusType.Invalid)
        await expect(verifyWithCertificate(updated, newCertificate)).resolves.toMatchObject({ isValid: true })
      })

      test('uses a renewed certificate of the same key', async () => {
        const renewedCertificate = await createCertificateForKey(key, 2)
        expect(renewedCertificate.toString('base64')).not.toStrictEqual(certificate.toString('base64'))

        const token = await createJwtStatusList({ method: 'x5c', x5c: [certificate] })
        const updated = await updateJwtStatusList(token, { method: 'x5c', x5c: [renewedCertificate] })

        expect(Jwt.fromSerializedJwt(updated).header.x5c).toStrictEqual([renewedCertificate.toString('base64')])
        await expect(verifyWithCertificate(updated, renewedCertificate)).resolves.toMatchObject({ isValid: true })
      })

      test('uses the kid and iss of a verification method of another did', async () => {
        const otherKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
        const otherPublicJwk = PublicJwk.fromPublicJwk(otherKey.publicJwk)
        const otherDidDocument = new DidKey(otherPublicJwk).didDocument
        const otherDidUrl = (otherDidDocument.verificationMethod ?? [])[0].id
        await agent.dids.import({
          did: otherDidDocument.id,
          didDocument: otherDidDocument,
          keys: [{ didDocumentRelativeKeyId: `#${parseDid(otherDidUrl).fragment}`, kmsKeyId: otherKey.keyId }],
        })

        const token = await createJwtStatusList({ method: 'did', didUrl })
        const updated = await updateJwtStatusList(token, { method: 'did', didUrl: otherDidUrl })

        const { header, payload } = Jwt.fromSerializedJwt(updated)
        expect(header.kid).toStrictEqual(`#${parseDid(otherDidUrl).fragment}`)
        expect(payload.iss).toStrictEqual(parseDid(otherDidUrl).did)
        await expect(verifyWithDid(updated)).resolves.toMatchObject({
          isValid: true,
          jwsSigners: [expect.objectContaining({ didUrl: otherDidUrl })],
        })
      })

      test('keeps the header and iss when updating with the same did signer', async () => {
        const token = await createJwtStatusList({ method: 'did', didUrl })
        const updated = await updateJwtStatusList(token, { method: 'did', didUrl })

        const previous = Jwt.fromSerializedJwt(token)
        const { header, payload } = Jwt.fromSerializedJwt(updated)
        expect(header).toStrictEqual(previous.header)
        expect(payload.iss).toStrictEqual(previous.payload.iss)
        expect(getListFromStatusListJWT(updated).getStatus(3)).toBe(StatusType.Invalid)
        await expect(verifyWithDid(updated)).resolves.toMatchObject({ isValid: true })
      })

      test('replaces the kid and iss of a did signer with the x5c of a certificate', async () => {
        const token = await createJwtStatusList({ method: 'did', didUrl })
        const updated = await updateJwtStatusList(token, { method: 'x5c', x5c: [certificate] })

        const { header, payload } = Jwt.fromSerializedJwt(updated)
        expect(header.x5c).toStrictEqual([certificate.toString('base64')])
        expect(header.kid).toBeUndefined()
        expect(payload.iss).toBeUndefined()
        await expect(verifyWithCertificate(updated, certificate)).resolves.toMatchObject({ isValid: true })
      })

      test('replaces the x5c of a certificate with the kid and iss of a did signer', async () => {
        const token = await createJwtStatusList({ method: 'x5c', x5c: [certificate] })
        const updated = await updateJwtStatusList(token, { method: 'did', didUrl })

        const { header, payload } = Jwt.fromSerializedJwt(updated)
        expect(header.x5c).toBeUndefined()
        expect(header.kid).toStrictEqual(`#${parseDid(didUrl).fragment}`)
        expect(payload.iss).toStrictEqual(parseDid(didUrl).did)
        await expect(verifyWithDid(updated)).resolves.toMatchObject({ isValid: true })
      })

      test('keeps the header and the other claims when updating with the same x5c signer', async () => {
        const token = await createJwtStatusList(
          { method: 'x5c', x5c: [certificate] },
          { iss: 'https://issuer.example', custom: 'value' }
        )
        const updated = await updateJwtStatusList(token, { method: 'x5c', x5c: [certificate] })

        const { header, payload } = Jwt.fromSerializedJwt(updated)
        expect(header).toStrictEqual(Jwt.fromSerializedJwt(token).header)
        expect(payload.iss).toStrictEqual('https://issuer.example')
        expect(payload.sub).toStrictEqual('https://example.com/status/1')
        expect(payload.additionalClaims.custom).toStrictEqual('value')
      })

      test('keeps a DID iss of a token signed with x5c', async () => {
        const token = await createJwtStatusList(
          { method: 'x5c', x5c: [certificate] },
          { iss: 'did:web:issuer.example' }
        )
        const updated = await updateJwtStatusList(token, { method: 'x5c', x5c: [certificate] })

        expect(Jwt.fromSerializedJwt(updated).payload.iss).toStrictEqual('did:web:issuer.example')
      })

      test('builds the header from the signer for a token not created by Credo', async () => {
        const created = Jwt.fromSerializedJwt(await createJwtStatusList({ method: 'x5c', x5c: [certificate] }))
        const otherToken = await agentContext.dependencyManager.resolve(JwsService).createJwsCompact(agentContext, {
          key,
          payload: created.payload,
          protectedHeaderOptions: { alg: 'ES256', typ: 'statuslist+jwt', jwk: key, kid: 'old', custom: 'value' },
        })
        const updated = await updateJwtStatusList(otherToken, { method: 'x5c', x5c: [certificate] })

        expect(Jwt.fromSerializedJwt(updated).header).toStrictEqual({
          alg: 'ES256',
          typ: 'statuslist+jwt',
          x5c: [certificate.toString('base64')],
        })
      })
    })
  })

  describe('batchUpdateTokenStatusList', () => {
    test('batch updates a CWT status list', async () => {
      // First create a CWT status list
      const createOptions: CreateTokenStatusListOptions = {
        format: 'cwt',
        alg: KnownJwaSignatureAlgorithms.ES256,
        statusList: {
          statusListLength: 24,
          bitsPerStatus: 1,
        },
        statusListUri: 'https://example.com/status/1',
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      }

      const { statusList } = await tokenStatusListService.createTokenStatusList(agentContext, createOptions)

      // Now update multiple
      const result = await tokenStatusListService.updateTokenStatusList(agentContext, {
        format: 'cwt',
        alg: KnownJwaSignatureAlgorithms.ES256,
        token: statusList as Uint8Array,
        status: [
          { index: 1, status: StatusType.Invalid },
          { index: 7, status: StatusType.Invalid },
          { index: 12, status: StatusType.Invalid },
        ],
        signer: {
          method: 'x5c',
          x5c: [certificate],
        },
      })

      expect(result).toBeDefined()
      expect(result.statusList).toBeInstanceOf(Uint8Array)

      // Verify the statuses were updated
      const cwt = StatusListCwt.fromToken(result.statusList as Uint8Array)
      expect(cwt.payload.statusList.getStatus(1)).toBe(1)
      expect(cwt.payload.statusList.getStatus(7)).toBe(1)
      expect(cwt.payload.statusList.getStatus(12)).toBe(1)
    })
  })

  describe('fetchTokenStatusList', () => {
    test('method exists and can be invoked', async () => {
      // Test that the method exists and has the correct signature
      expect(tokenStatusListService.fetchTokenStatusList).toBeDefined()
      expect(typeof tokenStatusListService.fetchTokenStatusList).toBe('function')
    })

    test('type inference works', async () => {
      const _cwtResult: Promise<{ format: 'cwt' }> = tokenStatusListService.fetchTokenStatusList(agentContext, {
        acceptedFormats: ['cwt'],
        uri: '',
      })
      await expect(_cwtResult).rejects.toThrow()

      const _jwtResult2: Promise<{ format: 'jwt' }> = tokenStatusListService.fetchTokenStatusList(agentContext, {
        acceptedFormats: ['jwt'],
        uri: '',
      })
      await expect(_jwtResult2).rejects.toThrow()

      // @ts-expect-error invalid type match
      const _jwtInvalidResult: Promise<{ format: 'cwt' }> = tokenStatusListService.fetchTokenStatusList(agentContext, {
        acceptedFormats: ['jwt'],
        uri: '',
      })
      await expect(_jwtInvalidResult).rejects.toThrow()

      const _jwtCwtValidResult: Promise<{ format: 'cwt' | 'jwt' }> = tokenStatusListService.fetchTokenStatusList(
        agentContext,
        {
          uri: '',
        }
      )
      await expect(_jwtCwtValidResult).rejects.toThrow()
    })
  })
})
