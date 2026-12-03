import type { MdocRecord, SdJwtVcRecord } from '@credo-ts/core'
import {
  ClaimFormat,
  CredoError,
  DidsApi,
  JsonEncoder,
  JwsService,
  Jwt,
  JwtPayload,
  Kms,
  X509Certificate,
  X509Module,
} from '@credo-ts/core'
import type { AuthorizationServerMetadata, Jwk } from '@openid4vc/oauth2'
import {
  authorizationCodeGrantIdentifier,
  calculateJwkThumbprint,
  HashAlgorithm,
  Oauth2AuthorizationServer,
  preAuthorizedCodeGrantIdentifier,
  refreshTokenGrantIdentifier,
} from '@openid4vc/oauth2'
import { AuthorizationFlow, type CredentialRequest, Openid4vciVersion } from '@openid4vc/openid4vci'
import { randomUUID } from 'crypto'
import express, { type Express } from 'express'
import { InMemoryWalletModule } from '../../../tests/InMemoryWalletModule'
import { setupNockToExpress } from '../../../tests/nockToExpress'
import { trustDids } from '../../core/tests'
import { TenantsModule } from '../../tenants/src'
import {
  OpenId4VcIssuanceSessionRepository,
  OpenId4VcIssuanceSessionState,
  type OpenId4VcIssuanceSessionStateChangedEvent,
  OpenId4VcIssuerEvents,
  OpenId4VcIssuerModuleConfig,
  type OpenId4VcIssuerModuleConfigOptions,
  type OpenId4VciSignMdocCredentials,
  OpenId4VcModule,
} from '../src'
import type { OpenId4VciCredentialBindingResolver } from '../src/openid4vc-holder'
import { getOid4vcCallbacks } from '../src/shared/callbacks'
import type { AgentType, TenantType } from './utils'
import { createAgentFromModules, createTenantForAgent, waitForCredentialIssuanceSessionRecordSubject } from './utils'
import {
  universityDegreeCredentialConfigurationSupported,
  universityDegreeCredentialConfigurationSupportedMdoc,
} from './utilsVci'

const serverPort = 1234
const baseUrl = `http://localhost:${serverPort}`
const issuanceBaseUrl = `${baseUrl}/oid4vci`

const getNextMonth = () => {
  const now = new Date()
  let nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  if (now.getMonth() === 11) {
    nextMonth = new Date(now.getFullYear() + 1, 0, 1)
  }

  return nextMonth
}

describe('OpenId4Vci (Deferred)', () => {
  let expressApp: Express
  let clearNock: () => void

  let issuer: AgentType<{
    openid4vc: OpenId4VcModule<OpenId4VcIssuerModuleConfigOptions>
    tenants: TenantsModule<{ openid4vc: OpenId4VcModule<OpenId4VcIssuerModuleConfigOptions> }>
    x509: X509Module
  }>
  let issuer1: TenantType

  let holder: AgentType<{
    openid4vc: OpenId4VcModule
    tenants: TenantsModule<{ openid4vc: OpenId4VcModule }>
  }>
  let holder1: TenantType

  let credentialIssuerCertificate: X509Certificate

  const storage: Record<
    string,
    {
      credentialRequest: CredentialRequest
      format?: string
    }
  > = {}

  beforeEach(async () => {
    expressApp = express()

    issuer = (await createAgentFromModules(
      {
        x509: new X509Module(),
        inMemory: new InMemoryWalletModule(),
        openid4vc: new OpenId4VcModule({
          app: expressApp,
          issuer: {
            baseUrl: issuanceBaseUrl,
            dpopRequired: true,
            credentialRequestToCredentialMapper: async ({ credentialRequest, credentialConfiguration }) => {
              const uuid = randomUUID()

              storage[uuid] = {
                credentialRequest,
                format: credentialConfiguration.format,
              }

              return {
                type: 'deferral',
                transactionId: uuid,
                interval: 1,
              }
            },

            deferredCredentialRequestToCredentialMapper: async ({
              agentContext,
              transaction,
              deferredCredentialRequest,
            }) => {
              if (!storage[deferredCredentialRequest.transaction_id]) {
                throw new Error('No credential request found for transaction id')
              }
              const { credentialRequest, format } = storage[deferredCredentialRequest.transaction_id]
              const credentialFormat = credentialRequest.format ?? format

              if (!transaction.holderBinding) {
                throw new Error('No holder binding found for transaction')
              }

              // We sign the request with the first did:key did we have
              const didsApi = agentContext.dependencyManager.resolve(DidsApi)
              const [firstDidKeyDid] = await didsApi.getCreatedDids({ method: 'key' })
              const didDocument = await didsApi.resolveDidDocument(firstDidKeyDid.did)
              const verificationMethod = didDocument.verificationMethod?.[0]
              if (!verificationMethod) {
                throw new Error('No verification method found')
              }

              if (credentialFormat === 'vc+sd-jwt') {
                return {
                  type: 'credentials',
                  format: 'dc+sd-jwt',
                  credentials: transaction.holderBinding.keys.map((holderBinding) => ({
                    payload: {
                      vct:
                        (credentialRequest.vct as string | undefined) ??
                        universityDegreeCredentialConfigurationSupported.vct,
                      university: 'innsbruck',
                      degree: 'bachelor',
                    },
                    holder: holderBinding,
                    issuer: {
                      method: 'did',
                      didUrl: verificationMethod.id,
                    },
                    disclosureFrame: { _sd: ['university', 'degree'] },
                  })),
                }
              }
              if (credentialFormat === 'mso_mdoc') {
                return {
                  type: 'credentials',
                  format: ClaimFormat.MsoMdoc,
                  credentials: transaction.holderBinding.keys.map((holderBinding) => ({
                    docType: universityDegreeCredentialConfigurationSupportedMdoc.doctype,
                    validityInfo: { validUntil: getNextMonth() },
                    issuerCertificate: credentialIssuerCertificate,
                    holderKey: holderBinding.jwk,
                    namespaces: {
                      'Leopold-Franzens-University': {
                        degree: 'bachelor',
                      },
                    },
                  })),
                } satisfies OpenId4VciSignMdocCredentials
              }
              throw new Error('Invalid request')
            },
          },
        }),
        tenants: new TenantsModule(),
      },
      '96213c3d7fc8d4d6754c7a0fd969598g',
      global.fetch
    )) as unknown as typeof issuer
    issuer1 = await createTenantForAgent(issuer.agent, 'iTenant1')

    holder = (await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule(),
        inMemory: new InMemoryWalletModule(),
        tenants: new TenantsModule(),
      },
      '96213c3d7fc8d4d6754c7a0fd969598e',
      global.fetch,
      {
        getTrustedIssuersForVerification: trustDids(issuer1.did),
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [
              `-----BEGIN CERTIFICATE-----
MIIBdTCCARugAwIBAgIUHsSmbGuWAVZVXjqoidqAVClGx4YwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQR2VybWFuIFJlZ2lzdHJhcjAeFw0yNTAzMzAxOTU4NTFaFw0y
NjAzMzAxOTU4NTFaMBsxGTAXBgNVBAMMEEdlcm1hbiBSZWdpc3RyYXIwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAASQWCESFd0Ywm9sK87XxqxDP4wOAadEKgcZFVX7
npe3ALFkbjsXYZJsTGhVp0+B5ZtUao2NsyzJCKznPwTz2wJcoz0wOzAaBgNVHREE
EzARgg9mdW5rZS13YWxsZXQuZGUwHQYDVR0OBBYEFMxnKLkGifbTKrxbGXcFXK6R
FQd3MAoGCCqGSM49BAMCA0gAMEUCIQD4RiLJeuVDrEHSvkPiPfBvMxAXRC6PuExo
pUGCFdfNLQIgHGSa5u5ZqUtCrnMiaEageO71rjzBlov0YUH4+6ELioY=
-----END CERTIFICATE-----`,
            ],
          },
        ],
      }
    )) as unknown as typeof holder
    holder1 = await createTenantForAgent(holder.agent, 'hTenant1')

    clearNock = setupNockToExpress(baseUrl, expressApp)
  })

  afterEach(async () => {
    clearNock()

    await issuer.agent.shutdown()
    await holder.agent.shutdown()
  })

  const credentialBindingResolver: OpenId4VciCredentialBindingResolver = ({ supportsJwk, supportedDidMethods }) => {
    // prefer did:key
    if (supportedDidMethods?.includes('did:key')) {
      return {
        method: 'did',
        didUrls: [holder1.verificationMethod.id],
      }
    }

    // otherwise fall back to JWK
    if (supportsJwk) {
      return {
        method: 'jwk',
        keys: [holder1.publicJwk],
      }
    }

    // otherwise throw an error
    throw new CredoError('Issuer does not support did:key or JWK for credential binding')
  }

  it('e2e flow with tenants, issuer endpoints requesting a sd-jwt-vc using authorization code flow', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const authorizationServerKey = await issuer.agent.kms.createKey({
      type: {
        kty: 'EC',
        crv: 'P-256',
      },
    })
    const authorizationServerJwk = Kms.PublicJwk.fromPublicJwk(authorizationServerKey.publicJwk)
    const authorizationServer = new Oauth2AuthorizationServer({
      callbacks: {
        ...getOid4vcCallbacks(issuer.agent.context),

        signJwt: async (_signer, { header, payload }) => {
          const jwsService = issuer.agent.dependencyManager.resolve(JwsService)
          const compact = await jwsService.createJwsCompact(issuer.agent.context, {
            key: { keyId: authorizationServerKey.keyId },
            payload: JwtPayload.fromJson(payload),
            protectedHeaderOptions: {
              ...header,
              jwk: undefined,
              alg: 'ES256',
              kid: 'first',
            },
          })

          return {
            jwt: compact,
            signerJwk: authorizationServerKey.publicJwk as Jwk,
          }
        },
      },
    })

    const app = express()
    app.get('/.well-known/oauth-authorization-server', (_req, res) =>
      res.json({
        jwks_uri: 'http://localhost:4747/jwks.json',
        issuer: 'http://localhost:4747',
        token_endpoint: 'http://localhost:4747/token',
        authorization_endpoint: 'http://localhost:4747/authorize',
        grant_types_supported: [
          authorizationCodeGrantIdentifier,
          preAuthorizedCodeGrantIdentifier,
          refreshTokenGrantIdentifier,
        ],
      } satisfies AuthorizationServerMetadata)
    )
    app.get('/jwks.json', (_req, res) =>
      res.setHeader('Content-Type', 'application/jwk-set+json').send(
        JSON.stringify({
          keys: [{ ...authorizationServerJwk.toJson(), kid: 'first' }],
        })
      )
    )
    app.post('/token', async (_req, res) =>
      res.json(
        await authorizationServer.createAccessTokenResponse({
          authorizationServer: 'http://localhost:4747',
          audience: 'http://localhost:1234/oid4vci/8bc91672-6a32-466c-96ec-6efca8760068',
          refreshToken: true,
          expiresInSeconds: 5000,
          subject: 'something',
          scope: 'UniversityDegreeCredential',
          additionalAccessTokenPayload: {
            issuer_state: 'dbf99eea-0131-48b0-9022-17f7ebe25ea7',
          },
          signer: {
            method: 'jwk',
            publicJwk: authorizationServerJwk.toJson() as Jwk,
            alg: 'ES256',
          },
        })
      )
    )

    const clearNock = setupNockToExpress('http://localhost:4747', app)

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
      authorizationServerConfigs: [
        {
          type: 'direct',
          issuer: 'http://localhost:4747',
        },
      ],
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        authorizationServerUrl: 'http://localhost:4747',
        issuerState: 'dbf99eea-0131-48b0-9022-17f7ebe25ea7',
      },
      version: 'v1',
      generateRefreshTokens: true,
    })

    await issuerTenant.endSession()

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const resolvedAuthorization = await holderTenant.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'foo',
        redirectUri: 'http://localhost:1234/redirect',
        scope: ['UniversityDegreeCredential'],
      }
    )
    if (resolvedAuthorization.authorizationFlow === AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('Not supported')
    }

    // Bind to JWK
    const tokenResponseTenant = await holderTenant.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      // Mock the authorization code flow part,
      code: 'some-authorization-code',
      clientId: 'foo',
      redirectUri: 'http://localhost:1234/redirect',
      codeVerifier: resolvedAuthorization.codeVerifier,
    })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponseTenant,
      credentialBindingResolver,
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.CredentialRequestReceived,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    expect(credentialResponse.deferredCredentials).toHaveLength(1)
    expect(credentialResponse.credentials).toHaveLength(0)
    expect(credentialResponse.deferredCredentials[0].interval).toEqual(1)

    const refreshTokenTenant = await holderTenant.openid4vc.holder.refreshToken({
      issuerMetadata: resolvedCredentialOffer.metadata,
      authorizationServer: tokenResponseTenant.authorizationServer,
      refreshToken: tokenResponseTenant.refreshToken as string,
      dpop: tokenResponseTenant.dpop,
      clientId: 'foo',
    })

    await new Promise((resolve) => setTimeout(resolve, 1000))

    const deferredCredentialResponse = await holderTenant.openid4vc.holder.requestDeferredCredentials({
      ...refreshTokenTenant,
      ...credentialResponse.deferredCredentials[0],
      issuerMetadata: resolvedCredentialOffer.metadata,
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    expect(deferredCredentialResponse.deferredCredentials).toHaveLength(0)
    expect(deferredCredentialResponse.credentials).toHaveLength(1)

    const firstSdJwtVcTenant1 = (deferredCredentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential
    expect(firstSdJwtVcTenant1.payload.vct).toEqual('UniversityDegreeCredential')

    // The issuer rejects a notification id it didn't store with invalid_notification_id
    const notificationId = deferredCredentialResponse.credentials[0].notificationId
    if (!notificationId) throw new Error('Expected notification id')
    await holderTenant.openid4vc.holder.sendNotification({
      accessToken: refreshTokenTenant.accessToken,
      dpop: deferredCredentialResponse.dpop,
      metadata: resolvedCredentialOffer.metadata,
      notificationId,
      notificationEvent: 'credential_accepted',
    })

    await holderTenant.endSession()
    clearNock()
  })

  it('e2e flow with tenants, issuer endpoints requesting a mdoc', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })

    const issuerCertificate = await issuerTenant.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await issuerTenant.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
      ),
      issuer: 'C=DE',
    })
    credentialIssuerCertificate = issuerCertificate

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedMdoc,
      },
    })
    const issuer1Record = await issuerTenant.openid4vc.issuer.getIssuerByIssuerId(openIdIssuerTenant.issuerId)
    expect(issuer1Record.dpopSigningAlgValuesSupported).toEqual(['ES256'])

    expect(issuer1Record.credentialConfigurationsSupported).toEqual({
      universityDegree: {
        format: 'mso_mdoc',
        cryptographic_binding_methods_supported: ['jwk'],
        proof_types_supported: {
          jwt: {
            proof_signing_alg_values_supported: ['ES256', 'EdDSA'],
          },
        },
        doctype: universityDegreeCredentialConfigurationSupportedMdoc.doctype,
        scope: universityDegreeCredentialConfigurationSupportedMdoc.scope,
      },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      // The other tests use v1
      version: 'v1.draft15',
      generateRefreshTokens: true,
    })

    await issuerTenant.endSession()

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.OfferCreated,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })
    holderTenant.config.setTrustedIssuers([{ method: 'x509', issuance: [issuerCertificate.toString('pem')] }])

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    expect(resolvedCredentialOffer.metadata.credentialIssuer?.dpop_signing_alg_values_supported).toEqual(['ES256'])
    expect(resolvedCredentialOffer.offeredCredentialConfigurations).toEqual({
      universityDegree: {
        doctype: 'UniversityDegreeCredential',
        cryptographic_binding_methods_supported: ['jwk'],
        format: 'mso_mdoc',
        scope: universityDegreeCredentialConfigurationSupportedMdoc.scope,
        proof_types_supported: {
          jwt: {
            proof_signing_alg_values_supported: ['ES256', 'EdDSA'],
          },
        },
      },
    })

    expect(resolvedCredentialOffer.credentialOfferPayload.credential_issuer).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}`
    )
    expect(resolvedCredentialOffer.metadata.credentialIssuer?.token_endpoint).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/token`
    )
    expect(resolvedCredentialOffer.metadata.credentialIssuer?.credential_endpoint).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/credential`
    )
    expect(resolvedCredentialOffer.metadata.credentialIssuer?.deferred_credential_endpoint).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/deferred-credential`
    )

    // Bind to JWK
    const tokenResponseTenant = await holderTenant.openid4vc.holder.requestToken({
      resolvedCredentialOffer: resolvedCredentialOffer,
    })

    expect(tokenResponseTenant.accessToken).toBeDefined()
    expect(tokenResponseTenant.refreshToken).toBeDefined()
    expect(tokenResponseTenant.dpop?.jwk).toBeInstanceOf(Kms.PublicJwk)
    const { payload: accessTokenPayload } = Jwt.fromSerializedJwt(tokenResponseTenant.accessToken)

    expect(accessTokenPayload.toJson()).toEqual({
      cnf: {
        jkt: await calculateJwkThumbprint({
          hashAlgorithm: HashAlgorithm.Sha256,
          hashCallback: getOid4vcCallbacks(holderTenant.context).hash,
          jwk: tokenResponseTenant.dpop?.jwk.toJson() as Jwk,
        }),
      },
      'pre-authorized_code':
        resolvedCredentialOffer.credentialOfferPayload.grants?.[preAuthorizedCodeGrantIdentifier]?.[
          'pre-authorized_code'
        ],

      aud: `http://localhost:1234/oid4vci/${openIdIssuerTenant.issuerId}`,
      exp: expect.any(Number),
      iat: expect.any(Number),
      iss: `http://localhost:1234/oid4vci/${openIdIssuerTenant.issuerId}`,
      jti: expect.any(String),
      nbf: undefined,
      sub: expect.stringContaining('credo:'),
    })

    const { payload: refreshTokenPayload } = Jwt.fromSerializedJwt(tokenResponseTenant.refreshToken as string)

    expect(refreshTokenPayload.toJson()).toEqual({
      cnf: {
        jkt: await calculateJwkThumbprint({
          hashAlgorithm: HashAlgorithm.Sha256,
          hashCallback: getOid4vcCallbacks(holderTenant.context).hash,
          jwk: tokenResponseTenant.dpop?.jwk.toJson() as Jwk,
        }),
      },
      'pre-authorized_code':
        resolvedCredentialOffer.credentialOfferPayload.grants?.[preAuthorizedCodeGrantIdentifier]?.[
          'pre-authorized_code'
        ],
      aud: `http://localhost:1234/oid4vci/${openIdIssuerTenant.issuerId}`,
      iss: `http://localhost:1234/oid4vci/${openIdIssuerTenant.issuerId}`,
      exp: expect.any(Number),
    })

    const credentialsTenant1 = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer: resolvedCredentialOffer,
      ...tokenResponseTenant,
      credentialBindingResolver,
    })

    // Wait for all events
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.AccessTokenRequested,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.AccessTokenCreated,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.CredentialRequestReceived,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.CredentialRequestReceived,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    expect(credentialsTenant1.deferredCredentials).toHaveLength(1)
    expect(credentialsTenant1.credentials).toHaveLength(0)
    expect(credentialsTenant1.deferredCredentials[0].interval).toEqual(1)

    const refreshTokenTenant = await holderTenant.openid4vc.holder.refreshToken({
      issuerMetadata: resolvedCredentialOffer.metadata,
      authorizationServer: tokenResponseTenant.authorizationServer,
      refreshToken: tokenResponseTenant.refreshToken as string,
      dpop: tokenResponseTenant.dpop,
      clientId: 'foo',
    })

    await new Promise((resolve) => setTimeout(resolve, 1000))

    const deferredCredentialResponse = await holderTenant.openid4vc.holder.requestDeferredCredentials({
      ...refreshTokenTenant,
      ...credentialsTenant1.deferredCredentials[0],
      issuerMetadata: resolvedCredentialOffer.metadata,
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    expect(deferredCredentialResponse.deferredCredentials).toHaveLength(0)
    expect(deferredCredentialResponse.credentials).toHaveLength(1)

    expect(deferredCredentialResponse.credentials).toHaveLength(1)
    const firstMdoc = (deferredCredentialResponse.credentials[0].record as MdocRecord).firstCredential
    expect(firstMdoc.docType).toEqual('UniversityDegreeCredential')

    await holderTenant.endSession()
  })

  it('holder uses a new response encryption key for each credential and deferred credential request', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const requestEncryptionKey = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
        otherUniversityDegree: universityDegreeCredentialConfigurationSupported,
      },
      credentialRequestEncryption: { required: true, keys: [Kms.PublicJwk.fromKmsKey(requestEncryptionKey)] },
      credentialResponseEncryption: { required: true },
    })

    const { credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree', 'otherUniversityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const deleteKeySpy = vi.spyOn(holderTenant.context.resolve(Kms.KeyManagementApi), 'deleteKey')

    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })
    const [first, second] = credentialResponse.deferredCredentials
    expect(deleteKeySpy).toHaveBeenCalledTimes(2)

    await new Promise((resolve) => setTimeout(resolve, 1000))

    const firstResponse = await holderTenant.openid4vc.holder.requestDeferredCredentials({
      ...tokenResponse,
      ...first,
      issuerMetadata: resolvedCredentialOffer.metadata,
    })
    expect(firstResponse.credentials).toHaveLength(1)
    expect(deleteKeySpy).toHaveBeenCalledTimes(3)

    const secondResponse = await holderTenant.openid4vc.holder.requestDeferredCredentials({
      ...tokenResponse,
      ...second,
      dpop: firstResponse.dpop,
      issuerMetadata: resolvedCredentialOffer.metadata,
    })
    expect(secondResponse.credentials).toHaveLength(1)
    expect(deleteKeySpy).toHaveBeenCalledTimes(4)
    expect(new Set(deleteKeySpy.mock.calls.map(([{ keyId }]) => keyId)).size).toEqual(4)

    deleteKeySpy.mockRestore()
    await holderTenant.endSession()
  })

  it('holder can retry an encrypted deferred credential request after it failed', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const requestEncryptionKey = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
      credentialRequestEncryption: { required: true, keys: [Kms.PublicJwk.fromKmsKey(requestEncryptionKey)] },
      credentialResponseEncryption: { required: true },
    })

    const { credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })
    const [deferred] = credentialResponse.deferredCredentials

    await new Promise((resolve) => setTimeout(resolve, 1000))

    const deleteKeySpy = vi.spyOn(holderTenant.context.resolve(Kms.KeyManagementApi), 'deleteKey')
    await expect(
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...deferred,
        accessToken: 'invalid',
        issuerMetadata: resolvedCredentialOffer.metadata,
      })
    ).rejects.toThrow()
    expect(deleteKeySpy).toHaveBeenCalledTimes(1)

    const retryResponse = await holderTenant.openid4vc.holder.requestDeferredCredentials({
      ...tokenResponse,
      ...deferred,
      issuerMetadata: resolvedCredentialOffer.metadata,
    })
    expect(retryResponse.credentials).toHaveLength(1)
    expect(deleteKeySpy).toHaveBeenCalledTimes(2)

    deleteKeySpy.mockRestore()
    await holderTenant.endSession()
  })

  it('holder does not request an encrypted deferred credential response before OpenID4VCI 1.0, and fails when it is required', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const requestEncryptionKey = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
      credentialRequestEncryption: { required: false, keys: [Kms.PublicJwk.fromKmsKey(requestEncryptionKey)] },
      credentialResponseEncryption: { required: false },
    })

    const { credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
      credentialResponseEncryption: 'preferred',
    })
    const [deferred] = credentialResponse.deferredCredentials
    expect(deferred.credentialResponseEncryption).toEqual('preferred')

    await new Promise((resolve) => setTimeout(resolve, 1000))

    // The issuer answers with a plain JSON response when no response encryption is requested, like
    // an issuer on a version before 1.0 always does
    const createKeySpy = vi.spyOn(holderTenant.context.resolve(Kms.KeyManagementApi), 'createKey')
    const issuerMetadata = { ...resolvedCredentialOffer.metadata, originalDraftVersion: Openid4vciVersion.Draft15 }
    await expect(
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...deferred,
        issuerMetadata,
        credentialResponseEncryption: 'required',
      })
    ).rejects.toThrow("the deferred credential response can't be encrypted")

    const deferredResponse = await holderTenant.openid4vc.holder.requestDeferredCredentials({
      ...tokenResponse,
      ...deferred,
      issuerMetadata,
    })
    expect(deferredResponse.credentials).toHaveLength(1)
    expect(createKeySpy).not.toHaveBeenCalled()

    createKeySpy.mockRestore()
    await holderTenant.endSession()
  })

  it('refresh token can be used before the first credential request, only with its DPoP key', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer, issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
      generateRefreshTokens: true,
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    expect(tokenResponse.dpop).toBeDefined()

    // Simulate a session created before refresh tokens required DPoP. The refresh token's DPoP binding still applies
    const issuanceSessionRepository = issuerTenant.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    const issuanceSessionRecord = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    issuanceSessionRecord.dpop = { required: false }
    await issuanceSessionRepository.update(issuerTenant.context, issuanceSessionRecord)

    const refreshOptions = {
      issuerMetadata: resolvedCredentialOffer.metadata,
      authorizationServer: tokenResponse.authorizationServer,
      refreshToken: tokenResponse.refreshToken as string,
    }

    await expect(holderTenant.openid4vc.holder.refreshToken(refreshOptions)).rejects.toThrow(
      'Missing required DPoP proof'
    )

    const otherDpopKey = await holderTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    await expect(
      holderTenant.openid4vc.holder.refreshToken({
        ...refreshOptions,
        dpop: {
          alg: Kms.KnownJwaSignatureAlgorithms.ES256,
          jwk: Kms.PublicJwk.fromPublicJwk(otherDpopKey.publicJwk),
        },
      })
    ).rejects.toThrow('invalid_dpop_proof')

    const refreshedToken = await holderTenant.openid4vc.holder.refreshToken({
      ...refreshOptions,
      dpop: tokenResponse.dpop,
    })
    expect(refreshedToken.accessToken).toEqual(expect.any(String))

    // A refresh keeps the session state and doesn't emit a state changed event
    const eventsFromAccessTokenCreated: OpenId4VcIssuanceSessionStateChangedEvent[] = []
    issuer.replaySubject
      .subscribe((event) => {
        const { payload } = event as OpenId4VcIssuanceSessionStateChangedEvent
        if (
          event.type === OpenId4VcIssuerEvents.IssuanceSessionStateChanged &&
          payload.issuanceSession.id === issuanceSession.id &&
          payload.previousState === OpenId4VcIssuanceSessionState.AccessTokenCreated
        ) {
          eventsFromAccessTokenCreated.push(event as OpenId4VcIssuanceSessionStateChangedEvent)
        }
      })
      .unsubscribe()
    expect(eventsFromAccessTokenCreated).toHaveLength(0)

    await holderTenant.endSession()
  })

  it('refresh token is verified before the session lookup, and an expired session is not changed', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer, issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
      generateRefreshTokens: true,
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const refreshOptions = {
      issuerMetadata: resolvedCredentialOffer.metadata,
      authorizationServer: tokenResponse.authorizationServer,
      dpop: tokenResponse.dpop,
    }

    // Unsigned token that only knows the pre-authorized code from the offer
    const credentialIssuer = resolvedCredentialOffer.metadata.credentialIssuer.credential_issuer
    const forgedRefreshToken = [
      { typ: 'credo+refresh_token', alg: 'ES256' },
      {
        iss: credentialIssuer,
        aud: credentialIssuer,
        exp: Math.floor(Date.now() / 1000) + 3600,
        'pre-authorized_code': issuanceSession.preAuthorizedCode,
      },
    ]
      .map((part) => JsonEncoder.toBase64Url(part))
      .concat('c2lnbmF0dXJl')
      .join('.')

    await expect(
      holderTenant.openid4vc.holder.refreshToken({ ...refreshOptions, refreshToken: forgedRefreshToken })
    ).rejects.toThrow('Invalid refresh token')

    const issuanceSessionRepository = issuerTenant.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    const sessionRecord = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    sessionRecord.expiresAt = new Date(Date.now() - 1000)
    await issuanceSessionRepository.update(issuerTenant.context, sessionRecord)

    await expect(
      holderTenant.openid4vc.holder.refreshToken({ ...refreshOptions, refreshToken: forgedRefreshToken })
    ).rejects.toThrow('Invalid refresh token')
    await expect(
      holderTenant.openid4vc.holder.refreshToken({
        ...refreshOptions,
        refreshToken: tokenResponse.refreshToken as string,
      })
    ).rejects.toThrow('Session expired')

    const sessionAfterRefresh = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    expect(sessionAfterRefresh.state).toEqual(OpenId4VcIssuanceSessionState.AccessTokenCreated)
    expect(sessionAfterRefresh.errorMessage).toBeUndefined()

    await holderTenant.endSession()
  })

  it('deferred credential request for an expired session is rejected without changing the session', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer, issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })
    expect(credentialResponse.deferredCredentials).toHaveLength(1)

    const issuanceSessionRepository = issuerTenant.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    const sessionRecord = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    const stateBeforeExpiry = sessionRecord.state
    sessionRecord.expiresAt = new Date(Date.now() - 1000)
    await issuanceSessionRepository.update(issuerTenant.context, sessionRecord)

    await expect(
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...credentialResponse.deferredCredentials[0],
        issuerMetadata: resolvedCredentialOffer.metadata,
      })
    ).rejects.toThrow('Session expired')

    const sessionAfterRequest = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    expect(sessionAfterRequest.state).toEqual(stateBeforeExpiry)
    expect(sessionAfterRequest.errorMessage).toBeUndefined()

    await holderTenant.endSession()
  })

  it('issues a deferred credential once for concurrent deferred credential requests', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer, issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })
    expect(credentialResponse.deferredCredentials).toHaveLength(1)

    // Wait for the deferral interval
    await new Promise((resolve) => setTimeout(resolve, 1000))

    const requestDeferredCredentials = () =>
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...credentialResponse.deferredCredentials[0],
        issuerMetadata: resolvedCredentialOffer.metadata,
      })
    const results = await Promise.allSettled([requestDeferredCredentials(), requestDeferredCredentials()])

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])

    // The rejected request doesn't change the completed session
    const { state, issuedCredentials, transactions } = await issuerTenant.openid4vc.issuer.getIssuanceSessionById(
      issuanceSession.id
    )
    expect(state).toBe(OpenId4VcIssuanceSessionState.Completed)
    expect(issuedCredentials).toEqual(['universityDegree'])
    expect(transactions).toEqual([])

    await holderTenant.endSession()
  })

  it('keeps the session after a deferred credential request for an unknown transaction', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer, issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })

    // Wait for the deferral interval
    await new Promise((resolve) => setTimeout(resolve, 1000))

    const requestDeferredCredentials = (transactionId: string) =>
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...credentialResponse.deferredCredentials[0],
        transactionId,
        issuerMetadata: resolvedCredentialOffer.metadata,
      })

    await expect(requestDeferredCredentials('unknown-transaction-id')).rejects.toThrow('invalid_transaction_id')
    const sessionAfterError = await issuerTenant.openid4vc.issuer.getIssuanceSessionById(issuanceSession.id)
    expect(sessionAfterError.state).toBe(OpenId4VcIssuanceSessionState.CredentialRequestReceived)

    await requestDeferredCredentials(credentialResponse.deferredCredentials[0].transactionId)
    const completedSession = await issuerTenant.openid4vc.issuer.getIssuanceSessionById(issuanceSession.id)
    expect(completedSession.state).toBe(OpenId4VcIssuanceSessionState.Completed)

    await holderTenant.endSession()
  })

  it('responds to a deferred credential request with an access token for another subject as if the session does not exist', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
      generateRefreshTokens: true,
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })

    // A refresh binds the session to the subject of the new access token
    await holderTenant.openid4vc.holder.refreshToken({
      issuerMetadata: resolvedCredentialOffer.metadata,
      authorizationServer: tokenResponse.authorizationServer,
      dpop: tokenResponse.dpop,
      refreshToken: tokenResponse.refreshToken as string,
    })

    await expect(
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...credentialResponse.deferredCredentials[0],
        issuerMetadata: resolvedCredentialOffer.metadata,
      })
    ).rejects.toThrow('invalid_transaction_id')

    await holderTenant.endSession()
  })

  it('denies a deferred credential request for a session that can no longer issue', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const { credentialOffer, issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })

    const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    const credentialResponse = await holderTenant.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })

    const issuanceSessionRepository = issuerTenant.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    const sessionRecord = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    sessionRecord.state = OpenId4VcIssuanceSessionState.Error
    await issuanceSessionRepository.update(issuerTenant.context, sessionRecord)

    await expect(
      holderTenant.openid4vc.holder.requestDeferredCredentials({
        ...tokenResponse,
        ...credentialResponse.deferredCredentials[0],
        issuerMetadata: resolvedCredentialOffer.metadata,
      })
    ).rejects.toThrow('credential_request_denied')

    await holderTenant.endSession()
  })

  it('refresh tokens are only issued with DPoP', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    await expect(
      issuerTenant.openid4vc.issuer.createCredentialOffer({
        issuerId: openIdIssuerTenant.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        generateRefreshTokens: true,
        authorization: { requireDpop: false },
      })
    ).rejects.toThrow('Refresh tokens can only be generated when DPoP is required')

    const { issuanceSession } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
      generateRefreshTokens: true,
    })

    // Simulate a session created before refresh tokens required DPoP
    const issuanceSessionRepository = issuerTenant.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    const issuanceSessionRecord = await issuanceSessionRepository.getById(issuerTenant.context, issuanceSession.id)
    issuanceSessionRecord.dpop = { required: false }
    await issuanceSessionRepository.update(issuerTenant.context, issuanceSessionRecord)

    const tokenResponse = await fetch(`${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: preAuthorizedCodeGrantIdentifier,
        'pre-authorized_code': issuanceSession.preAuthorizedCode as string,
      }).toString(),
    })
    expect(tokenResponse.status).toBe(200)

    const tokenResponseBody = (await tokenResponse.json()) as Record<string, unknown>
    expect(tokenResponseBody).toMatchObject({ access_token: expect.any(String), token_type: 'Bearer' })
    expect(tokenResponseBody.refresh_token).toBeUndefined()

    await issuerTenant.endSession()
  })

  it('refresh tokens can be enabled in the module config and disabled per session', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.openid4vc.issuer.createIssuer({
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const issuerConfig = issuer.agent.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
    vi.spyOn(issuerConfig, 'generateRefreshTokens', 'get').mockReturnValue(true)

    const requestToken = async (generateRefreshTokens?: boolean) => {
      const { credentialOffer } = await issuerTenant.openid4vc.issuer.createCredentialOffer({
        issuerId: openIdIssuerTenant.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        generateRefreshTokens,
      })
      const resolvedCredentialOffer = await holderTenant.openid4vc.holder.resolveCredentialOffer(credentialOffer)
      return holderTenant.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    }

    expect((await requestToken()).refreshToken).toEqual(expect.any(String))
    expect((await requestToken(false)).refreshToken).toBeUndefined()

    await expect(
      issuerTenant.openid4vc.issuer.createCredentialOffer({
        issuerId: openIdIssuerTenant.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        authorization: { requireDpop: false },
      })
    ).rejects.toThrow('Refresh tokens can only be generated when DPoP is required')

    // An external authorization server issues the tokens, so refresh tokens don't apply
    const externalAuthorizationServerIssuer = await issuerTenant.openid4vc.issuer.createIssuer({
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
      authorizationServerConfigs: [{ type: 'direct', issuer: 'http://localhost:4747' }],
    })
    await expect(
      issuerTenant.openid4vc.issuer.createCredentialOffer({
        issuerId: externalAuthorizationServerIssuer.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        authorizationCodeFlowConfig: { authorizationServerUrl: 'http://localhost:4747' },
        authorization: { requireDpop: false },
      })
    ).resolves.toBeDefined()

    await holderTenant.endSession()
    await issuerTenant.endSession()
  })
})
