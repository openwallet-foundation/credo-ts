import type { X509Certificate } from '@credo-ts/core'
import { CredoError, X509ModuleConfig, X509Service } from '@credo-ts/core'
import { NativeAskar } from '@openwallet-foundation/askar-nodejs'
import { AskarKeyManagementService, AskarModuleConfig, transformPrivateKeyToPrivateJwk } from '../../../../askar/src'
import { AskarStoreManager } from '../../../../askar/src/AskarStoreManager'
import { NodeFileSystem } from '../../../../node/src/NodeFileSystem'
import { getAgentConfig, getAgentContext, getAskarStoreConfig } from '../../../tests/helpers'
import type { AgentContext } from '../../agent'
import { DidKey } from '../../modules/dids'
import {
  Ed25519PublicJwk,
  KeyManagementApi,
  KnownJwaSignatureAlgorithms,
  P256PublicJwk,
  PublicJwk,
} from '../../modules/kms'
import { JsonEncoder, TypedArrayEncoder } from '../../utils'
import { JwsService } from '../JwsService'
import * as didJwsz6Mkf from './__fixtures__/didJwsz6Mkf'
import * as didJwsz6Mkv from './__fixtures__/didJwsz6Mkv'
import * as didJwszDnaey from './__fixtures__/didJwszDnaey'

// NOTE: we use askar for the KMS in this test since the signatures with the
// node KMS are different, but it does correctly verify. It's probably something
// to do with the encoding of the signature?

describe('JwsService', () => {
  let agentContext: AgentContext
  let jwsService: JwsService
  let didJwsz6MkfKey: PublicJwk<Ed25519PublicJwk>
  let didJwsz6MkfCertificate: X509Certificate
  let didJwsz6MkvKey: PublicJwk<Ed25519PublicJwk>
  let didJwsz6MkvCertificate: X509Certificate
  let didJwszDnaeyKey: PublicJwk<P256PublicJwk>

  beforeAll(async () => {
    const askarModuleConfig = new AskarModuleConfig({
      askar: NativeAskar,
      store: getAskarStoreConfig('JwsService'),
    })
    agentContext = getAgentContext({
      registerInstances: [
        [X509ModuleConfig, new X509ModuleConfig()],

        [AskarModuleConfig, askarModuleConfig],
        [AskarStoreManager, new AskarStoreManager(new NodeFileSystem(), askarModuleConfig)],
      ],
      kmsBackends: [new AskarKeyManagementService()],
      agentConfig: getAgentConfig('JwsService'),
    })
    const kms = agentContext.resolve(KeyManagementApi)

    jwsService = new JwsService()

    didJwsz6MkfKey = PublicJwk.fromPublicJwk(
      (
        await kms.importKey({
          privateJwk: transformPrivateKeyToPrivateJwk({
            privateKey: TypedArrayEncoder.fromUtf8String(didJwsz6Mkf.SEED),
            type: {
              kty: 'OKP',
              crv: 'Ed25519',
            },
          }).privateJwk,
        })
      ).publicJwk
    )

    didJwsz6MkfCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: didJwsz6MkfKey,
      issuer: {
        countryName: 'NL',
      },
    })

    didJwsz6MkvKey = PublicJwk.fromPublicJwk(
      (
        await kms.importKey({
          privateJwk: transformPrivateKeyToPrivateJwk({
            privateKey: TypedArrayEncoder.fromUtf8String(didJwsz6Mkv.SEED),
            type: {
              kty: 'OKP',
              crv: 'Ed25519',
            },
          }).privateJwk,
        })
      ).publicJwk
    )

    didJwsz6MkvCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: didJwsz6MkvKey,
      issuer: {
        countryName: 'NL',
      },
    })

    didJwszDnaeyKey = PublicJwk.fromPublicJwk(
      (
        await kms.importKey({
          privateJwk: transformPrivateKeyToPrivateJwk({
            privateKey: TypedArrayEncoder.fromUtf8String(didJwszDnaey.SEED),
            type: {
              kty: 'EC',
              crv: 'P-256',
            },
          }).privateJwk,
        })
      ).publicJwk
    )
  })

  it('creates a jws for the payload using Ed25519 key', async () => {
    const payload = JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON)
    const kid = new DidKey(didJwsz6MkfKey).did

    const jws = await jwsService.createJws(agentContext, {
      payload,
      key: { keyId: didJwsz6MkfKey.keyId },
      header: { kid },
      protectedHeaderOptions: {
        alg: KnownJwaSignatureAlgorithms.EdDSA,
        jwk: didJwsz6MkfKey.toJson({ includeKid: false }),
      },
    })

    expect(jws).toEqual(didJwsz6Mkf.JWS_JSON)
  })

  it('creates and verify a jws using ES256 alg and P-256 kty', async () => {
    const payload = JsonEncoder.toUint8Array(didJwszDnaey.DATA_JSON)
    const kid = new DidKey(didJwszDnaeyKey).did

    const jws = await jwsService.createJws(agentContext, {
      payload,
      key: { keyId: didJwszDnaeyKey.keyId },
      header: { kid },
      protectedHeaderOptions: {
        alg: KnownJwaSignatureAlgorithms.ES256,
        jwk: didJwszDnaeyKey.toJson({ includeKid: false }),
      },
    })

    expect(jws).toEqual(didJwszDnaey.JWS_JSON)
  })

  it('creates a compact jws', async () => {
    const payload = JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON)

    const jws = await jwsService.createJwsCompact(agentContext, {
      payload,
      key: { keyId: didJwsz6MkfKey.keyId },
      protectedHeaderOptions: {
        alg: KnownJwaSignatureAlgorithms.EdDSA,
        jwk: didJwsz6MkfKey.toJson({ includeKid: false }),
      },
    })

    expect(jws).toEqual(
      `${didJwsz6Mkf.JWS_JSON.protected}.${TypedArrayEncoder.toBase64Url(payload)}.${didJwsz6Mkf.JWS_JSON.signature}`
    )
  })

  it('throws an error when creating a jws with crit or b64', async () => {
    await expect(
      jwsService.createJwsCompact(agentContext, {
        payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
        key: { keyId: didJwsz6MkfKey.keyId },
        protectedHeaderOptions: { alg: KnownJwaSignatureAlgorithms.EdDSA, b64: false, crit: ['b64'] },
      })
    ).rejects.toThrow("JWS protected header parameters 'crit' and 'b64' are not supported.")
  })

  it('allows both x5c/jwk and kid (no did) to be present', async () => {
    const payload = JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON)

    const signed1 = await jwsService.createJwsCompact(agentContext, {
      payload,
      key: { keyId: didJwsz6MkfKey.keyId },
      protectedHeaderOptions: {
        alg: KnownJwaSignatureAlgorithms.EdDSA,
        jwk: didJwsz6MkfKey,
        kid: 'something',
      },
    })
    const { isValid: isValid1 } = await jwsService.verifyJws(agentContext, {
      jws: signed1,
      allowedJwsSignerMethods: ['jwk'],
    })
    expect(isValid1).toEqual(true)

    const signed2 = await jwsService.createJwsCompact(agentContext, {
      payload,
      key: { keyId: didJwsz6MkfKey.keyId },
      protectedHeaderOptions: {
        alg: KnownJwaSignatureAlgorithms.EdDSA,
        x5c: [didJwsz6MkfCertificate.toString('base64url')],
        kid: 'something',
      },
    })

    const { isValid: isValid2 } = await jwsService.verifyJws(agentContext, {
      jws: signed2,
      allowedJwsSignerMethods: ['x5c'],
    })
    expect(isValid2).toEqual(true)
  })

  describe('key reads when signing', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it.each([
      { header: 'jwk', protectedHeaderOptions: { alg: KnownJwaSignatureAlgorithms.EdDSA, jwk: didJwsz6MkfKey } },
      { header: 'kid', protectedHeaderOptions: { alg: KnownJwaSignatureAlgorithms.EdDSA, kid: 'something' } },
    ])('does not read the public key with a $header header', async ({ protectedHeaderOptions }) => {
      const getPublicKey = vi.spyOn(AskarKeyManagementService.prototype, 'getPublicKey')

      await jwsService.createJwsCompact(agentContext, {
        payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
        key: { keyId: didJwsz6MkfKey.keyId },
        protectedHeaderOptions,
      })

      expect(getPublicKey).not.toHaveBeenCalled()
    })

    it('throws before signing when the alg does not fit the header jwk', async () => {
      const sign = vi.spyOn(AskarKeyManagementService.prototype, 'sign')

      await expect(
        jwsService.createJwsCompact(agentContext, {
          payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
          key: { keyId: didJwsz6MkfKey.keyId },
          protectedHeaderOptions: { alg: KnownJwaSignatureAlgorithms.ES256, jwk: didJwsz6MkfKey },
        })
      ).rejects.toThrow(`OKP key with crv 'Ed25519' cannot be used with algorithm 'ES256'`)
      expect(sign).not.toHaveBeenCalled()
    })

    it('throws after signing when the header jwk does not match the key', async () => {
      await expect(
        jwsService.createJwsCompact(agentContext, {
          payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
          key: { keyId: didJwsz6MkfKey.keyId },
          protectedHeaderOptions: { alg: KnownJwaSignatureAlgorithms.EdDSA, jwk: didJwsz6MkvKey },
        })
      ).rejects.toThrow(`Key with key id '${didJwsz6MkfKey.keyId}' does not match the expected`)
    })

    it('throws after signing when the header x5c does not match the key', async () => {
      await expect(
        jwsService.createJwsCompact(agentContext, {
          payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
          key: { keyId: didJwsz6MkfKey.keyId },
          protectedHeaderOptions: {
            alg: KnownJwaSignatureAlgorithms.EdDSA,
            x5c: [didJwsz6MkvCertificate.toString('base64url')],
          },
        })
      ).rejects.toThrow(`Key with key id '${didJwsz6MkfKey.keyId}' does not match the expected`)
    })

    it('throws before signing when the header jwk and x5c do not match', async () => {
      const sign = vi.spyOn(KeyManagementApi.prototype, 'sign')

      await expect(
        jwsService.createJwsCompact(agentContext, {
          payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
          key: { keyId: didJwsz6MkfKey.keyId },
          protectedHeaderOptions: {
            alg: KnownJwaSignatureAlgorithms.EdDSA,
            jwk: didJwsz6MkfKey,
            x5c: [didJwsz6MkvCertificate.toString('base64url')],
          },
        })
      ).rejects.toThrow('Protected header x5c or jwk does not match the signing key.')
      expect(sign).not.toHaveBeenCalled()
    })
  })

  describe('verifyJws', () => {
    it('returns true if the jws signature matches the payload', async () => {
      const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
        jws: didJwsz6Mkf.JWS_JSON,
        allowedJwsSignerMethods: ['did'],
        jwsSigner: {
          didUrl: `did:key:${didJwsz6MkfKey.fingerprint}#${didJwsz6MkfKey.fingerprint}`,
          jwk: didJwsz6MkfKey,
          method: 'did',
        },
      })

      expect(isValid).toBe(true)
      expect(jwsSigners).toEqual([
        {
          method: 'did',
          didUrl: `did:key:${didJwsz6MkfKey.fingerprint}#${didJwsz6MkfKey.fingerprint}`,
          jwk: didJwsz6MkfKey,
        },
      ])
    })

    it('verifies a compact JWS', async () => {
      const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
        jws: `${didJwsz6Mkf.JWS_JSON.protected}.${didJwsz6Mkf.JWS_JSON.payload}.${didJwsz6Mkf.JWS_JSON.signature}`,
        allowedJwsSignerMethods: ['did'],
        jwsSigner: {
          didUrl: `did:key:${didJwsz6MkfKey.fingerprint}#${didJwsz6MkfKey.fingerprint}`,
          jwk: didJwsz6MkfKey,
          method: 'did',
        },
      })

      expect(isValid).toBe(true)
      expect(jwsSigners).toEqual([
        {
          method: 'did',
          didUrl: `did:key:${didJwsz6MkfKey.fingerprint}#${didJwsz6MkfKey.fingerprint}`,
          jwk: didJwsz6MkfKey,
        },
      ])
    })

    it('returns all keys that signed the jws', async () => {
      const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
        jws: { signatures: [didJwsz6Mkf.JWS_JSON, didJwsz6Mkv.JWS_JSON], payload: didJwsz6Mkf.JWS_JSON.payload },
        allowedJwsSignerMethods: ['did'],
        resolveJwsSigner: ({ jws }) => {
          if (jws.header.kid === `did:key:${didJwsz6MkfKey.fingerprint}`) {
            return {
              method: 'did',
              jwk: didJwsz6MkfKey,
              didUrl: `did:key:${didJwsz6MkfKey.fingerprint}#${didJwsz6MkfKey.fingerprint}`,
            }
          }

          if (jws.header.kid === `did:key:${didJwsz6MkvKey.fingerprint}`) {
            return {
              method: 'did',
              jwk: didJwsz6MkvKey,
              didUrl: `did:key:${didJwsz6MkvKey.fingerprint}#${didJwsz6MkvKey.fingerprint}`,
            }
          }

          throw new CredoError('unexpected request')
        },
      })

      expect(isValid).toBe(true)
      expect(jwsSigners).toEqual([
        {
          method: 'did',
          didUrl: `did:key:${didJwsz6MkfKey.fingerprint}#${didJwsz6MkfKey.fingerprint}`,
          jwk: didJwsz6MkfKey,
        },
        {
          method: 'did',
          didUrl: `did:key:${didJwsz6MkvKey.fingerprint}#${didJwsz6MkvKey.fingerprint}`,
          jwk: didJwsz6MkvKey,
        },
      ])
    })

    it('returns false if the jws signature does not match the payload', async () => {
      const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
        jws: {
          ...didJwsz6Mkf.JWS_JSON,
          payload: JsonEncoder.toBase64Url({ ...didJwsz6Mkf, did: 'another_did' }),
        },
        allowedJwsSignerMethods: ['jwk'],
      })

      expect(isValid).toBe(false)
      expect(jwsSigners).toMatchObject([])
    })

    it.each([{ crit: ['exp'] }, { b64: false, crit: ['b64'] }, { b64: true }])(
      'throws an error if the protected header contains %o',
      async (header) => {
        const protectedHeader = JsonEncoder.toBase64Url({
          ...JsonEncoder.fromBase64Url(didJwsz6Mkf.JWS_JSON.protected),
          ...header,
        })

        await expect(
          jwsService.verifyJws(agentContext, {
            jws: { ...didJwsz6Mkf.JWS_JSON, protected: protectedHeader },
            allowedJwsSignerMethods: ['jwk'],
          })
        ).rejects.toThrow("JWS protected header parameters 'crit' and 'b64' are not supported.")
      }
    )

    it('throws an error if the jws signatures array does not contain a JWS', async () => {
      await expect(
        jwsService.verifyJws(agentContext, {
          jws: { signatures: [], payload: '' },
          allowedJwsSignerMethods: ['jwk'],
        })
      ).rejects.toThrow('Unable to verify JWS, no signatures present in JWS.')
    })

    it('throws an error if provided jws signer is of different method than allowed jws signer', async () => {
      await expect(
        jwsService.verifyJws(agentContext, {
          allowedJwsSignerMethods: ['x5c'],
          jws: { signatures: [], payload: '' },
          jwsSigner: {
            method: 'jwk',
            jwk: didJwsz6MkfKey,
          },
        })
      ).rejects.toThrow("jwsSigner provided with method 'jwk', but allowed jws signer methods are x5c.")
    })

    it('throws an error if provided jws signer does not match the signer of the jws', async () => {
      const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
        jws: didJwsz6Mkf.JWS_JSON,
        allowedJwsSignerMethods: ['jwk'],
        jwsSigner: {
          method: 'jwk',
          jwk: didJwsz6MkvKey,
        },
      })

      expect(isValid).toBe(false)
      expect(jwsSigners).toEqual([])
    })

    it('verifies an x5c jws with the key of the leaf certificate, without checking the chain', async () => {
      const signed = await jwsService.createJwsCompact(agentContext, {
        payload: JsonEncoder.toUint8Array(didJwsz6Mkf.DATA_JSON),
        key: { keyId: didJwsz6MkfKey.keyId },
        protectedHeaderOptions: {
          alg: KnownJwaSignatureAlgorithms.EdDSA,
          x5c: [didJwsz6MkfCertificate.toString('base64url')],
        },
      })

      const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
        jws: signed,
        allowedJwsSignerMethods: ['x5c'],
      })
      expect(isValid).toEqual(true)
      expect(jwsSigners).toHaveLength(1)
      expect(jwsSigners[0].method).toEqual('x5c')
      expect(jwsSigners[0].jwk.equals(didJwsz6MkfKey)).toBe(true)

      // Invalid cert
      await expect(
        jwsService.verifyJws(agentContext, {
          jws: signed,
          allowedJwsSignerMethods: ['x5c'],
          jwsSigner: {
            method: 'x5c',
            x5c: ['invalid'],
            jwk: didJwsz6MkfKey,
          },
        })
      ).rejects.toThrow('End of input reached before message was fully decoded')

      // Provided jwk is not the key of the leaf certificate
      await expect(
        jwsService.verifyJws(agentContext, {
          jws: signed,
          allowedJwsSignerMethods: ['x5c'],
          jwsSigner: {
            method: 'x5c',
            x5c: [didJwsz6MkvCertificate.toString('base64url')],
            jwk: didJwsz6MkfKey,
          },
        })
      ).rejects.toThrow('jwk of the jws signer does not match the leaf certificate in x5c.')
    })
  })
})
