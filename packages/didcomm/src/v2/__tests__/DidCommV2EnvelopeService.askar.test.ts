import {
  DidDocument,
  type DidRepository,
  DidResolverService,
  DidsApi,
  DidsModuleConfig,
  InjectionSymbols,
  JsonEncoder,
  Kms,
  TypedArrayEncoder,
  VerificationMethod,
} from '@credo-ts/core'
import { askar } from '@openwallet-foundation/askar-nodejs'

import { AskarModuleConfig, AskarMultiWalletDatabaseScheme } from '../../../../askar/src/AskarModuleConfig'
import { AskarKeyManagementService } from '../../../../askar/src/kms/AskarKeyManagementService'
import { getAgentConfig, getAgentContext } from '../../../../core/tests/helpers'
import testLogger from '../../../../core/tests/logger'
import { NodeInMemoryKeyManagementStorage } from '../../../../node/src/kms/NodeInMemoryKeyManagementStorage'
import { NodeKeyManagementService } from '../../../../node/src/kms/NodeKeyManagementService'
import { NodeFileSystem } from '../../../../node/src/NodeFileSystem'

import { isDidCommV2EncryptedMessage } from '../../util/didcommVersion'
import { computeApu, computeApv } from '../apuApv'
import { DidCommV2EnvelopeService } from '../DidCommV2EnvelopeService'
import { DidCommV2KeyResolver } from '../resolveV2Keys'
import type {
  DidCommV2AnoncryptContentEncryptionAlgorithm,
  DidCommV2AuthcryptContentEncryptionAlgorithm,
  DidCommV2EncryptedMessage,
  DidCommV2KeyAgreementJwk,
  DidCommV2PlaintextMessage,
} from '../types'

describe('DidCommV2EnvelopeService (Askar round-trip)', () => {
  const agentContext = getAgentContext({
    contextCorrelationId: 'v2-envelope-askar-roundtrip',
    agentConfig: getAgentConfig('V2EnvelopeAskarRoundTrip'),
    kmsBackends: [new AskarKeyManagementService()],
    registerInstances: [
      [InjectionSymbols.Logger, testLogger],
      [InjectionSymbols.FileSystem, new NodeFileSystem()],
      [
        AskarModuleConfig,
        new AskarModuleConfig({
          multiWalletDatabaseScheme: AskarMultiWalletDatabaseScheme.ProfilePerWallet,
          askar,
          store: {
            id: 'v2-envelope-askar-roundtrip',
            key: 'CwNJroKHTSSj3XvE7ZAnuKiTn2C4QkFvxEqfm5rzhNrb',
            keyDerivationMethod: 'raw',
            database: { type: 'sqlite', config: { inMemory: true } },
          },
        }),
      ],
    ],
  })

  let envelopeService: DidCommV2EnvelopeService
  let senderKey: Kms.PublicJwk<Kms.X25519PublicJwk>
  let recipientKey: Kms.PublicJwk<Kms.X25519PublicJwk>
  const senderKid = 'did:example:alice#key-x25519-1'
  const recipientKid = 'did:example:bob#key-x25519-1'

  beforeAll(async () => {
    agentContext.dependencyManager.registerSingleton(DidCommV2EnvelopeService)
    envelopeService = agentContext.dependencyManager.resolve(DidCommV2EnvelopeService)

    const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
    const sender = await kms.createKey({ type: { kty: 'OKP', crv: 'X25519' } })
    const recipient = await kms.createKey({ type: { kty: 'OKP', crv: 'X25519' } })

    senderKey = Kms.PublicJwk.fromPublicJwk(sender.publicJwk) as Kms.PublicJwk<Kms.X25519PublicJwk>
    senderKey.keyId = sender.keyId
    recipientKey = Kms.PublicJwk.fromPublicJwk(recipient.publicJwk) as Kms.PublicJwk<Kms.X25519PublicJwk>
    recipientKey.keyId = recipient.keyId
  })

  const plaintext: DidCommV2PlaintextMessage = {
    id: 'roundtrip-1',
    type: 'https://didcomm.org/trust-ping/1.0/ping',
    from: 'did:example:alice',
    to: ['did:example:bob'],
    body: { response_requested: true },
  }

  describe('authcrypt', () => {
    it.each<DidCommV2AuthcryptContentEncryptionAlgorithm>(['A256CBC-HS512'])(
      'round-trips with %s content encryption',
      async (enc) => {
        const encrypted = await envelopeService.pack(agentContext, plaintext, {
          senderKey,
          senderKeySkid: senderKid,
          recipients: [{ key: recipientKey, kid: recipientKid }],
          contentEncryptionAlgorithm: enc,
        })

        expect(encrypted.recipients).toHaveLength(1)
        expect(encrypted.recipients[0].header.kid).toBe(recipientKid)

        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson).toMatchObject({
          typ: 'application/didcomm-encrypted+json',
          alg: 'ECDH-1PU+A256KW',
          enc,
          skid: senderKid,
          epk: { kty: 'OKP', crv: 'X25519', x: expect.any(String) },
        })
        expect(protectedJson.apu).toBe(TypedArrayEncoder.toBase64Url(computeApu(senderKid)))
        expect(protectedJson.apv).toBe(TypedArrayEncoder.toBase64Url(computeApv([recipientKid])))

        const { plaintext: decrypted, senderKey: resolvedSender } = await envelopeService.unpack(
          agentContext,
          encrypted,
          {
            recipientKey: recipientKey as Kms.PublicJwk<Kms.X25519PublicJwk> & { keyId: string },
            matchedKid: recipientKid,
            resolveSenderKey: async (skid) => (skid === senderKid ? senderKey : null),
          }
        )

        expect(decrypted).toEqual(plaintext)
        expect(resolvedSender).not.toBeNull()
      }
    )
  })

  describe('anoncrypt', () => {
    it.each<DidCommV2AnoncryptContentEncryptionAlgorithm>(['A256CBC-HS512', 'A256GCM', 'XC20P'])(
      'round-trips with %s content encryption',
      async (enc) => {
        const encrypted = await envelopeService.packAnoncrypt(agentContext, plaintext, {
          recipients: [{ key: recipientKey, kid: recipientKid }],
          contentEncryptionAlgorithm: enc,
        })

        expect(encrypted.recipients).toHaveLength(1)
        expect(encrypted.recipients[0].header.kid).toBe(recipientKid)

        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson).toMatchObject({
          typ: 'application/didcomm-encrypted+json',
          alg: 'ECDH-ES+A256KW',
          enc,
          epk: { kty: 'OKP', crv: 'X25519', x: expect.any(String) },
        })
        expect(protectedJson.skid).toBeUndefined()
        expect(protectedJson.apu).toBeUndefined()
        expect(protectedJson.apv).toBe(TypedArrayEncoder.toBase64Url(computeApv([recipientKid])))

        const { plaintext: decrypted, senderKey: resolvedSender } = await envelopeService.unpack(
          agentContext,
          encrypted,
          {
            recipientKey: recipientKey as Kms.PublicJwk<Kms.X25519PublicJwk> & { keyId: string },
            matchedKid: recipientKid,
            resolveSenderKey: async () => null,
          }
        )

        expect(decrypted).toEqual(plaintext)
        expect(resolvedSender).toBeNull()
      }
    )
  })

  describe('encrypted typ', () => {
    // Mirrors packAnoncrypt with a caller-chosen typ, because the protected header is bound into the ciphertext.
    async function packAnoncryptWithTyp(typ: string | undefined): Promise<DidCommV2EncryptedMessage> {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const apv = computeApv([recipientKid])
      let protectedHeader: string | undefined
      const { encrypted, iv, tag, encryptedKeys } = await kms.encrypt({
        key: {
          keyAgreement: {
            algorithm: 'ECDH-ES+A256KW',
            recipients: [{ externalPublicJwk: recipientKey.toJson() as Kms.KmsJwkPublicEcdh }],
            apv,
          },
        },
        encryption: {
          algorithm: 'A256CBC-HS512',
          aad: ({ ephemeralPublicJwk }) => {
            protectedHeader = JsonEncoder.toBase64Url({
              typ,
              alg: 'ECDH-ES+A256KW',
              enc: 'A256CBC-HS512',
              apv: TypedArrayEncoder.toBase64Url(apv),
              epk: ephemeralPublicJwk,
            })
            return TypedArrayEncoder.fromUtf8String(protectedHeader)
          },
        },
        data: JsonEncoder.toUint8Array(plaintext),
      })
      if (!protectedHeader) throw new Error('Expected the KMS to call the aad callback')

      return {
        protected: protectedHeader,
        recipients: [
          {
            header: { kid: recipientKid },
            encrypted_key: TypedArrayEncoder.toBase64Url(encryptedKeys?.[0].encrypted as Uint8Array),
          },
        ],
        iv: TypedArrayEncoder.toBase64Url(iv as Uint8Array),
        ciphertext: TypedArrayEncoder.toBase64Url(encrypted),
        tag: TypedArrayEncoder.toBase64Url(tag as Uint8Array),
      }
    }

    it.each([undefined, 'didcomm-encrypted+json', 'application/didcomm+encrypted'])(
      'detects and unpacks an envelope with typ %s',
      async (typ) => {
        const encrypted = await packAnoncryptWithTyp(typ)

        expect(isDidCommV2EncryptedMessage(encrypted)).toBe(true)
        const { plaintext: decrypted } = await envelopeService.unpack(agentContext, encrypted, {
          recipientKey: recipientKey as Kms.PublicJwk<Kms.X25519PublicJwk> & { keyId: string },
          matchedKid: recipientKid,
          resolveSenderKey: async () => null,
        })
        expect(decrypted).toEqual(plaintext)
      }
    )
  })

  describe('P-256 keyAgreement', () => {
    let p256SenderKey: Kms.PublicJwk<Kms.P256PublicJwk>
    let p256RecipientKey: Kms.PublicJwk<Kms.P256PublicJwk>
    const p256SenderKid = 'did:example:alice#key-p256-1'
    const p256RecipientKid = 'did:example:bob#key-p256-1'

    beforeAll(async () => {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const sender = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
      const recipient = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })

      p256SenderKey = Kms.PublicJwk.fromPublicJwk(sender.publicJwk) as Kms.PublicJwk<Kms.P256PublicJwk>
      p256SenderKey.keyId = sender.keyId
      p256RecipientKey = Kms.PublicJwk.fromPublicJwk(recipient.publicJwk) as Kms.PublicJwk<Kms.P256PublicJwk>
      p256RecipientKey.keyId = recipient.keyId
    })

    it.each<DidCommV2AuthcryptContentEncryptionAlgorithm>(['A256CBC-HS512'])(
      'authcrypt round-trips with %s content encryption',
      async (enc) => {
        const encrypted = await envelopeService.pack(agentContext, plaintext, {
          senderKey: p256SenderKey,
          senderKeySkid: p256SenderKid,
          recipients: [{ key: p256RecipientKey, kid: p256RecipientKid }],
          contentEncryptionAlgorithm: enc,
        })

        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson).toMatchObject({
          alg: 'ECDH-1PU+A256KW',
          enc,
          skid: p256SenderKid,
          epk: { kty: 'EC', crv: 'P-256', x: expect.any(String), y: expect.any(String) },
        })
        expect(protectedJson.apu).toBe(TypedArrayEncoder.toBase64Url(computeApu(p256SenderKid)))
        expect(protectedJson.apv).toBe(TypedArrayEncoder.toBase64Url(computeApv([p256RecipientKid])))

        const { plaintext: decrypted, senderKey: resolvedSender } = await envelopeService.unpack(
          agentContext,
          encrypted,
          {
            recipientKey: p256RecipientKey as Kms.PublicJwk<Kms.P256PublicJwk> & { keyId: string },
            matchedKid: p256RecipientKid,
            resolveSenderKey: async (skid) => (skid === p256SenderKid ? p256SenderKey : null),
          }
        )

        expect(decrypted).toEqual(plaintext)
        expect(resolvedSender).not.toBeNull()
      }
    )

    it.each<DidCommV2AnoncryptContentEncryptionAlgorithm>(['A256CBC-HS512', 'A256GCM'])(
      'anoncrypt round-trips with %s content encryption',
      async (enc) => {
        const encrypted = await envelopeService.packAnoncrypt(agentContext, plaintext, {
          recipients: [{ key: p256RecipientKey, kid: p256RecipientKid }],
          contentEncryptionAlgorithm: enc,
        })

        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson).toMatchObject({
          alg: 'ECDH-ES+A256KW',
          enc,
          epk: { kty: 'EC', crv: 'P-256', x: expect.any(String), y: expect.any(String) },
        })
        expect(protectedJson.skid).toBeUndefined()
        expect(protectedJson.apu).toBeUndefined()
        expect(protectedJson.apv).toBe(TypedArrayEncoder.toBase64Url(computeApv([p256RecipientKid])))

        const { plaintext: decrypted, senderKey: resolvedSender } = await envelopeService.unpack(
          agentContext,
          encrypted,
          {
            recipientKey: p256RecipientKey as Kms.PublicJwk<Kms.P256PublicJwk> & { keyId: string },
            matchedKid: p256RecipientKid,
            resolveSenderKey: async () => null,
          }
        )

        expect(decrypted).toEqual(plaintext)
        expect(resolvedSender).toBeNull()
      }
    )
  })

  describe('P-384 keyAgreement', () => {
    let p384SenderKey: Kms.PublicJwk<Kms.P384PublicJwk>
    let p384RecipientKey: Kms.PublicJwk<Kms.P384PublicJwk>
    const p384SenderKid = 'did:example:alice#key-p384-1'
    const p384RecipientKid = 'did:example:bob#key-p384-1'

    beforeAll(async () => {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const sender = await kms.createKey({ type: { kty: 'EC', crv: 'P-384' } })
      const recipient = await kms.createKey({ type: { kty: 'EC', crv: 'P-384' } })

      p384SenderKey = Kms.PublicJwk.fromPublicJwk(sender.publicJwk) as Kms.PublicJwk<Kms.P384PublicJwk>
      p384SenderKey.keyId = sender.keyId
      p384RecipientKey = Kms.PublicJwk.fromPublicJwk(recipient.publicJwk) as Kms.PublicJwk<Kms.P384PublicJwk>
      p384RecipientKey.keyId = recipient.keyId
    })

    it.each<DidCommV2AuthcryptContentEncryptionAlgorithm>(['A256CBC-HS512'])(
      'authcrypt round-trips with %s content encryption',
      async (enc) => {
        const encrypted = await envelopeService.pack(agentContext, plaintext, {
          senderKey: p384SenderKey,
          senderKeySkid: p384SenderKid,
          recipients: [{ key: p384RecipientKey, kid: p384RecipientKid }],
          contentEncryptionAlgorithm: enc,
        })

        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson).toMatchObject({
          alg: 'ECDH-1PU+A256KW',
          enc,
          skid: p384SenderKid,
          epk: { kty: 'EC', crv: 'P-384', x: expect.any(String), y: expect.any(String) },
        })

        const { plaintext: decrypted, senderKey: resolvedSender } = await envelopeService.unpack(
          agentContext,
          encrypted,
          {
            recipientKey: p384RecipientKey as Kms.PublicJwk<Kms.P384PublicJwk> & { keyId: string },
            matchedKid: p384RecipientKid,
            resolveSenderKey: async (skid) => (skid === p384SenderKid ? p384SenderKey : null),
          }
        )

        expect(decrypted).toEqual(plaintext)
        expect(resolvedSender).not.toBeNull()
      }
    )

    it.each<DidCommV2AnoncryptContentEncryptionAlgorithm>(['A256CBC-HS512', 'A256GCM'])(
      'anoncrypt round-trips with %s content encryption',
      async (enc) => {
        const encrypted = await envelopeService.packAnoncrypt(agentContext, plaintext, {
          recipients: [{ key: p384RecipientKey, kid: p384RecipientKid }],
          contentEncryptionAlgorithm: enc,
        })

        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson).toMatchObject({
          alg: 'ECDH-ES+A256KW',
          enc,
          epk: { kty: 'EC', crv: 'P-384', x: expect.any(String), y: expect.any(String) },
        })

        const { plaintext: decrypted, senderKey: resolvedSender } = await envelopeService.unpack(
          agentContext,
          encrypted,
          {
            recipientKey: p384RecipientKey as Kms.PublicJwk<Kms.P384PublicJwk> & { keyId: string },
            matchedKid: p384RecipientKid,
            resolveSenderKey: async () => null,
          }
        )

        expect(decrypted).toEqual(plaintext)
        expect(resolvedSender).toBeNull()
      }
    )
  })

  describe('multiple recipients', () => {
    const kids = ['did:example:bob#key-1', 'did:example:bob#key-2']

    afterEach(() => {
      vi.restoreAllMocks()
    })

    async function createKeys(type: Kms.KmsCreateKeyTypeEc | Kms.KmsCreateKeyTypeOkp): Promise<{
      sender: DidCommV2KeyAgreementJwk
      recipients: Array<DidCommV2KeyAgreementJwk & { keyId: string }>
    }> {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const [sender, ...recipients] = await Promise.all(
        [1, 2, 3].map(async () => {
          const { keyId, publicJwk } = await kms.createKey({ type })
          const jwk = Kms.PublicJwk.fromPublicJwk(publicJwk) as DidCommV2KeyAgreementJwk
          jwk.keyId = keyId
          return jwk as DidCommV2KeyAgreementJwk & { keyId: string }
        })
      )
      return { sender, recipients }
    }

    it('authcrypts and anoncrypts once for two X25519 recipients', async () => {
      const { sender, recipients } = await createKeys({ kty: 'OKP', crv: 'X25519' })
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const storageCalls = [vi.spyOn(kms, 'createKey'), vi.spyOn(kms, 'importKey'), vi.spyOn(kms, 'deleteKey')]
      const envelopeRecipients = recipients.map((key, index) => ({ key, kid: kids[index] }))

      const encryptedMessages = [
        await envelopeService.pack(agentContext, plaintext, {
          senderKey: sender,
          senderKeySkid: senderKid,
          recipients: envelopeRecipients,
        }),
        await envelopeService.packAnoncrypt(agentContext, plaintext, { recipients: envelopeRecipients }),
      ]

      for (const spy of storageCalls) expect(spy).not.toHaveBeenCalled()
      for (const encrypted of encryptedMessages) {
        const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
        expect(protectedJson.epk).toMatchObject({ kty: 'OKP', crv: 'X25519' })
        expect(protectedJson.apv).toBe(TypedArrayEncoder.toBase64Url(computeApv(kids)))
        expect(encrypted.recipients.map(({ header }) => header.kid)).toEqual(kids)

        for (const [index, recipientKey] of recipients.entries()) {
          const { plaintext: decrypted } = await envelopeService.unpack(agentContext, encrypted, {
            recipientKey,
            matchedKid: kids[index],
            resolveSenderKey: async () => sender,
          })
          expect(decrypted).toEqual(plaintext)
        }
      }
    })

    it('rejects recipients on different curves', async () => {
      const x25519 = await createKeys({ kty: 'OKP', crv: 'X25519' })
      const p256 = await createKeys({ kty: 'EC', crv: 'P-256' })
      const recipients = [
        { key: x25519.recipients[0], kid: kids[0] },
        { key: p256.recipients[0], kid: kids[1] },
      ]

      await expect(
        envelopeService.pack(agentContext, plaintext, {
          senderKey: x25519.sender,
          senderKeySkid: senderKid,
          recipients,
        })
      ).rejects.toThrow('DIDComm v2 pack requires all recipient keys on the same curve')
      await expect(envelopeService.packAnoncrypt(agentContext, plaintext, { recipients })).rejects.toThrow(
        'DIDComm v2 pack requires all recipient keys on the same curve'
      )
    })

    it('rejects authcrypt to recipients on another curve than the sender', async () => {
      const x25519 = await createKeys({ kty: 'OKP', crv: 'X25519' })
      const p256 = await createKeys({ kty: 'EC', crv: 'P-256' })

      await expect(
        envelopeService.pack(agentContext, plaintext, {
          senderKey: x25519.sender,
          senderKeySkid: senderKid,
          recipients: p256.recipients.map((key, index) => ({ key, kid: kids[index] })),
        })
      ).rejects.toThrow('DIDComm v2 authcrypt requires sender and recipient on the same curve')
    })

    it('rejects recipients of different DIDs', async () => {
      const { recipients } = await createKeys({ kty: 'OKP', crv: 'X25519' })

      await expect(
        envelopeService.packAnoncrypt(agentContext, plaintext, {
          recipients: [
            { key: recipients[0], kid: 'did:example:bob#key-1' },
            { key: recipients[1], kid: 'did:example:carol#key-1' },
          ],
        })
      ).rejects.toThrow('DIDComm v2 pack requires all recipient keys to belong to the same DID')
    })
  })

  describe('off-curve NIST points', () => {
    // There is no on-curve check of our own. These pin down that the KMS rejects the point on import,
    // which fails with a different cause than a tag mismatch.
    async function expectInvalidKeyData(unpack: Promise<unknown>): Promise<void> {
      const error = await unpack.then(
        () => undefined,
        (e: Error) => e
      )
      expect(error?.cause).toEqual(expect.objectContaining({ message: 'Invalid key data' }))
    }

    function offCurve<T extends { y: string }>(jwk: T): T {
      const y = TypedArrayEncoder.fromBase64Url(jwk.y)
      y[y.length - 1] ^= 1
      return { ...jwk, y: TypedArrayEncoder.toBase64Url(y) }
    }

    function withOffCurveEpk(encrypted: DidCommV2EncryptedMessage): DidCommV2EncryptedMessage {
      const protectedJson = JsonEncoder.fromBase64Url(encrypted.protected)
      return {
        ...encrypted,
        protected: JsonEncoder.toBase64Url({ ...protectedJson, epk: offCurve(protectedJson.epk) }),
      }
    }

    async function createKeyPair(crv: 'P-256' | 'P-384'): Promise<{
      sender: Kms.PublicJwk<Kms.P256PublicJwk | Kms.P384PublicJwk>
      recipient: Kms.PublicJwk<Kms.P256PublicJwk | Kms.P384PublicJwk> & { keyId: string }
    }> {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const [sender, recipient] = await Promise.all([
        kms.createKey({ type: { kty: 'EC', crv } }),
        kms.createKey({ type: { kty: 'EC', crv } }),
      ])
      const senderJwk = Kms.PublicJwk.fromPublicJwk(sender.publicJwk) as Kms.PublicJwk<
        Kms.P256PublicJwk | Kms.P384PublicJwk
      >
      senderJwk.keyId = sender.keyId
      const recipientJwk = Kms.PublicJwk.fromPublicJwk(recipient.publicJwk) as Kms.PublicJwk<
        Kms.P256PublicJwk | Kms.P384PublicJwk
      >
      recipientJwk.keyId = recipient.keyId
      return { sender: senderJwk, recipient: recipientJwk }
    }

    it.each(['P-256', 'P-384'] as const)('rejects an anoncrypt envelope whose %s epk is off the curve', async (crv) => {
      const { recipient } = await createKeyPair(crv)
      const encrypted = await envelopeService.packAnoncrypt(agentContext, plaintext, {
        recipients: [{ key: recipient, kid: recipientKid }],
      })

      await expectInvalidKeyData(
        envelopeService.unpack(agentContext, withOffCurveEpk(encrypted), {
          recipientKey: recipient,
          matchedKid: recipientKid,
          resolveSenderKey: async () => null,
        })
      )
    })

    it.each(['P-256', 'P-384'] as const)('rejects an authcrypt envelope whose %s epk is off the curve', async (crv) => {
      const { sender, recipient } = await createKeyPair(crv)
      const encrypted = await envelopeService.pack(agentContext, plaintext, {
        senderKey: sender,
        senderKeySkid: senderKid,
        recipients: [{ key: recipient, kid: recipientKid }],
      })

      await expectInvalidKeyData(
        envelopeService.unpack(agentContext, withOffCurveEpk(encrypted), {
          recipientKey: recipient,
          matchedKid: recipientKid,
          resolveSenderKey: async () => sender,
        })
      )
    })

    it.each(['P-256', 'P-384'] as const)(
      'rejects an authcrypt envelope whose resolved %s sender key is off the curve',
      async (crv) => {
        const { sender, recipient } = await createKeyPair(crv)
        const encrypted = await envelopeService.pack(agentContext, plaintext, {
          senderKey: sender,
          senderKeySkid: senderKid,
          recipients: [{ key: recipient, kid: recipientKid }],
        })
        const offCurveSender = Kms.PublicJwk.fromUnknown(offCurve(sender.toJson() as { y: string }))

        await expectInvalidKeyData(
          envelopeService.unpack(agentContext, encrypted, {
            recipientKey: recipient,
            matchedKid: recipientKid,
            resolveSenderKey: async () => offCurveSender,
          })
        )
      }
    )
  })

  describe('key resolver', () => {
    it('does not resolve a recipient kid that is a local KMS key id', async () => {
      const resolver = new DidCommV2KeyResolver({} as DidResolverService)
      const encrypted = await envelopeService.packAnoncrypt(agentContext, plaintext, {
        recipients: [{ key: recipientKey, kid: recipientKey.keyId }],
      })

      expect(await resolver.resolveRecipientKey(agentContext, encrypted)).toBeNull()
    })

    it('names the sender key by its verification method when the published jwk carries a kid', async () => {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const created = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
      const skid = 'did:example:alice#key-p256-1'
      const didDocument = new DidDocument({
        id: 'did:example:alice',
        keyAgreement: [
          new VerificationMethod({
            id: skid,
            type: 'JsonWebKey2020',
            controller: 'did:example:alice',
            publicKeyJwk: { ...created.publicJwk, kid: created.keyId },
          }),
        ],
      })
      const resolver = new DidCommV2KeyResolver({
        dereferenceVerificationMethod: async () => ({
          verificationMethod: didDocument.dereferenceKey(skid, ['keyAgreement']),
          didDocument,
        }),
      } as unknown as DidResolverService)

      const senderKey = await resolver.resolveSenderKey(agentContext, skid)

      expect(senderKey?.keyId).toBe(skid)
    })

    it.each(['did:example:alice?versionId=2#key-x25519-1', 'did:example:alice?versionTime=2021-01-01T00:00:00Z'])(
      'does not resolve the skid %s, as its query could select another version',
      async (skid) => {
        const resolve = vi.fn()
        const didResolverService = new DidResolverService(
          testLogger,
          new DidsModuleConfig({ resolvers: [{ supportedMethods: ['example'], allowsCaching: false, resolve }] }),
          {} as DidRepository
        )

        const sender = await new DidCommV2KeyResolver(didResolverService).resolveSender(agentContext, skid)

        expect(sender).toBeNull()
        expect(resolve).not.toHaveBeenCalled()
      }
    )

    it('does not use the kid of a published jwk as the KMS key id of a created did', async () => {
      const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
      const otherKey = await kms.createKey({ type: { kty: 'OKP', crv: 'X25519' } })
      const kid = 'did:example:bob#key-x25519-published'
      // The published document points the method at another KMS key, and the record doesn't list the method
      const didDocument = new DidDocument({
        id: 'did:example:bob',
        keyAgreement: [
          new VerificationMethod({
            id: kid,
            type: 'JsonWebKey2020',
            controller: 'did:example:bob',
            publicKeyJwk: { ...otherKey.publicJwk, kid: otherKey.keyId },
          }),
        ],
      })
      agentContext.dependencyManager.registerInstance(DidsApi, {
        resolveCreatedDidDocumentWithKeys: async () => ({ didDocument, keys: undefined }),
      } as unknown as DidsApi)

      const publicJwk = Kms.PublicJwk.fromPublicJwk(otherKey.publicJwk) as Kms.PublicJwk<Kms.X25519PublicJwk>
      const encrypted = await envelopeService.packAnoncrypt(agentContext, plaintext, {
        recipients: [{ key: publicJwk, kid }],
      })
      const resolved = await new DidCommV2KeyResolver({} as DidResolverService).resolveRecipientKey(
        agentContext,
        encrypted
      )

      expect(resolved?.recipientKey.keyId).toBe(publicJwk.legacyKeyId)
    })
  })
})

describe('DidCommV2EnvelopeService with the sender key outside the default backend', () => {
  const agentContext = getAgentContext({
    contextCorrelationId: 'v2-envelope-cross-backend',
    agentConfig: getAgentConfig('V2EnvelopeCrossBackend'),
    kmsBackends: [
      new NodeKeyManagementService(new NodeInMemoryKeyManagementStorage()),
      new AskarKeyManagementService(),
    ],
    registerInstances: [
      [InjectionSymbols.Logger, testLogger],
      [InjectionSymbols.FileSystem, new NodeFileSystem()],
      [
        AskarModuleConfig,
        new AskarModuleConfig({
          multiWalletDatabaseScheme: AskarMultiWalletDatabaseScheme.ProfilePerWallet,
          askar,
          store: {
            id: 'v2-envelope-cross-backend',
            key: 'CwNJroKHTSSj3XvE7ZAnuKiTn2C4QkFvxEqfm5rzhNrb',
            keyDerivationMethod: 'raw',
            database: { type: 'sqlite', config: { inMemory: true } },
          },
        }),
      ],
    ],
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('encrypts in the backend of the sender key without storing an ephemeral key', async () => {
    agentContext.dependencyManager.registerSingleton(DidCommV2EnvelopeService)
    const envelopeService = agentContext.dependencyManager.resolve(DidCommV2EnvelopeService)
    const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)

    const sender = await kms.createKey({ backend: 'askar', type: { kty: 'OKP', crv: 'X25519' } })
    const recipient = await kms.createKey({ backend: 'askar', type: { kty: 'OKP', crv: 'X25519' } })
    const senderKey = Kms.PublicJwk.fromPublicJwk(sender.publicJwk) as Kms.PublicJwk<Kms.X25519PublicJwk>
    senderKey.keyId = sender.keyId
    const recipientKey = Kms.PublicJwk.fromPublicJwk(recipient.publicJwk) as Kms.PublicJwk<Kms.X25519PublicJwk>
    recipientKey.keyId = recipient.keyId
    const storageCalls = [vi.spyOn(kms, 'createKey'), vi.spyOn(kms, 'deleteKey')]
    const askarEncrypt = vi.spyOn(AskarKeyManagementService.prototype, 'encrypt')
    const nodeEncrypt = vi.spyOn(NodeKeyManagementService.prototype, 'encrypt')
    const plaintext: DidCommV2PlaintextMessage = {
      id: 'cross-backend-1',
      type: 'https://didcomm.org/trust-ping/2.0/ping',
      from: 'did:example:alice',
      to: ['did:example:bob'],
      body: {},
    }

    const encrypted = await envelopeService.pack(agentContext, plaintext, {
      senderKey,
      senderKeySkid: 'did:example:alice#key-1',
      recipients: [{ key: recipientKey, kid: 'did:example:bob#key-1' }],
    })

    expect(askarEncrypt).toHaveBeenCalledTimes(1)
    expect(nodeEncrypt).not.toHaveBeenCalled()
    for (const spy of storageCalls) expect(spy).not.toHaveBeenCalled()

    const { plaintext: decrypted } = await envelopeService.unpack(agentContext, encrypted, {
      recipientKey: recipientKey as Kms.PublicJwk<Kms.X25519PublicJwk> & { keyId: string },
      matchedKid: 'did:example:bob#key-1',
      resolveSenderKey: async () => senderKey,
    })
    expect(decrypted).toEqual(plaintext)
  })
})
