import type { KeyDidCreateOptions } from '@credo-ts/core'
import {
  type Agent,
  CredoError,
  DidKey,
  Kms,
  Mdoc,
  MdocRecord,
  SdJwtVcRecord,
  TypedArrayEncoder,
  utils,
  type X509Certificate,
} from '@credo-ts/core'
import {
  type AuthorizationServerMetadata,
  calculateJwkThumbprint,
  decodeJwt,
  HashAlgorithm,
  type Jwk,
} from '@openid4vc/oauth2'
import { AuthorizationFlow, Openid4vciWalletProvider } from '@openid4vc/openid4vci'
import express, { type Express } from 'express'
import { InMemoryWalletModule } from '../../../tests/InMemoryWalletModule'
import { setupNockToExpress } from '../../../tests/nockToExpress'
import { addTrustedCertificates } from '../../core/tests'
import {
  OpenId4VcIssuanceSessionState,
  OpenId4VcIssuerApi,
  OpenId4VcIssuerModuleConfig,
  type OpenId4VcIssuerModuleConfigOptions,
  OpenId4VcIssuerRecord,
  OpenId4VcIssuerService,
  type OpenId4VciCredentialConfigurationSupportedWithFormats,
  OpenId4VciCredentialFormatProfile,
  OpenId4VciHolderService,
  OpenId4VciKeyAttestationLevel,
  OpenId4VcModule,
  type OpenId4VcVerifierModuleConfigOptions,
} from '../src'
import { getOid4vcCallbacks } from '../src/shared/callbacks'
import type { AgentType } from './utils'
import { createAgentFromModules, waitForCredentialIssuanceSessionRecordSubject } from './utils'

const highLevels = [OpenId4VciKeyAttestationLevel.High]
const moderateLevels = [OpenId4VciKeyAttestationLevel.Moderate]

const universityDegreeCredentialConfigurationSupportedMdoc = {
  format: OpenId4VciCredentialFormatProfile.MsoMdoc,
  scope: 'UniversityDegreeCredential',
  doctype: 'UniversityDegreeCredential',
  proof_types_supported: {
    jwt: {
      proof_signing_alg_values_supported: ['ES256', 'EdDSA'],
      key_attestations_required: {
        key_storage: highLevels,
        user_authentication: highLevels,
      },
    },
    attestation: {
      proof_signing_alg_values_supported: ['ES256', 'EdDSA'],
      key_attestations_required: {
        key_storage: highLevels,
        user_authentication: highLevels,
      },
    },
  },
  cryptographic_binding_methods_supported: ['jwk'],
} satisfies OpenId4VciCredentialConfigurationSupportedWithFormats

// Only requires the `moderate` level, used to verify that a stronger attested level (`high`)
// satisfies a weaker required level.
const universityDegreeModerateCredentialConfigurationSupportedMdoc = {
  format: OpenId4VciCredentialFormatProfile.MsoMdoc,
  scope: 'UniversityDegreeCredentialModerate',
  doctype: 'UniversityDegreeCredential',
  proof_types_supported: {
    jwt: {
      proof_signing_alg_values_supported: ['ES256', 'EdDSA'],
      key_attestations_required: {
        key_storage: moderateLevels,
        user_authentication: moderateLevels,
      },
    },
    attestation: {
      proof_signing_alg_values_supported: ['ES256', 'EdDSA'],
      key_attestations_required: {
        key_storage: moderateLevels,
        user_authentication: moderateLevels,
      },
    },
  },
  cryptographic_binding_methods_supported: ['jwk'],
} satisfies OpenId4VciCredentialConfigurationSupportedWithFormats

const baseUrl = 'http://localhost:3991'
const issuerBaseUrl = `${baseUrl}/oid4vci`
const verifierBaseUrl = `${baseUrl}/oid4vp`
const externalAuthorizationServerUrl = 'http://localhost:3992'
let generateKeyAttestation: (
  nonce?: string,
  levels?: {
    keyStorage: OpenId4VciKeyAttestationLevel[]
    userAuthentication: OpenId4VciKeyAttestationLevel[]
  }
) => Promise<string>
let generateDidKeyAttestation: () => Promise<string>
let walletProviderDid: string

describe('OpenId4Vc Wallet and Key Attestations', () => {
  let expressApp: Express
  let clearNock: () => void

  let issuer: AgentType<{
    openid4vc: OpenId4VcModule<OpenId4VcIssuerModuleConfigOptions, OpenId4VcVerifierModuleConfigOptions>
  }>
  let issuerRecord: OpenId4VcIssuerRecord

  let holder: AgentType<{
    openid4vc: OpenId4VcModule
  }>

  let attestedKeys: Kms.PublicJwk[]
  let walletAttestationJwt: string
  let walletInstanceKey: Kms.PublicJwk
  let walletProviderCertificate: X509Certificate

  beforeEach(async () => {
    expressApp = express()

    issuer = await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule({
          app: expressApp,
          issuer: {
            baseUrl: issuerBaseUrl,
            // Require a client attestation pop challenge (draft 09) for all client attestation based auth
            clientAttestationPopChallengeRequired: true,
            getVerificationSession: async ({ issuanceSession, scopes }) => {
              if (scopes.includes(universityDegreeCredentialConfigurationSupportedMdoc.scope)) {
                const createRequestReturn = await issuer.agent.openid4vc.verifier.createAuthorizationRequest({
                  verifierId: issuanceSession.issuerId,
                  requestSigner: {
                    method: 'x5c',
                    x5c: [issuer.certificate],
                  },
                  responseMode: 'direct_post.jwt',
                  dcql: {
                    query: {
                      credentials: [
                        {
                          id: 'e498bd12-be8f-4884-8ffe-2704176b99be',
                          format: 'vc+sd-jwt',
                          claims: [
                            {
                              path: ['given_name'],
                            },
                            {
                              path: ['family_name'],
                            },
                          ],
                          meta: {
                            vct_values: ['urn:eu.europa.ec.eudi:pid:1'],
                          },
                        },
                      ],
                    },
                  },
                })

                return {
                  ...createRequestReturn,
                  scopes: [universityDegreeCredentialConfigurationSupportedMdoc.scope],
                }
              }

              throw new Error('Unsupported scope values')
            },
            credentialRequestToCredentialMapper: async ({ holderBinding, credentialConfiguration }) => {
              if (credentialConfiguration.format === OpenId4VciCredentialFormatProfile.MsoMdoc) {
                if (holderBinding.bindingMethod !== 'jwk') {
                  throw new CredoError('Expected jwk binding method')
                }
                expect(holderBinding.keyAttestation?.payload.attested_keys).toHaveLength(10)
                expect(holderBinding.keyAttestation).toEqual({
                  payload: {
                    iat: expect.any(Number),
                    exp: expect.any(Number),
                    attested_keys: expect.any(Array),
                    key_storage: ['iso_18045_high'],
                    user_authentication: ['iso_18045_high'],
                    nonce: holderBinding.keyAttestation?.payload.nonce,
                  },
                  header: {
                    alg: 'ES256',
                    typ: 'key-attestation+jwt',
                    x5c: [expect.any(String)],
                  },
                  signer: {
                    method: 'x5c',
                    x5c: [expect.any(String)],
                    alg: Kms.KnownJwaSignatureAlgorithms.ES256,
                    publicJwk: expect.any(Object),
                  },
                })

                return {
                  type: 'credentials',
                  format: OpenId4VciCredentialFormatProfile.MsoMdoc,
                  credentials: holderBinding.keys.map((holderBinding, index) => ({
                    docType: credentialConfiguration.doctype,
                    holderKey: holderBinding.jwk,
                    issuerCertificate: issuer.certificate,
                    namespaces: {
                      [credentialConfiguration.doctype]: {
                        index,
                      },
                    },
                    validityInfo: {
                      validUntil: new Date('2050-01-01'),
                    },
                  })),
                }
              }

              throw new Error('not supported')
            },
          },
          verifier: {
            baseUrl: verifierBaseUrl,
          },
        }),
        inMemory: new InMemoryWalletModule({}),
      },
      undefined,
      global.fetch
    )

    holder = await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule(),
        inMemory: new InMemoryWalletModule({}),
      },
      undefined,
      global.fetch
    )

    walletProviderCertificate = await holder.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await holder.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
      ),
      issuer: {
        commonName: 'Credo Wallet Provider',
      },
    })

    const walletProvider = new Openid4vciWalletProvider({ callbacks: getOid4vcCallbacks(holder.agent.context) })
    walletInstanceKey = Kms.PublicJwk.fromPublicJwk(
      (await holder.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
    )
    walletAttestationJwt = await walletProvider.createWalletAttestationJwt({
      clientId: 'wallet',
      confirmation: {
        jwk: walletInstanceKey.toJson() as Jwk,
      },
      issuer: 'https://wallet-provider.com',
      signer: {
        method: 'x5c',
        alg: Kms.KnownJwaSignatureAlgorithms.ES256,
        x5c: [walletProviderCertificate.toString('base64url')],
        kid: walletProviderCertificate.publicJwk.keyId,
      },
      walletName: 'Credo Wallet',
      walletLink: 'https://credo.js.org',
      // 5 minutes
      expiresAt: utils.addSecondsToDate(new Date(), 300),
    })

    attestedKeys = await Promise.all(
      new Array(10)
        .fill(0)
        .map(async () =>
          Kms.PublicJwk.fromPublicJwk(
            (await holder.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
          )
        )
    )

    generateKeyAttestation = (nonce?: string, levels = { keyStorage: highLevels, userAuthentication: highLevels }) =>
      walletProvider.createKeyAttestationJwt({
        attestedKeys: attestedKeys.map((key) => key.toJson() as Jwk),
        signer: {
          method: 'x5c',
          alg: Kms.KnownJwaSignatureAlgorithms.ES256,
          x5c: [walletProviderCertificate.toString('base64url')],
          kid: walletProviderCertificate.publicJwk.keyId,
        },
        use: 'proof_type.jwt',
        keyStorage: levels.keyStorage,
        userAuthentication: levels.userAuthentication,
        // 5 minutes
        expiresAt: utils.addSecondsToDate(new Date(), 300),
        nonce,
      })

    const walletProviderKey = await holder.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const walletProviderDidResult = await holder.agent.dids.create<KeyDidCreateOptions>({
      method: 'key',
      options: { keyId: walletProviderKey.keyId },
    })
    walletProviderDid = walletProviderDidResult.didState.did as string

    generateDidKeyAttestation = () =>
      walletProvider.createKeyAttestationJwt({
        attestedKeys: attestedKeys.map((key) => key.toJson() as Jwk),
        signer: {
          method: 'did',
          alg: Kms.KnownJwaSignatureAlgorithms.EdDSA,
          didUrl: `${walletProviderDid}#${DidKey.fromDid(walletProviderDid).publicJwk.fingerprint}`,
          // `kid` is the kms key id used for signing, the did document jwk itself carries no key id
          kid: walletProviderKey.keyId,
        },
        use: 'proof_type.jwt',
        keyStorage: highLevels,
        userAuthentication: highLevels,
        // 5 minutes
        expiresAt: utils.addSecondsToDate(new Date(), 300),
      })

    // Trust wallet provider
    issuer.agent.config.setTrustedIssuersForVerification(async (_agentContext, { verification }) => {
      if (verification.type === 'oauth2ClientAttestation' || verification.type === 'openId4VciKeyAttestation') {
        return { trustedIssuers: [{ method: 'x509', issuance: [walletProviderCertificate.toString('pem')] }] }
      }

      // Use global trusted certificates
      return undefined
    })

    // Pre-store identity credential
    const holderIdentityCredential = await issuer.agent.sdJwtVc.sign({
      issuer: {
        method: 'x5c',
        x5c: [issuer.certificate],
        issuer: baseUrl,
      },
      payload: {
        vct: 'urn:eu.europa.ec.eudi:pid:1',
        given_name: 'Erika',
        family_name: 'Powerstar',
      },
      disclosureFrame: {
        _sd: ['given_name', 'family_name'],
      },
      holder: {
        method: 'jwk',
        jwk: holder.jwk,
      },
    })
    await holder.agent.sdJwtVc.store({
      record: new SdJwtVcRecord({
        credentialInstances: [
          {
            compactSdJwtVc: holderIdentityCredential.compact,
            kmsKeyId: holder.jwk.keyId,
          },
        ],
      }),
    })

    addTrustedCertificates(holder.agent.config, issuer.certificate)
    addTrustedCertificates(issuer.agent.config, issuer.certificate)

    issuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
      issuerId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      clientAttestationSigningAlgValuesSupported: [
        Kms.KnownJwaSignatureAlgorithms.ES256,
        Kms.KnownJwaSignatureAlgorithms.EdDSA,
      ],
      clientAttestationPopSigningAlgValuesSupported: [
        Kms.KnownJwaSignatureAlgorithms.ES256,
        Kms.KnownJwaSignatureAlgorithms.EdDSA,
      ],
      batchCredentialIssuance: {
        batchSize: 10,
      },
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedMdoc,
        universityDegreeModerate: universityDegreeModerateCredentialConfigurationSupportedMdoc,
      },
    })

    await issuer.agent.openid4vc.verifier.createVerifier({
      verifierId: issuerRecord.issuerId,
    })

    clearNock = setupNockToExpress(baseUrl, expressApp)
  })

  afterEach(async () => {
    clearNock()
    await issuer.agent.shutdown()

    await holder.agent.shutdown()
  })

  it('e2e flow issuing a batch of mdoc based on wallet and key attestation', async () => {
    // Create offer for university degree
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},

      // Require DPoP and wallet attestations
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // Request credentials
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      clientId: 'wallet',
      credentialBindingResolver: async () => ({
        method: 'attestation',
        keyAttestationJwt: await generateKeyAttestation(),
        keys: attestedKeys,
      }),
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    expect(credentialResponse.credentials[0].record.credentialInstances).toHaveLength(10)
    const credentialRecord = credentialResponse.credentials[0].record

    if (!(credentialRecord instanceof MdocRecord)) {
      throw new Error('Expected mdoc record')
    }

    credentialRecord.credentialInstances.forEach((credential, credentialIndex) => {
      expect(Mdoc.fromBase64Url(credential.issuerSignedBase64Url).deviceKey?.fingerprint).toEqual(
        attestedKeys[credentialIndex].fingerprint
      )
    })
  })

  it('signs with the wallet attestation key and attested keys the app passes, so the attestations need no KMS key ids', async () => {
    const createKmsKey = async () =>
      Kms.PublicJwk.fromKmsKey(await holder.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } }))
    const instanceKey = await createKmsKey()
    // The issuer in this test expects 10 attested keys
    const keys = await Promise.all(Array.from({ length: 10 }, createKmsKey))
    const walletProvider = new Openid4vciWalletProvider({ callbacks: getOid4vcCallbacks(holder.agent.context) })
    const walletProviderSigner = {
      method: 'x5c' as const,
      alg: Kms.KnownJwaSignatureAlgorithms.ES256,
      x5c: [walletProviderCertificate.toString('base64url')],
      kid: walletProviderCertificate.publicJwk.keyId,
    }
    const walletAttestationJwtWithoutKid = await walletProvider.createWalletAttestationJwt({
      clientId: 'wallet',
      confirmation: { jwk: instanceKey.toJson({ includeKid: false }) as Jwk },
      issuer: 'https://wallet-provider.com',
      signer: walletProviderSigner,
      walletName: 'Credo Wallet',
      expiresAt: utils.addSecondsToDate(new Date(), 300),
    })
    const keyAttestationJwt = await walletProvider.createKeyAttestationJwt({
      attestedKeys: keys.map((key) => key.toJson({ includeKid: false }) as Jwk),
      signer: walletProviderSigner,
      use: 'proof_type.jwt',
      keyStorage: highLevels,
      userAuthentication: highLevels,
      expiresAt: utils.addSecondsToDate(new Date(), 300),
    })

    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: { requireDpop: true, requireWalletAttestation: true },
    })
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    const sign = vi.spyOn(holder.agent.kms, 'sign')
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt: walletAttestationJwtWithoutKid,
      walletAttestationKey: instanceKey,
      clientId: 'wallet',
    })
    expect(tokenResponse.dpop?.jwk.keyId).toEqual(instanceKey.keyId)
    expect(tokenResponse.dpop?.jwk.kmsBackend).toEqual(instanceKey.kmsBackend)

    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      clientId: 'wallet',
      credentialBindingResolver: async () => ({ method: 'attestation', keyAttestationJwt, keys }),
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    // The DPoP proofs are signed with the instance key, the credential request proof with the first attested key
    const signedWith = sign.mock.calls.map(([{ keyId, backend }]) => ({ keyId, backend }))
    expect(signedWith).toContainEqual({ keyId: instanceKey.keyId, backend: instanceKey.kmsBackend })
    expect(signedWith).toContainEqual({ keyId: keys[0].keyId, backend: keys[0].kmsBackend })
    // No KMS key id in what the holder signed and sent
    const signedData = sign.mock.calls
      .flatMap(([{ data }]) => TypedArrayEncoder.toUtf8String(data).split('.'))
      .map((part) => TypedArrayEncoder.toUtf8String(TypedArrayEncoder.fromBase64Url(part)))
      .join('\n')
    for (const key of [instanceKey, ...keys]) expect(signedData).not.toContain(key.keyId)

    const [credential] = credentialResponse.credentials
    expect(credential.record.credentialInstances).toMatchObject(
      keys.map((key) => ({ kmsKeyId: key.keyId, kmsBackend: key.kmsBackend }))
    )
  })

  it('issues when the attested level is stronger than the required level (high satisfies moderate)', async () => {
    // Offer only requires the `moderate` level
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegreeModerate'],
      preAuthorizedCodeFlowConfig: {},
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // Wallet attests the stronger `high` level, which should satisfy the required `moderate` level
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      clientId: 'wallet',
      credentialBindingResolver: async () => ({
        method: 'attestation',
        keyAttestationJwt: await generateKeyAttestation(undefined, {
          keyStorage: highLevels,
          userAuthentication: highLevels,
        }),
        keys: attestedKeys,
      }),
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    expect(credentialResponse.credentials[0].record.credentialInstances).toHaveLength(10)
  })

  it('throws error when the attested level is weaker than the required level (moderate does not satisfy high)', async () => {
    // Offer requires the `high` level
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // Wallet only attests the weaker `moderate` level, which does not satisfy the required `high` level
    await expect(
      holder.agent.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        clientId: 'wallet',
        credentialBindingResolver: async () => ({
          method: 'attestation',
          keyAttestationJwt: await generateKeyAttestation(undefined, {
            keyStorage: moderateLevels,
            userAuthentication: moderateLevels,
          }),
          keys: attestedKeys,
        }),
      })
    ).rejects.toThrow('Insufficient key_storage for key attestation')
  })

  it('throws error when the key attestation is signed by an untrusted did', async () => {
    issuer.agent.context.config.setTrustedIssuersForVerification(async (_agentContext, { signer }) =>
      // Keep trusting the wallet provider for the x5c signed wallet attestation
      signer.method === 'did'
        ? {
            trustedIssuers: [
              { method: 'did', issuance: 'did:key:zUC74VEqqhEHQcgv4zagSPkqFJxuNWuoBPKjJuHETEUeHLoSqWt92viSsmaWjy82y' },
            ],
          }
        : { trustedIssuers: [{ method: 'x509', issuance: [walletProviderCertificate.toString('pem')] }] }
    )

    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    await expect(
      holder.agent.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        clientId: 'wallet',
        credentialBindingResolver: async () => ({
          method: 'attestation',
          keyAttestationJwt: await generateDidKeyAttestation(),
          keys: attestedKeys,
        }),
      })
    ).rejects.toThrow('Error verifying key attestation jwt')
  })

  it('e2e flow issuing a batch of mdoc based on wallet and nonce-bound key attestation', async () => {
    // Create offer for university degree
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},

      // Require DPoP and wallet attestations
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // Request credentials
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver: async ({ cNonce }) => ({
        method: 'attestation',
        keyAttestationJwt: await generateKeyAttestation(cNonce),
        keys: attestedKeys,
      }),
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    expect(credentialResponse.credentials[0].record.credentialInstances).toHaveLength(10)
    const credentialRecord = credentialResponse.credentials[0].record

    if (!(credentialRecord instanceof MdocRecord)) {
      throw new Error('Expected mdoc record')
    }

    credentialRecord.credentialInstances.forEach((credential, credentialIndex) => {
      expect(Mdoc.fromBase64Url(credential.issuerSignedBase64Url).deviceKey?.fingerprint).toEqual(
        attestedKeys[credentialIndex].fingerprint
      )
    })
  })

  it('e2e flow with presentation during issuance, issuing a batch of mdoc based on wallet and key attestation', async () => {
    // Create offer for university degree
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },

      // Require DPoP and wallet attestations
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    const resolvedAuthorizationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'wallet',
        redirectUri: 'http://localhost/callback',
        walletAttestationJwt,
      }
    )

    if (resolvedAuthorizationRequest.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('expected presentation during issuance')
    }

    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorizationRequest.openid4vpRequestUrl
    )
    if (!resolvedPresentationRequest.dcql) {
      throw new Error('Missing dcql')
    }

    // Submit presentation
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedPresentationRequest.dcql.queryResult
    )
    const openId4VpResult = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedPresentationRequest.authorizationRequestPayload,
      dcql: {
        credentials: selectedCredentials,
      },
    })
    if (!openId4VpResult.ok) {
      throw new Error('not ok')
    }

    // Request authorization code
    const { authorizationCode, dpop } = await holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
      authSession: resolvedAuthorizationRequest.authSession,
      resolvedCredentialOffer,
      presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
      dpop: resolvedAuthorizationRequest.dpop,

      // TODO: should we dynamically retrieve the wallet attestation JWT based on a callback?
      walletAttestationJwt,
    })

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      code: authorizationCode,
      codeVerifier: resolvedAuthorizationRequest.codeVerifier,
      dpop,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // In the authorization-code flow the DPoP-bound method binds the whole interaction (PAR -> token) to
    // the client instance key: the access token is bound to the wallet attestation's `cnf.jwk`.
    expect(tokenResponse.dpop?.jwk.fingerprint).toEqual(walletInstanceKey.fingerprint)

    // Request credentials
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      clientId: 'wallet',
      ...tokenResponse,
      credentialBindingResolver: async () => ({
        method: 'attestation',
        keyAttestationJwt: await generateKeyAttestation(),
        keys: attestedKeys,
      }),
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    expect(credentialResponse.credentials[0].record.credentialInstances).toHaveLength(10)
  })

  it('e2e flow with presentation during issuance where the DPoP key differs from the client attestation confirmation key', async () => {
    // Create offer for university degree
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },

      // Require DPoP and wallet attestations
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    // Force the standard `attest_jwt_client_auth` method with a DPoP key that is NOT the client instance key.
    // Per draft §7.2 the DPoP proof must then be verified per RFC 9449 independently of the client attestation,
    // so the issuer must not require it to match the attestation's `cnf.jwk`.
    const holderService = holder.agent.dependencyManager.resolve(OpenId4VciHolderService)
    // biome-ignore lint/suspicious/noExplicitAny: spying on a private method
    vi.spyOn(holderService as any, 'getDpopBoundClientAttestationKey').mockReturnValue(undefined)

    const resolvedAuthorizationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'wallet',
        redirectUri: 'http://localhost/callback',
        walletAttestationJwt,
      }
    )

    expect(resolvedAuthorizationRequest.dpop?.jwk.fingerprint).not.toEqual(walletInstanceKey.fingerprint)

    if (resolvedAuthorizationRequest.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('expected presentation during issuance')
    }

    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorizationRequest.openid4vpRequestUrl
    )
    if (!resolvedPresentationRequest.dcql) {
      throw new Error('Missing dcql')
    }

    // Submit presentation
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedPresentationRequest.dcql.queryResult
    )
    const openId4VpResult = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedPresentationRequest.authorizationRequestPayload,
      dcql: {
        credentials: selectedCredentials,
      },
    })
    if (!openId4VpResult.ok) {
      throw new Error('not ok')
    }

    const { header, payload } = decodeJwt({ jwt: walletAttestationJwt })
    const otherKey = await holder.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const { jwt: otherWalletAttestationJwt } = await getOid4vcCallbacks(holder.agent.context).signJwt(
      {
        method: 'x5c',
        alg: 'ES256',
        x5c: [walletProviderCertificate.toString('base64')],
        kid: walletProviderCertificate.publicJwk.keyId,
      },
      { header, payload: { ...payload, cnf: { jwk: otherKey.publicJwk } } }
    )

    await expect(
      holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
        authSession: resolvedAuthorizationRequest.authSession,
        resolvedCredentialOffer,
        presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
        dpop: resolvedAuthorizationRequest.dpop,
        walletAttestationJwt: otherWalletAttestationJwt,
      })
    ).rejects.toThrow('does not match the expected jwk thumbprint')

    // Request authorization code
    const { authorizationCode, dpop } = await holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
      authSession: resolvedAuthorizationRequest.authSession,
      resolvedCredentialOffer,
      presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
      dpop: resolvedAuthorizationRequest.dpop,
      walletAttestationJwt,
    })

    await expect(
      holder.agent.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        code: authorizationCode,
        codeVerifier: resolvedAuthorizationRequest.codeVerifier,
        dpop,
        walletAttestationJwt: otherWalletAttestationJwt,
        clientId: 'wallet',
      })
    ).rejects.toThrow('does not match the expected jwk thumbprint')

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      code: authorizationCode,
      codeVerifier: resolvedAuthorizationRequest.codeVerifier,
      dpop,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // The access token is bound to the separate DPoP key, not to the wallet attestation `cnf.jwk`.
    expect(tokenResponse.dpop?.jwk.fingerprint).toEqual(resolvedAuthorizationRequest.dpop?.jwk.fingerprint)

    // Request credentials
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      clientId: 'wallet',
      ...tokenResponse,
      credentialBindingResolver: async () => ({
        method: 'attestation',
        keyAttestationJwt: await generateKeyAttestation(),
        keys: attestedKeys,
      }),
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
  })

  it('pushed authorization request accepts a DPoP key that differs from the client attestation confirmation key', async () => {
    // Minimal external authorization server. The client attestation and DPoP verification in the pushed
    // authorization request happens before any interaction with it, and building the authorization request
    // url does not require any further requests, so only the metadata endpoint is needed.
    const idpApp = express()
    idpApp.get('/.well-known/oauth-authorization-server', (_req, res) =>
      res.json({
        issuer: externalAuthorizationServerUrl,
        token_endpoint: `${externalAuthorizationServerUrl}/token`,
        authorization_endpoint: `${externalAuthorizationServerUrl}/authorize`,
      } satisfies AuthorizationServerMetadata)
    )
    const clearIdpNock = setupNockToExpress(externalAuthorizationServerUrl, idpApp)

    try {
      const chainedIssuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
        issuerId: 'f8b7b4c4-6a3e-4a19-9c6a-1d0c5f2b1e34',
        dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
        clientAttestationSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
        clientAttestationPopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
        credentialConfigurationsSupported: {
          universityDegree: universityDegreeCredentialConfigurationSupportedMdoc,
        },
        authorizationServerConfigs: [
          {
            type: 'chained',
            issuer: externalAuthorizationServerUrl,
            clientAuthentication: {
              type: 'clientSecret',
              clientId: 'issuer-client-id',
              clientSecret: 'issuer-client-secret',
            },
            scopesMapping: {
              [universityDegreeCredentialConfigurationSupportedMdoc.scope]: ['MappedUniversityDegreeCredential'],
            },
          },
        ],
      })

      const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
        issuerId: chainedIssuerRecord.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        authorizationCodeFlowConfig: {
          authorizationServerUrl: externalAuthorizationServerUrl,
          issuerState: utils.uuid(),
        },

        // Require DPoP and wallet attestations
        authorization: {
          requireDpop: true,
          requireWalletAttestation: true,
        },
      })

      const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

      // Force the standard `attest_jwt_client_auth` method with a DPoP key that is NOT the client instance key.
      const holderService = holder.agent.dependencyManager.resolve(OpenId4VciHolderService)
      // biome-ignore lint/suspicious/noExplicitAny: spying on a private method
      vi.spyOn(holderService as any, 'getDpopBoundClientAttestationKey').mockReturnValue(undefined)

      const resolvedAuthorizationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
        resolvedCredentialOffer,
        {
          clientId: 'wallet',
          redirectUri: 'http://localhost/callback',
          scope: [universityDegreeCredentialConfigurationSupportedMdoc.scope],
          walletAttestationJwt,
        }
      )

      expect(resolvedAuthorizationRequest.authorizationFlow).toEqual(AuthorizationFlow.Oauth2Redirect)
      expect(resolvedAuthorizationRequest.dpop?.jwk.fingerprint).not.toEqual(walletInstanceKey.fingerprint)
    } finally {
      clearIdpNock()
    }
  })

  it('pushed authorization request applies AgentConfig validitySkewSeconds to client attestation PoP JWT validation', async () => {
    const idpApp = express()
    idpApp.get('/.well-known/oauth-authorization-server', (_req, res) =>
      res.json({
        issuer: externalAuthorizationServerUrl,
        token_endpoint: `${externalAuthorizationServerUrl}/token`,
        authorization_endpoint: `${externalAuthorizationServerUrl}/authorize`,
      } satisfies AuthorizationServerMetadata)
    )
    const clearIdpNock = setupNockToExpress(externalAuthorizationServerUrl, idpApp)

    // Issuer agent configured with a validity skew of 28 seconds, instead of the default 30 seconds
    const skewBaseUrl = 'http://localhost:3993'
    const skewIssuerBaseUrl = `${skewBaseUrl}/oid4vci`
    const skewApp = express()
    const skewIssuer = await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule({
          app: skewApp,
          issuer: {
            baseUrl: skewIssuerBaseUrl,
            credentialRequestToCredentialMapper: async () => {
              throw new Error('not supported')
            },
          },
        }),
        inMemory: new InMemoryWalletModule({}),
      },
      undefined,
      global.fetch,
      { validitySkewSeconds: 28 }
    )
    skewIssuer.agent.config.setTrustedIssuersForVerification(async (_agentContext, { verification }) =>
      verification.type === 'oauth2ClientAttestation'
        ? { trustedIssuers: [{ method: 'x509', issuance: [walletProviderCertificate.toString('pem')] }] }
        : undefined
    )
    const clearSkewNock = setupNockToExpress(skewBaseUrl, skewApp)

    const holderCallbacks = getOid4vcCallbacks(holder.agent.context)

    // Creates a chained issuer with a credential offer, and returns a function that sends a pushed authorization
    // request with a client attestation pop jwt whose `nbf` is the given number of seconds ahead of the issuer.
    const setupPushAuthorizationRequest = async (agent: Agent, agentIssuerBaseUrl: string) => {
      const issuerApi = agent.dependencyManager.resolve(OpenId4VcIssuerApi)
      const chainedIssuerRecord = await issuerApi.createIssuer({
        issuerId: utils.uuid(),
        clientAttestationSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
        clientAttestationPopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
        credentialConfigurationsSupported: {
          universityDegree: universityDegreeCredentialConfigurationSupportedMdoc,
        },
        authorizationServerConfigs: [
          {
            type: 'chained',
            issuer: externalAuthorizationServerUrl,
            clientAuthentication: {
              type: 'clientSecret',
              clientId: 'issuer-client-id',
              clientSecret: 'issuer-client-secret',
            },
            scopesMapping: {
              [universityDegreeCredentialConfigurationSupportedMdoc.scope]: ['MappedUniversityDegreeCredential'],
            },
          },
        ],
      })

      const issuerState = utils.uuid()
      await issuerApi.createCredentialOffer({
        issuerId: chainedIssuerRecord.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        authorizationCodeFlowConfig: {
          authorizationServerUrl: externalAuthorizationServerUrl,
          issuerState,
        },
        authorization: {
          requireDpop: false,
          requireWalletAttestation: true,
        },
      })

      const authorizationServer = `${agentIssuerBaseUrl}/${chainedIssuerRecord.issuerId}`
      const issuerService = agent.dependencyManager.resolve(OpenId4VcIssuerService)

      return async (popNbfAheadInSeconds: number) => {
        const { challenge } = await issuerService.createClientAttestationChallenge(agent.context, chainedIssuerRecord)
        const walletNowInSeconds = Math.floor(Date.now() / 1000) + popNbfAheadInSeconds
        const { jwt: clientAttestationPopJwt } = await holderCallbacks.signJwt(
          {
            method: 'jwk',
            alg: Kms.KnownJwaSignatureAlgorithms.ES256,
            publicJwk: walletInstanceKey.toJson() as Jwk,
            kid: walletInstanceKey.keyId,
          },
          {
            header: { typ: 'oauth-client-attestation-pop+jwt', alg: Kms.KnownJwaSignatureAlgorithms.ES256 },
            payload: {
              aud: authorizationServer,
              iat: walletNowInSeconds,
              nbf: walletNowInSeconds,
              jti: utils.uuid(),
              challenge,
            },
          }
        )

        const response = await fetch(`${authorizationServer}/par`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'OAuth-Client-Attestation': walletAttestationJwt,
            'OAuth-Client-Attestation-PoP': clientAttestationPopJwt,
          },
          body: new URLSearchParams({
            response_type: 'code',
            client_id: 'wallet',
            redirect_uri: 'http://localhost/callback',
            scope: universityDegreeCredentialConfigurationSupportedMdoc.scope,
            issuer_state: issuerState,
            // PKCE is required by default. Only the challenge is checked at PAR (RFC 7636 appendix B example).
            code_challenge: 'E9Melhoa2OwvFrEMTJguCgdoV4bZ6NGKS4W0nQGXUs8',
            code_challenge_method: 'S256',
          }).toString(),
        })

        return { status: response.status, body: await response.json() }
      }
    }

    // Freeze the clock, so the `nbf` of the pop jwt is exactly the given number of seconds ahead of the issuer
    vi.useFakeTimers({ toFake: ['Date'] })

    try {
      // The default validity skew is 30 seconds. An accepted request moves the issuance session forward,
      // so it must be the last request for an issuer.
      const pushAuthorizationRequest = await setupPushAuthorizationRequest(issuer.agent, issuerBaseUrl)
      await expect(pushAuthorizationRequest(31)).resolves.toMatchObject({
        status: 401,
        body: { error: 'invalid_client', error_description: expect.stringContaining("'nbf' is in the future") },
      })
      await expect(pushAuthorizationRequest(29)).resolves.toMatchObject({
        status: 201,
        body: { request_uri: expect.any(String) },
      })

      // With a validity skew of 28 seconds, the same pop jwt is rejected
      const pushSkewAuthorizationRequest = await setupPushAuthorizationRequest(skewIssuer.agent, skewIssuerBaseUrl)
      await expect(pushSkewAuthorizationRequest(29)).resolves.toMatchObject({
        status: 401,
        body: { error: 'invalid_client', error_description: expect.stringContaining("'nbf' is in the future") },
      })
    } finally {
      vi.useRealTimers()
      clearIdpNock()
      clearSkewNock()
      await skewIssuer.agent.shutdown()
    }
  })

  it('throws error if wallet attestation required but not provided', async () => {
    // Create offer for university degree
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },
      preAuthorizedCodeFlowConfig: {},

      // Require DPoP and wallet attestations
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    await expect(
      holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(resolvedCredentialOffer, {
        clientId: 'wallet',
        redirectUri: 'http://localhost/callback',
      })
    ).rejects.toThrow('Missing required client attestation parameters in pushed authorization request')

    // Request pre-auth access token
    await expect(
      holder.agent.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        clientId: 'wallet',
      })
    ).rejects.toThrow('Missing required client attestation parameters in access token request')

    const resolvedAuthorizationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'wallet',
        redirectUri: 'http://localhost/callback',
        walletAttestationJwt,
      }
    )

    if (resolvedAuthorizationRequest.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('expected presentation during issuance')
    }

    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorizationRequest.openid4vpRequestUrl
    )
    if (!resolvedPresentationRequest.dcql) {
      throw new Error('Missing dcql')
    }

    // Submit presentation
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedPresentationRequest.dcql.queryResult
    )
    const openId4VpResult = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedPresentationRequest.authorizationRequestPayload,
      dcql: {
        credentials: selectedCredentials,
      },
    })
    if (!openId4VpResult.ok) {
      throw new Error('not ok')
    }

    await expect(
      holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
        authSession: resolvedAuthorizationRequest.authSession,
        resolvedCredentialOffer,
        presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
        dpop: resolvedAuthorizationRequest.dpop,
      })
    ).rejects.toThrow('Missing required client attestation parameters in pushed authorization request')

    // Request authorization code
    const { authorizationCode, dpop } = await holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
      authSession: resolvedAuthorizationRequest.authSession,
      resolvedCredentialOffer,
      presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
      dpop: resolvedAuthorizationRequest.dpop,

      // TODO: should we dynamically retrieve the wallet attestation JWT based on a callback?
      walletAttestationJwt,
    })

    await expect(
      holder.agent.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        code: authorizationCode,
        codeVerifier: resolvedAuthorizationRequest.codeVerifier,
        dpop,
        clientId: 'wallet',
      })
    ).rejects.toThrow('Missing required client attestation parameters in access token request')

    // Request access token
    await expect(
      holder.agent.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        code: authorizationCode,
        codeVerifier: resolvedAuthorizationRequest.codeVerifier,
        dpop,
        walletAttestationJwt,
        clientId: 'wallet',
      })
    ).resolves.toMatchObject({
      accessToken: expect.any(String),
    })
  })

  it('throws error if key attestation required but not provided', async () => {
    // Create offer for university degree
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},

      // Require DPoP and wallet attestations
      authorization: {
        requireDpop: true,
        requireWalletAttestation: false,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      clientId: 'wallet',
    })

    // Request credentials (client error)
    await expect(
      holder.agent.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        credentialBindingResolver: () => ({
          method: 'jwk',
          keys: attestedKeys,
        }),
      })
    ).rejects.toThrow(
      // NOTE: this is a client error
      `Credential binding returned list of JWK keys, but credential configuration 'universityDegree' requires key attestations. Return a key attestation with binding method 'attestation'`
    )

    // Modify metadata to avoid client error
    const credentialConfigurationId = Object.keys(resolvedCredentialOffer.offeredCredentialConfigurations)[0]
    const proofsTypesSupported =
      resolvedCredentialOffer.metadata.credentialIssuer.credential_configurations_supported[credentialConfigurationId]
        .proof_types_supported
    if (proofsTypesSupported?.jwt) {
      proofsTypesSupported.jwt.key_attestations_required = undefined
    }

    // Request credentials (server error)
    await expect(
      holder.agent.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        credentialBindingResolver: () => ({
          method: 'jwk',
          keys: attestedKeys,
        }),
      })
    ).rejects.toThrow(
      `Missing required key attestation. Key attestations are required for proof type 'jwt' in credential configuration 'universityDegree'`
    )
  })

  it('advertises the client attestation pop challenge endpoint in the authorization server metadata', async () => {
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const authorizationServerMetadata = resolvedCredentialOffer.metadata.authorizationServers[0]

    expect(authorizationServerMetadata.challenge_endpoint).toEqual(
      `${issuerBaseUrl}/${issuerRecord.issuerId}/client-attestation-challenge`
    )
    // Both methods are advertised because the client attestation, pop and dpop signing algs are set.
    expect(authorizationServerMetadata.token_endpoint_auth_methods_supported).toEqual(
      expect.arrayContaining(['attest_jwt_client_auth', 'attest_jwt_client_auth_dpop'])
    )
    expect(authorizationServerMetadata.client_attestation_signing_alg_values_supported).toEqual(['ES256', 'EdDSA'])
    expect(authorizationServerMetadata.client_attestation_pop_signing_alg_values_supported).toEqual(['ES256', 'EdDSA'])
  })

  it('uses the DPoP-bound client attestation method (attest_jwt_client_auth_dpop) in the pre-authorized flow', async () => {
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    // In the DPoP-bound method the single DPoP proof is signed with the client instance key
    // (the `cnf.jwk` of the wallet attestation), so the access token is bound to that key.
    expect(tokenResponse.accessToken).toEqual(expect.any(String))
    expect(tokenResponse.dpop?.jwk.fingerprint).toEqual(walletInstanceKey.fingerprint)
  })

  it('binds refresh tokens to the wallet instance key and client id', async () => {
    const config = issuer.agent.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
    vi.spyOn(
      config as { credentialRequestToCredentialMapper: unknown },
      'credentialRequestToCredentialMapper',
      'get'
    ).mockReturnValue(async () => ({
      type: 'deferral',
      transactionId: 'deferred-transaction',
      interval: 1,
    }))
    const holderService = holder.agent.dependencyManager.resolve(OpenId4VciHolderService)
    // biome-ignore lint/suspicious/noExplicitAny: spying on a private method
    vi.spyOn(holderService as any, 'getDpopBoundClientAttestationKey').mockReturnValue(undefined)

    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      generateRefreshTokens: true,
      authorization: { requireWalletAttestation: false },
    })
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })
    const stored = await issuer.agent.openid4vc.issuer.getIssuanceSessionById(issuanceSession.id)
    expect(stored.clientId).toEqual('wallet')
    expect(stored.walletAttestation).toEqual({
      required: true,
      confirmationJwkThumbprint: await calculateJwkThumbprint({
        jwk: walletInstanceKey.toJson() as Jwk,
        hashAlgorithm: HashAlgorithm.Sha256,
        hashCallback: getOid4vcCallbacks(holder.agent.context).hash,
      }),
    })

    // The proof includes the client id as `iss`
    const credentials = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      clientId: 'wallet',
      credentialBindingResolver: async () => ({
        method: 'attestation',
        keyAttestationJwt: await generateKeyAttestation(),
        keys: attestedKeys,
      }),
    })
    expect(credentials.deferredCredentials).toHaveLength(1)

    const refreshOptions = {
      issuerMetadata: resolvedCredentialOffer.metadata,
      authorizationServer: tokenResponse.authorizationServer,
      refreshToken: tokenResponse.refreshToken as string,
      dpop: tokenResponse.dpop,
      clientId: 'wallet',
    }
    await expect(holder.agent.openid4vc.holder.refreshToken(refreshOptions)).rejects.toThrow(
      'Missing required client attestation parameters'
    )

    const { header, payload } = decodeJwt({ jwt: walletAttestationJwt })
    const otherKey = await holder.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    for (const variant of [
      { clientId: 'wallet', jwk: otherKey.publicJwk, error: 'does not match the expected jwk thumbprint' },
      { clientId: 'other-wallet', jwk: walletInstanceKey.toJson(), error: 'does not match the expected client id' },
    ]) {
      const { jwt } = await getOid4vcCallbacks(holder.agent.context).signJwt(
        {
          method: 'x5c',
          alg: 'ES256',
          x5c: [walletProviderCertificate.toString('base64')],
          kid: walletProviderCertificate.publicJwk.keyId,
        },
        { header, payload: { ...payload, sub: variant.clientId, cnf: { jwk: variant.jwk } } }
      )
      await expect(
        holder.agent.openid4vc.holder.refreshToken({
          ...refreshOptions,
          clientId: variant.clientId,
          walletAttestationJwt: jwt,
        })
      ).rejects.toThrow(variant.error)
    }

    await expect(
      holder.agent.openid4vc.holder.refreshToken({ ...refreshOptions, walletAttestationJwt })
    ).resolves.toMatchObject({ accessToken: expect.any(String) })
  })

  it('rejects a credential request proof with another client id as iss in the pre-authorized code flow', async () => {
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: { requireWalletAttestation: true },
    })
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      walletAttestationJwt,
      clientId: 'wallet',
    })

    await expect(
      holder.agent.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        clientId: 'other-wallet',
        credentialBindingResolver: async () => ({
          method: 'attestation',
          keyAttestationJwt: await generateKeyAttestation(),
          keys: attestedKeys,
        }),
      })
    ).rejects.toThrow("jwt 'iss' does not match expected value")
  })

  it('throws error if the client attestation pop challenge is invalid', async () => {
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      authorization: {
        requireDpop: true,
        requireWalletAttestation: true,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    // The holder fetches and includes a valid challenge, but the issuer rejects it (e.g. expired/tampered)
    const issuerService = issuer.agent.dependencyManager.resolve(OpenId4VcIssuerService)
    vi.spyOn(issuerService, 'verifyClientAttestationChallenge').mockRejectedValue(new Error('Invalid challenge'))

    await expect(
      holder.agent.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        walletAttestationJwt,
        clientId: 'wallet',
      })
    ).rejects.toThrow()
  })

  it('only ignores an invalid wallet attestation that is not required when ignoreWalletAttestationsWhenNotRequired is enabled', async () => {
    const [header, payload, signature] = walletAttestationJwt.split('.')
    const invalidWalletAttestationJwt = `${header}.${payload}.${signature.slice(0, -4)}${signature.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`

    const requestToken = async (requireWalletAttestation: boolean) => {
      const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
        issuerId: issuerRecord.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        authorization: { requireWalletAttestation, requireDpop: false },
      })
      const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

      return holder.agent.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        walletAttestationJwt: invalidWalletAttestationJwt,
        clientId: 'wallet',
      })
    }

    // By default a provided wallet attestation is always verified
    await expect(requestToken(false)).rejects.toThrow('Error verifying client attestation')

    const issuerConfig = issuer.agent.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
    vi.spyOn(issuerConfig, 'ignoreWalletAttestationsWhenNotRequired', 'get').mockReturnValue(true)

    await expect(requestToken(false)).resolves.toMatchObject({ accessToken: expect.any(String) })
    await expect(requestToken(true)).rejects.toThrow('Error verifying client attestation')
  })

  it('uses the global config for dpop and wallet attestations unless overridden on the issuance session', async () => {
    const issuerConfig = issuer.agent.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
    vi.spyOn(issuerConfig, 'dpopRequired', 'get').mockReturnValue(true)
    vi.spyOn(issuerConfig, 'walletAttestationsRequired', 'get').mockReturnValue(true)

    const requestToken = async (authorization?: { requireDpop?: boolean; requireWalletAttestation?: boolean }) => {
      const { credentialOffer, issuanceSession } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
        issuerId: issuerRecord.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        authorization,
      })
      const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

      return {
        issuanceSession,
        tokenResponse: holder.agent.openid4vc.holder.requestToken({
          resolvedCredentialOffer,
          clientId: 'wallet',
        }),
      }
    }

    // Not provided, so the global config is used
    const globalConfig = await requestToken()
    expect(globalConfig.issuanceSession.dpop).toBeUndefined()
    expect(globalConfig.issuanceSession.walletAttestation).toBeUndefined()
    await expect(globalConfig.tokenResponse).rejects.toThrow(
      'Missing required client attestation parameters in access token request'
    )

    // `false` disables the requirement for the issuance session
    const overridden = await requestToken({ requireDpop: false, requireWalletAttestation: false })
    expect(overridden.issuanceSession.dpop).toEqual({ required: false })
    expect(overridden.issuanceSession.walletAttestation).toEqual({ required: false })
    await expect(overridden.tokenResponse).resolves.toMatchObject({ accessToken: expect.any(String) })
  })
})
