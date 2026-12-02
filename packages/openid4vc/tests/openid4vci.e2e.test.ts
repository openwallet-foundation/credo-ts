import type { AgentContext, MdocRecord, SdJwtVcRecord } from '@credo-ts/core'
import {
  ClaimFormat,
  CredoError,
  DidsApi,
  JweService,
  JwsService,
  Jwt,
  JwtPayload,
  Kms,
  TypedArrayEncoder,
  X509Certificate,
  X509Module,
} from '@credo-ts/core'
import type { AuthorizationServerMetadata, Jwk } from '@openid4vc/oauth2'
import {
  calculateJwkThumbprint,
  createDpopHeadersForRequest,
  HashAlgorithm,
  Oauth2AuthorizationServer,
  Oauth2Error,
  Oauth2ResourceServer,
  preAuthorizedCodeGrantIdentifier,
} from '@openid4vc/oauth2'
import { AuthorizationFlow, Openid4vciClient } from '@openid4vc/openid4vci'
import express, { type Express } from 'express'
import { InMemoryWalletModule } from '../../../tests/InMemoryWalletModule'
import { setupNockToExpress } from '../../../tests/nockToExpress'
import { TenantsModule } from '../../tenants/src'
import { TenantSessionCoordinator } from '../../tenants/src/context/TenantSessionCoordinator'
import type {
  OpenId4VcIssuerModuleConfigOptions,
  OpenId4VciCredentialConfigurationSupportedWithFormats,
  OpenId4VciIssuerCredentialConfigurationsSupported,
  OpenId4VciIssuerInfo,
  OpenId4VciSignMdocCredentials,
} from '../src'
import {
  OpenId4VcIssuanceSessionState,
  OpenId4VcIssuerModuleConfig,
  OpenId4VcIssuerService,
  OpenId4VciCredentialFormatProfile,
  OpenId4VcModule,
} from '../src'
import type { OpenId4VciCredentialBindingResolver, OpenId4VciDpopRequestOptions } from '../src/openid4vc-holder'
import { OpenId4VcIssuerRepository } from '../src/openid4vc-issuer/repository'
import { getOid4vcCallbacks } from '../src/shared/callbacks'
import type { AgentType, TenantType } from './utils'
import { createAgentFromModules, createTenantForAgent, waitForCredentialIssuanceSessionRecordSubject } from './utils'
import {
  universityDegreeCredentialConfigurationSupported,
  universityDegreeCredentialConfigurationSupportedBearer,
  universityDegreeCredentialConfigurationSupportedJwkOnly,
  universityDegreeCredentialConfigurationSupportedMdoc,
} from './utilsVci'

const serverPort = 1234
const baseUrl = `http://localhost:${serverPort}`
const issuanceBaseUrl = `${baseUrl}/oid4vci`

// Create ISO 18013-5 compliant root and leaf certificates
const getDpopAuthorizationHeaders = async (
  agentContext: AgentContext,
  url: string,
  { accessToken, dpop }: { accessToken: string; dpop?: OpenId4VciDpopRequestOptions }
) => {
  if (!dpop) throw new Error('Expected a DPoP-bound access token')

  return {
    Authorization: `DPoP ${accessToken}`,
    ...(await createDpopHeadersForRequest({
      request: { method: 'POST', url },
      accessToken,
      callbacks: getOid4vcCallbacks(agentContext),
      signer: { method: 'jwk', alg: dpop.alg, publicJwk: dpop.jwk.toJson() as Jwk },
    })),
  }
}

const getNextMonth = () => {
  const now = new Date()
  let nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  if (now.getMonth() === 11) {
    nextMonth = new Date(now.getFullYear() + 1, 0, 1)
  }
  return nextMonth
}

describe('OpenId4Vc', () => {
  let expressApp: Express
  let clearNock: () => void

  let issuer: AgentType<{
    openid4vc: OpenId4VcModule<OpenId4VcIssuerModuleConfigOptions, undefined>
    tenants: TenantsModule<{ openid4vc: OpenId4VcModule<OpenId4VcIssuerModuleConfigOptions, undefined> }>
    x509: X509Module
  }>
  let issuer1: TenantType

  let holder: AgentType<{
    openid4vc: OpenId4VcModule<undefined, undefined>
    tenants: TenantsModule<{ openid4vc: OpenId4VcModule<undefined, undefined> }>
  }>
  let holder1: TenantType

  let credentialIssuerCertificate: X509Certificate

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
            credentialRequestToCredentialMapper: async ({
              agentContext,
              credentialRequest,
              holderBinding,
              credentialConfiguration,
            }) => {
              // We sign the request with the first did:key did we have
              const didsApi = agentContext.dependencyManager.resolve(DidsApi)
              const [firstDidKeyDid] = await didsApi.getCreatedDids({ method: 'key' })
              const didDocument = await didsApi.resolveDidDocument(firstDidKeyDid.did)
              const verificationMethod = didDocument.verificationMethod?.[0]
              if (!verificationMethod) {
                throw new Error('No verification method found')
              }
              if (!holderBinding) {
                if (
                  credentialConfiguration.format === OpenId4VciCredentialFormatProfile.SdJwtDc &&
                  credentialConfiguration.vct
                ) {
                  return {
                    type: 'credentials',
                    format: 'dc+sd-jwt',
                    credentials: [
                      {
                        payload: { vct: credentialConfiguration.vct, university: 'innsbruck', degree: 'bachelor' },
                        issuer: { method: 'did', didUrl: verificationMethod.id },
                        disclosureFrame: { _sd: ['university', 'degree'] },
                      },
                    ],
                  }
                }

                throw new Error('Expected holder binding in credential request mapper')
              }

              if (
                (credentialConfiguration.format === OpenId4VciCredentialFormatProfile.SdJwtVc ||
                  credentialConfiguration.format === OpenId4VciCredentialFormatProfile.SdJwtDc) &&
                credentialConfiguration.vct
              ) {
                return {
                  type: 'credentials',
                  format: 'dc+sd-jwt',
                  credentials: holderBinding.keys.map((holderBinding) => ({
                    payload: { vct: credentialConfiguration.vct, university: 'innsbruck', degree: 'bachelor' },
                    holder: holderBinding,
                    issuer: {
                      method: 'did',
                      didUrl: verificationMethod.id,
                    },
                    disclosureFrame: { _sd: ['university', 'degree'] },
                  })),
                }
              }

              if (credentialRequest.format === 'mso_mdoc') {
                return {
                  type: 'credentials',
                  format: ClaimFormat.MsoMdoc,
                  credentials: holderBinding.keys.map((holderBinding) => ({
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
        x509: new X509Module({
          trustedCertificates: [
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
        }),
      },
      '96213c3d7fc8d4d6754c7a0fd969598e',
      global.fetch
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

  it('publishes issuer info in JSON and signed metadata and exposes it to the holder', async () => {
    const issuerInfo: OpenId4VciIssuerInfo = [{ format: 'registration_cert', data: 'registration.certificate.jwt' }]
    const key = await issuer.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate = await issuer.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(key.publicJwk),
      issuer: 'CN=Credential Issuer',
    })
    certificate.keyId = key.keyId

    const created = await issuer.agent.openid4vc.issuer.createIssuer({
      credentialConfigurationsSupported: { universityDegree: universityDegreeCredentialConfigurationSupported },
      issuerInfo,
      metadataSigner: { method: 'x5c', x5c: [certificate] },
    })
    const metadataUrl = `${baseUrl}/.well-known/openid-credential-issuer/oid4vci/${created.issuerId}`
    const jsonResponse = await fetch(metadataUrl, { headers: { Accept: 'application/json' } })
    expect(jsonResponse.status).toBe(200)
    expect(await jsonResponse.json()).toMatchObject({ issuer_info: issuerInfo })

    const signedResponse = await fetch(metadataUrl, { headers: { Accept: 'application/jwt' } })
    expect(signedResponse.status).toBe(200)
    const signedMetadata = Jwt.fromSerializedJwt(await signedResponse.text())
    expect(signedMetadata.header.x5c).toEqual([certificate.toString('base64')])
    expect(signedMetadata.payload.additionalClaims.issuer_info).toEqual(issuerInfo)

    const issuerUrl = `${issuanceBaseUrl}/${created.issuerId}`
    await expect(holder.agent.openid4vc.holder.resolveIssuerMetadata(issuerUrl)).rejects.toThrow(
      'No trusted certificate was found'
    )
    await expect(
      holder.agent.openid4vc.holder.resolveIssuerMetadata(issuerUrl, { signedMetadata: 'required' })
    ).rejects.toThrow('No trusted certificate was found')
    const unsignedMetadata = await holder.agent.openid4vc.holder.resolveIssuerMetadata(issuerUrl, {
      signedMetadata: 'disallowed',
    })
    expect(unsignedMetadata.credentialIssuer.issuer_info).toEqual(issuerInfo)

    holder.agent.x509.config.addTrustedCertificate(certificate)
    const metadata = await holder.agent.openid4vc.holder.resolveIssuerMetadata(
      `${issuanceBaseUrl}/${created.issuerId}`,
      {
        signedMetadata: 'required',
      }
    )
    expect(metadata.credentialIssuer.issuer_info).toEqual(issuerInfo)

    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: created.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolved = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    expect(resolved.metadata.credentialIssuer.issuer_info).toEqual(issuerInfo)
  })

  it('returns 404 for unknown issuers and 413 when the request body exceeds the limit', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const { issuerId } = await issuerTenant.openid4vc.issuer.createIssuer({
      credentialConfigurationsSupported: { universityDegree: universityDegreeCredentialConfigurationSupported },
    })
    await issuerTenant.endSession()

    const postLargeBody = (url: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: 'a'.repeat(1024 * 1024) }),
      })

    const warnSpy = vi.spyOn(issuer.agent.config.logger, 'warn')
    expect((await postLargeBody(issuanceBaseUrl)).status).toBe(404)
    expect((await postLargeBody(`${issuanceBaseUrl}/unknown-issuer/token`)).status).toBe(404)

    const response = await postLargeBody(`${issuanceBaseUrl}/${issuerId}/token`)
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      error: 'invalid_request',
      message: 'The request body exceeds the maximum allowed limit.',
    })

    const sessionCoordinator = issuer.agent.dependencyManager.resolve(TenantSessionCoordinator)
    await vi.waitFor(() => expect(sessionCoordinator.getSessionCountForTenant(issuer1.tenantId)).toBe(0))
    // The router must end the session itself, not the fallback after the response
    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('was not ended by the router'))
    warnSpy.mockRestore()
  })

  it('ends the tenant session after serving signed issuer metadata', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const key = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate = await issuerTenant.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(key.publicJwk),
      issuer: 'CN=Credential Issuer',
    })
    certificate.keyId = key.keyId

    const { issuerId } = await issuerTenant.openid4vc.issuer.createIssuer({
      credentialConfigurationsSupported: { universityDegree: universityDegreeCredentialConfigurationSupported },
      metadataSigner: { method: 'x5c', x5c: [certificate] },
    })
    await issuerTenant.endSession()

    const metadataUrl = `${baseUrl}/.well-known/openid-credential-issuer/oid4vci/${issuerId}`
    for (let i = 0; i < 3; i++) {
      const response = await fetch(metadataUrl, { headers: { Accept: 'application/jwt' } })
      expect(response.status).toBe(200)
    }

    const sessionCoordinator = issuer.agent.dependencyManager.resolve(TenantSessionCoordinator)
    await vi.waitFor(() => expect(sessionCoordinator.getSessionCountForTenant(issuer1.tenantId)).toBe(0))
  })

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
      version: 'v1.draft15',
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
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    const firstSdJwtVcTenant1 = (credentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential

    // KMS key id should not be defined for did-based credentials
    expect(firstSdJwtVcTenant1.holder?.method).toEqual('did')
    expect(firstSdJwtVcTenant1.kmsKeyId).toBeUndefined()

    expect(firstSdJwtVcTenant1.payload.vct).toEqual('UniversityDegreeCredential')

    await holderTenant.endSession()
    clearNock()
  })

  it('e2e flow with tenants, issuer endpoints requesting a sd-jwt-vc using pre-authorized code flow', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1.draft15',
    })

    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    // Bind to JWK
    const tokenResponseTenant = await holderTenant.modules.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
    })
    const bindingKey = Kms.PublicJwk.fromPublicJwk(holder1.publicJwk.toJson())
    bindingKey.kmsBackend = (await holderTenant.kms.getPublicKey({ keyId: bindingKey.keyId })).backend
    const sign = vi.spyOn(holderTenant.context.resolve(Kms.KeyManagementApi), 'sign')
    const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponseTenant,
      credentialBindingResolver: () => ({ method: 'jwk', keys: [bindingKey] }),
    })
    // The proof of possession is signed on the backend of the binding key, without looking the key up
    expect(sign).toHaveBeenCalledWith(
      expect.objectContaining({ keyId: bindingKey.keyId, backend: bindingKey.kmsBackend })
    )
    sign.mockRestore()

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    const firstSdJwtVcTenant1 = (credentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential

    // KMS key id Must be defined for jwk-based credentials
    expect(firstSdJwtVcTenant1.holder?.method).toEqual('jwk')
    expect(firstSdJwtVcTenant1.kmsKeyId).toBeDefined()
    expect(firstSdJwtVcTenant1.kmsBackend).toEqual(bindingKey.kmsBackend)

    expect(firstSdJwtVcTenant1.payload.vct).toEqual('UniversityDegreeCredential')

    clearNock()
  })

  it('issuer endpoints respond with spec compliant status codes and metadata', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })
    const issuerUrl = `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}`

    const metadataResponse = await fetch(`${issuerUrl}/.well-known/oauth-authorization-server`)
    expect(await metadataResponse.json()).toMatchObject({ response_types_supported: ['code'] })

    const unauthenticatedResponse = await fetch(`${issuerUrl}/credential`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential_configuration_id: 'universityDegree' }),
    })
    expect(unauthenticatedResponse.status).toBe(401)
    expect(unauthenticatedResponse.headers.get('WWW-Authenticate')).toContain('Bearer')

    const { credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1.draft15',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    expect(tokenResponse.dpop).toBeDefined()

    const unknownConfigurationResponse = await fetch(`${issuerUrl}/credential`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await getDpopAuthorizationHeaders(holderTenant.context, `${issuerUrl}/credential`, tokenResponse)),
      },
      body: JSON.stringify({
        credential_configuration_id: 'not-offered',
        proof: { proof_type: 'jwt', jwt: 'ey.ey.S' },
      }),
    })
    expect(unknownConfigurationResponse.status).toBe(400)
    expect(await unknownConfigurationResponse.json()).toMatchObject({ error: expect.any(String) })

    clearNock()
  })

  it('requires dpop by default and only accepts the configured dpop signing algorithms', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })
    const issuerUrl = `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}`
    const tokenEndpoint = `${issuerUrl}/token`

    const getDpopSigningAlgValuesSupported = async () =>
      (
        (await (
          await fetch(`${issuerUrl}/.well-known/oauth-authorization-server`)
        ).json()) as AuthorizationServerMetadata
      ).dpop_signing_alg_values_supported

    expect(await getDpopSigningAlgValuesSupported()).toEqual(
      issuerTenant.kms.supportedJwaSignatureAlgorithms({ operation: 'verify' })
    )

    const issuerConfig = issuer.agent.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
    vi.spyOn(issuerConfig, 'dpopSigningAlgValuesSupported', 'get').mockReturnValue([
      Kms.KnownJwaSignatureAlgorithms.ES256,
      Kms.KnownJwaSignatureAlgorithms.EdDSA,
    ])
    expect(await getDpopSigningAlgValuesSupported()).toEqual(['ES256', 'EdDSA'])

    const { issuanceSession } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const requestAccessToken = async (signer?: { alg: string; publicJwk: Kms.KmsJwkPublic }) =>
      fetch(tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(signer
            ? await createDpopHeadersForRequest({
                request: { method: 'POST', url: tokenEndpoint },
                callbacks: getOid4vcCallbacks(holderTenant.context),
                signer: { method: 'jwk', alg: signer.alg, publicJwk: signer.publicJwk as Jwk },
              })
            : {}),
        },
        body: new URLSearchParams({
          grant_type: preAuthorizedCodeGrantIdentifier,
          'pre-authorized_code': issuanceSession.preAuthorizedCode as string,
        }).toString(),
      })

    const missingDpopResponse = await requestAccessToken()
    expect(missingDpopResponse.status).toBe(400)
    expect(await missingDpopResponse.json()).toEqual({
      error: 'invalid_dpop_proof',
      error_description: 'Missing required DPoP proof',
    })

    openIdIssuerTenant.dpopSigningAlgValuesSupported = [Kms.KnownJwaSignatureAlgorithms.ES256]
    await issuerTenant.modules.openid4vc.issuer.updateIssuer(openIdIssuerTenant)
    expect(await getDpopSigningAlgValuesSupported()).toEqual(['ES256'])

    const ed25519Key = await holderTenant.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const unsupportedAlgResponse = await requestAccessToken({ alg: 'EdDSA', publicJwk: ed25519Key.publicJwk })
    expect(unsupportedAlgResponse.status).toBe(400)
    expect(await unsupportedAlgResponse.json()).toMatchObject({ error: 'invalid_dpop_proof' })

    const p256Key = await holderTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const accessTokenResponse = await requestAccessToken({ alg: 'ES256', publicJwk: p256Key.publicJwk })
    expect(accessTokenResponse.status).toBe(200)
    expect(await accessTokenResponse.json()).toMatchObject({ token_type: 'DPoP' })

    await holderTenant.endSession()
    await issuerTenant.endSession()
  })

  it('e2e flow with tenants, issuer endpoints requesting a mdoc', async () => {
    const issuerTenant1 = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })

    const issuerCertificate = await issuerTenant1.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await issuerTenant1.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
      ),
      issuer: 'C=DE',
    })
    credentialIssuerCertificate = issuerCertificate

    const openIdIssuerTenant1 = await issuerTenant1.openid4vc.issuer.createIssuer({
      dpopSigningAlgValuesSupported: [Kms.KnownJwaSignatureAlgorithms.ES256],
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedMdoc,
      },
    })
    const issuer1Record = await issuerTenant1.openid4vc.issuer.getIssuerByIssuerId(openIdIssuerTenant1.issuerId)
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

    const { issuanceSession: issuanceSession1, credentialOffer: credentialOffer1 } =
      await issuerTenant1.openid4vc.issuer.createCredentialOffer({
        issuerId: openIdIssuerTenant1.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        version: 'v1.draft15',
      })

    await issuerTenant1.endSession()

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.OfferCreated,
      issuanceSessionId: issuanceSession1.id,
      contextCorrelationId: issuerTenant1.context.contextCorrelationId,
    })

    const holderTenant1 = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })
    holderTenant1.x509.config.setTrustedCertificates([issuerCertificate.toString('pem')])

    const resolvedCredentialOffer1 = await holderTenant1.openid4vc.holder.resolveCredentialOffer(credentialOffer1)

    expect(resolvedCredentialOffer1.metadata.credentialIssuer?.dpop_signing_alg_values_supported).toEqual(['ES256'])
    expect(resolvedCredentialOffer1.offeredCredentialConfigurations).toEqual({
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

    expect(resolvedCredentialOffer1.credentialOfferPayload.credential_issuer).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant1.issuerId}`
    )
    expect(resolvedCredentialOffer1.metadata.credentialIssuer?.token_endpoint).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant1.issuerId}/token`
    )
    expect(resolvedCredentialOffer1.metadata.credentialIssuer?.credential_endpoint).toEqual(
      `${issuanceBaseUrl}/${openIdIssuerTenant1.issuerId}/credential`
    )

    // Bind to JWK
    const tokenResponseTenant1 = await holderTenant1.openid4vc.holder.requestToken({
      resolvedCredentialOffer: resolvedCredentialOffer1,
    })

    expect(tokenResponseTenant1.accessToken).toBeDefined()
    expect(tokenResponseTenant1.dpop?.jwk).toBeInstanceOf(Kms.PublicJwk)
    const { header, payload } = Jwt.fromSerializedJwt(tokenResponseTenant1.accessToken)

    // The kid is the jwk thumbprint of the access token key, not its KMS key id
    expect(header).toEqual({
      typ: 'at+jwt',
      alg: 'EdDSA',
      kid: await calculateJwkThumbprint({
        hashAlgorithm: HashAlgorithm.Sha256,
        hashCallback: getOid4vcCallbacks(holderTenant1.context).hash,
        jwk: openIdIssuerTenant1.accessTokenKey?.publicJwk as Jwk,
      }),
    })

    expect(payload.toJson()).toEqual({
      cnf: {
        jkt: await calculateJwkThumbprint({
          hashAlgorithm: HashAlgorithm.Sha256,
          hashCallback: getOid4vcCallbacks(holderTenant1.context).hash,
          jwk: tokenResponseTenant1.dpop?.jwk.toJson() as Jwk,
        }),
      },
      'pre-authorized_code':
        resolvedCredentialOffer1.credentialOfferPayload.grants?.[preAuthorizedCodeGrantIdentifier]?.[
          'pre-authorized_code'
        ],

      aud: `http://localhost:1234/oid4vci/${openIdIssuerTenant1.issuerId}`,
      exp: expect.any(Number),
      iat: expect.any(Number),
      iss: `http://localhost:1234/oid4vci/${openIdIssuerTenant1.issuerId}`,
      jti: expect.any(String),
      nbf: undefined,
      sub: expect.stringContaining('credo:'),
    })

    const credentialsTenant1 = await holderTenant1.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer: resolvedCredentialOffer1,
      ...tokenResponseTenant1,
      credentialBindingResolver,
    })

    // Wait for all events
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.AccessTokenRequested,
      issuanceSessionId: issuanceSession1.id,
      contextCorrelationId: issuerTenant1.context.contextCorrelationId,
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.AccessTokenCreated,
      issuanceSessionId: issuanceSession1.id,
      contextCorrelationId: issuerTenant1.context.contextCorrelationId,
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.CredentialRequestReceived,
      issuanceSessionId: issuanceSession1.id,
      contextCorrelationId: issuerTenant1.context.contextCorrelationId,
    })
    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession1.id,
      contextCorrelationId: issuerTenant1.context.contextCorrelationId,
    })

    expect(credentialsTenant1.credentials).toHaveLength(1)
    const firstMdoc = (credentialsTenant1.credentials[0].record as MdocRecord).firstCredential
    expect(firstMdoc.docType).toEqual('UniversityDegreeCredential')

    await holderTenant1.endSession()
  })

  it('credential and deferred credential endpoints decrypt encrypted requests', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const requestEncryptionKey = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
      credentialRequestEncryption: { keys: [Kms.PublicJwk.fromKmsKey(requestEncryptionKey)] },
    })
    const issuerUrl = `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}`

    const { credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const { kid: _, ...requestEncryptionPublicJwk } = requestEncryptionKey.publicJwk
    // The metadata publishes the jwk thumbprint as kid, not the KMS key id
    const advertisedRequestEncryptionJwk = {
      ...requestEncryptionPublicJwk,
      kid: await calculateJwkThumbprint({
        hashAlgorithm: HashAlgorithm.Sha256,
        hashCallback: getOid4vcCallbacks(holderTenant.context).hash,
        jwk: requestEncryptionPublicJwk as Jwk,
      }),
      alg: 'ECDH-ES',
      use: 'enc',
    }
    expect(resolvedCredentialOffer.metadata.credentialIssuer.credential_request_encryption).toMatchObject({
      jwks: { keys: [advertisedRequestEncryptionJwk] },
      encryption_required: false,
    })
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const encrypt = async (publicJwk: Jwk, payload: object) =>
      (
        await getOid4vcCallbacks(holderTenant.context).encryptJwe(
          { method: 'jwk', publicJwk, alg: 'ECDH-ES', enc: 'A256GCM' },
          JSON.stringify(payload)
        )
      ).jwe
    const post = async (path: string, body: string) =>
      fetch(`${issuerUrl}/${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/jwt',
          ...(await getDpopAuthorizationHeaders(holderTenant.context, `${issuerUrl}/${path}`, tokenResponse)),
        },
        body,
      })

    const decryptedResponse = await post(
      'credential',
      await encrypt(advertisedRequestEncryptionJwk as Jwk, {
        credential_identifier: 'never-granted',
        proofs: { jwt: ['ey.ey.S'] },
      })
    )
    expect(decryptedResponse.status).toBe(400)
    expect(await decryptedResponse.json()).toMatchObject({ error: 'unknown_credential_identifier' })

    const otherKey = await holderTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    for (const path of ['credential', 'deferred-credential']) {
      const response = await post(path, await encrypt(otherKey.publicJwk as Jwk, { transaction_id: 'a' }))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_encryption_parameters' })
    }

    const { c_nonce } = (await (await fetch(`${issuerUrl}/nonce`, { method: 'POST' })).json()) as { c_nonce: string }
    const holderKey = await holderTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const { jwt } = await new Openid4vciClient({
      callbacks: getOid4vcCallbacks(holderTenant.context),
    }).createCredentialRequestJwtProof({
      issuerMetadata: resolvedCredentialOffer.metadata,
      credentialConfigurationId: 'universityDegree',
      nonce: c_nonce,
      signer: { method: 'jwk', alg: 'ES256', publicJwk: holderKey.publicJwk as Jwk },
    })
    const responseEncryptionKey = await holderTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const credentialResponse = await post(
      'credential',
      await encrypt(advertisedRequestEncryptionJwk as Jwk, {
        credential_configuration_id: 'universityDegree',
        proofs: { jwt: [jwt] },
        credential_response_encryption: {
          jwk: { ...responseEncryptionKey.publicJwk, alg: 'ECDH-ES' },
          enc: 'A256GCM',
        },
      })
    )
    expect(credentialResponse.status).toBe(200)
    expect(credentialResponse.headers.get('Content-Type')).toContain('application/jwt')
    const decryptedCredentialResponse = await getOid4vcCallbacks(holderTenant.context).decryptJwe(
      await credentialResponse.text(),
      { jwk: responseEncryptionKey.publicJwk as Jwk }
    )
    if (!decryptedCredentialResponse.decrypted) throw new Error('Unable to decrypt the credential response')
    expect(JSON.parse(decryptedCredentialResponse.payload).credentials).toHaveLength(1)

    await holderTenant.endSession()
  })

  it('holder encrypts the credential request and response when the issuer requires it', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const requestEncryptionKey = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
      credentialRequestEncryption: { required: true, keys: [Kms.PublicJwk.fromKmsKey(requestEncryptionKey)] },
      credentialResponseEncryption: { required: true },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })
    expect(credentialResponse.credentials).toHaveLength(1)
    expect((credentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential.payload.vct).toEqual(
      'UniversityDegreeCredential'
    )

    await holderTenant.endSession()
  })

  it('holder requests an encrypted credential response when asked to and deletes its key afterwards', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const requestEncryptionKey = await issuerTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
      credentialRequestEncryption: { keys: [Kms.PublicJwk.fromKmsKey(requestEncryptionKey)] },
    })

    const { credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const kms = holderTenant.context.resolve(Kms.KeyManagementApi)
    const createKeySpy = vi.spyOn(kms, 'createKey')
    const deleteKeySpy = vi.spyOn(kms, 'deleteKey')
    const decryptJweSpy = vi.spyOn(JweService.prototype, 'decryptJwe')

    const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      credentialBindingResolver,
      credentialResponseEncryption: 'required',
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    const responseKeyCreation = createKeySpy.mock.results.find(
      (_result, index) => (createKeySpy.mock.calls[index][0].type as { crv?: string }).crv === 'P-256'
    )
    if (!responseKeyCreation) throw new Error('Expected the holder to create a response encryption key')
    const { keyId, backend, publicJwk } = await (responseKeyCreation.value as ReturnType<typeof kms.createKey>)
    expect(deleteKeySpy).toHaveBeenCalledWith({ keyId, backend })

    // The issuer encrypted to the jwk thumbprint kid the holder sent, which the holder maps to its KMS key and backend
    const responseDecryption = decryptJweSpy.mock.calls.find(
      ([, { recipientKey }]) => recipientKey.keyId === keyId && (recipientKey as Kms.PublicJwk).kmsBackend === backend
    )
    if (!responseDecryption) throw new Error('Expected the holder to decrypt with its response encryption key')
    const [, { jwe }] = responseDecryption
    const jweHeader = JSON.parse(
      TypedArrayEncoder.toUtf8String(TypedArrayEncoder.fromBase64Url((jwe as string).split('.')[0]))
    )
    expect(jweHeader.kid).toEqual(
      await calculateJwkThumbprint({
        hashAlgorithm: HashAlgorithm.Sha256,
        hashCallback: getOid4vcCallbacks(holderTenant.context).hash,
        jwk: publicJwk as Jwk,
      })
    )

    createKeySpy.mockRestore()
    deleteKeySpy.mockRestore()
    decryptJweSpy.mockRestore()
    await holderTenant.endSession()
  })

  it('holder falls back to an unencrypted response when encryption is preferred but the issuer does not support it', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const createOffer = async () => {
      const { credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
        issuerId: openIdIssuerTenant.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        version: 'v1',
      })
      const resolvedCredentialOffer =
        await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
      const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })
      return { resolvedCredentialOffer, tokenResponse }
    }

    const required = await createOffer()
    await expect(
      holderTenant.modules.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer: required.resolvedCredentialOffer,
        ...required.tokenResponse,
        credentialBindingResolver,
        credentialResponseEncryption: 'required',
      })
    ).rejects.toThrow('does not support credential response encryption')

    const preferred = await createOffer()
    const createKeySpy = vi.spyOn(holderTenant.context.resolve(Kms.KeyManagementApi), 'createKey')
    const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer: preferred.resolvedCredentialOffer,
      ...preferred.tokenResponse,
      credentialBindingResolver,
      credentialResponseEncryption: 'preferred',
    })
    expect(credentialResponse.credentials).toHaveLength(1)
    expect(createKeySpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: { kty: 'EC', crv: 'P-256' } }))

    createKeySpy.mockRestore()
    await holderTenant.endSession()
  })

  it('credential endpoint responds with unknown_credential_identifier for a credential_identifier that was never granted', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const { credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const credentialEndpoint = `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/credential`
    const response = await fetch(credentialEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await getDpopAuthorizationHeaders(holderTenant.context, credentialEndpoint, tokenResponse)),
      },
      body: JSON.stringify({
        credential_identifier: 'never-granted',
        proofs: { jwt: ['ey.ey.S'] },
      }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'unknown_credential_identifier',
      error_description: "Credential identifier 'never-granted' is unknown",
    })

    await holderTenant.endSession()
  })

  it.each(['v1', 'v1.draft15'] as const)(
    'fails a %s issuance session after an invalid_proof error, without a c_nonce in the error',
    async (version) => {
      const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
      const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

      const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
        credentialConfigurationsSupported: {
          universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
        },
      })

      const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
        issuerId: openIdIssuerTenant.issuerId,
        credentialConfigurationIds: ['universityDegree'],
        preAuthorizedCodeFlowConfig: {},
        version,
      })
      const resolvedCredentialOffer =
        await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
      const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })
      expect(tokenResponse.accessTokenResponse.c_nonce).toBeUndefined()

      const credentialEndpoint = `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/credential`
      const requestCredentialWithoutProof = async () =>
        fetch(credentialEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(await getDpopAuthorizationHeaders(holderTenant.context, credentialEndpoint, tokenResponse)),
          },
          body: JSON.stringify({ credential_configuration_id: 'universityDegree' }),
        })

      const missingProofResponse = await requestCredentialWithoutProof()
      expect(missingProofResponse.status).toBe(400)
      expect(await missingProofResponse.json()).toEqual({
        error: 'invalid_proof',
        error_description: 'Missing required proof(s) in credential request',
      })

      // A failed session denies a retry and keeps the error that failed it
      const retryResponse = await requestCredentialWithoutProof()
      expect(retryResponse.status).toBe(400)
      expect(await retryResponse.json()).toEqual({ error: 'credential_request_denied' })

      const issuanceSessionAfterError = await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(
        issuanceSession.id
      )
      expect(issuanceSessionAfterError.state).toBe(OpenId4VcIssuanceSessionState.Error)
      expect(issuanceSessionAfterError.errorMessage).toContain('Missing required proof(s) in credential request')

      await holderTenant.endSession()
    }
  )

  it('keeps the issuance session retryable after an invalid_nonce error', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: 'b4f1c3a8-2e0f-4a3d-9f5e-7c1b8d6a2e41',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })

    const invalidNonceError = await holderTenant.modules.openid4vc.holder
      .requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        cNonce: 'expired-nonce',
        credentialBindingResolver,
      })
      .catch((error) => error)
    expect(invalidNonceError.response.credentialErrorResponseResult.data).toEqual({
      error: 'invalid_nonce',
      error_description: 'Invalid nonce in credential request',
    })

    const issuanceSessionAfterError = await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(
      issuanceSession.id
    )
    expect(issuanceSessionAfterError.state).not.toBe(OpenId4VcIssuanceSessionState.Error)

    const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      cNonce: undefined,
      credentialBindingResolver,
    })
    expect(credentialResponse.credentials).toHaveLength(1)

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    await holderTenant.endSession()
  })

  // Before draft 15 there is no nonce endpoint, so the wallet retries with the c_nonce from the error.
  it('keeps a draft 11-14 issuance session retryable after an invalid_proof error, with a c_nonce in the error', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: 'e0a7d2c9-5b1f-4c8e-a3d6-9f2b7e4c1a58',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1.draft11-14',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })
    expect(tokenResponse.accessTokenResponse.c_nonce).toEqual(expect.any(String))

    const credentialEndpoint = `${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/credential`
    const missingProofResponse = await fetch(credentialEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await getDpopAuthorizationHeaders(holderTenant.context, credentialEndpoint, tokenResponse)),
      },
      body: JSON.stringify({ credential_configuration_id: 'universityDegree' }),
    })
    expect(missingProofResponse.status).toBe(400)
    const missingProofError = (await missingProofResponse.json()) as { c_nonce: string }
    expect(missingProofError).toEqual({
      error: 'invalid_proof',
      error_description: 'Missing required proof(s) in credential request',
      c_nonce: expect.any(String),
      c_nonce_expires_in: expect.any(Number),
    })

    // Drafts 11 to 14 have no invalid_nonce error
    const invalidNonceError = await holderTenant.modules.openid4vc.holder
      .requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        cNonce: 'expired-nonce',
        credentialBindingResolver,
      })
      .catch((error) => error)
    expect(invalidNonceError.response.credentialErrorResponseResult.data).toEqual({
      error: 'invalid_proof',
      error_description: 'Invalid nonce in credential request',
      c_nonce: expect.any(String),
      c_nonce_expires_in: expect.any(Number),
    })

    const issuanceSessionAfterError = await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(
      issuanceSession.id
    )
    expect(issuanceSessionAfterError.state).not.toBe(OpenId4VcIssuanceSessionState.Error)

    const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      cNonce: missingProofError.c_nonce,
      credentialBindingResolver,
    })
    expect(credentialResponse.credentials).toHaveLength(1)

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    await holderTenant.endSession()
  })

  it('token endpoint rejects a pre-authorized code of another issuer', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const [offerIssuer, otherIssuer] = await Promise.all(
      ['8bc91672-6a32-466c-96ec-6efca8760068', '2f1b7a3e-5c0d-4f1a-9b55-0d7f6f0a9c11'].map((issuerId) =>
        issuerTenant.modules.openid4vc.issuer.createIssuer({
          issuerId,
          credentialConfigurationsSupported: {
            universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
          },
        })
      )
    )

    const { issuanceSession } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: offerIssuer.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: {},
      version: 'v1',
    })

    const dpopKey = await holderTenant.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const requestAccessToken = async (issuerId: string) => {
      const tokenEndpoint = `${issuanceBaseUrl}/${issuerId}/token`
      return fetch(tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(await createDpopHeadersForRequest({
            request: { method: 'POST', url: tokenEndpoint },
            callbacks: getOid4vcCallbacks(holderTenant.context),
            signer: { method: 'jwk', alg: 'ES256', publicJwk: dpopKey.publicJwk as Jwk },
          })),
        },
        body: new URLSearchParams({
          grant_type: preAuthorizedCodeGrantIdentifier,
          'pre-authorized_code': issuanceSession.preAuthorizedCode as string,
        }).toString(),
      })
    }

    const otherIssuerResponse = await requestAccessToken(otherIssuer.issuerId)
    expect(otherIssuerResponse.status).toBe(400)
    expect(await otherIssuerResponse.json()).toMatchObject({ error: 'invalid_grant' })
    expect((await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(issuanceSession.id)).state).toBe(
      OpenId4VcIssuanceSessionState.OfferCreated
    )

    expect((await requestAccessToken(offerIssuer.issuerId)).status).toBe(200)

    await holderTenant.endSession()
    await issuerTenant.endSession()
  })

  it('accepts a valid tx_code after an invalid one', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: { txCode: {} },
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    await expect(
      holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer, txCode: 'invalid' })
    ).rejects.toThrow("Invalid 'tx_code' provided")

    const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({
      resolvedCredentialOffer,
      txCode: issuanceSession.userPin,
    })
    expect(tokenResponse.accessToken).toEqual(expect.any(String))

    const issuanceSessionAfterToken = await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(
      issuanceSession.id
    )
    expect(issuanceSessionAfterToken.failedTxCodeAttempts).toBe(1)
    expect(issuanceSessionAfterToken.state).toBe(OpenId4VcIssuanceSessionState.AccessTokenCreated)

    await holderTenant.endSession()
    await issuerTenant.endSession()
  })

  it('moves the issuance session to the error state after too many invalid tx_code attempts', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '8bc91672-6a32-466c-96ec-6efca8760068',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
      issuerId: openIdIssuerTenant.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      preAuthorizedCodeFlowConfig: { txCode: {} },
      version: 'v1',
    })
    const resolvedCredentialOffer = await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    for (let attempt = 1; attempt < 5; attempt++) {
      await expect(
        holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer, txCode: 'invalid' })
      ).rejects.toThrow("Invalid 'tx_code' provided")
    }

    await expect(
      holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer, txCode: 'invalid' })
    ).rejects.toThrow('The maximum number of attempts has been reached')

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Error,
      issuanceSessionId: issuanceSession.id,
      contextCorrelationId: issuerTenant.context.contextCorrelationId,
    })

    // The valid tx_code is rejected as well once the limit is reached
    await expect(
      holderTenant.modules.openid4vc.holder.requestToken({
        resolvedCredentialOffer,
        txCode: issuanceSession.userPin,
      })
    ).rejects.toThrow('Invalid authorization code')

    const issuanceSessionAfterErrors = await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(
      issuanceSession.id
    )
    expect(issuanceSessionAfterErrors.failedTxCodeAttempts).toBe(5)
    expect(issuanceSessionAfterErrors.errorMessage).toBe('Maximum number of tx_code attempts reached')

    await holderTenant.endSession()
    await issuerTenant.endSession()
  })

  it('credential endpoint responds with a server error instead of 401 when the resource server is misconfigured', async () => {
    const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
    const openIdIssuerTenant = await issuerTenant.modules.openid4vc.issuer.createIssuer({
      issuerId: '3f9d5a1e-2c4b-4e8a-9b7d-6a1f0c2e8d45',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      },
    })

    vi.spyOn(Oauth2ResourceServer.prototype, 'verifyResourceRequest').mockRejectedValueOnce(
      new Oauth2Error(
        "Empty array provided for 'allowedAuthenticationSchemes', provide at least one allowed authentication scheme, or remove the value to allow all supported authentication schemes"
      )
    )

    const response = await fetch(`${issuanceBaseUrl}/${openIdIssuerTenant.issuerId}/credential`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer some-access-token' },
      body: JSON.stringify({ credential_configuration_id: 'universityDegree' }),
    })

    expect(response.status).toBe(500)
    expect(response.headers.get('WWW-Authenticate')).toBeNull()
    expect(await response.json()).toEqual({ error: 'server_error' })
  })

  describe('credentials without cryptographic holder binding', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    const startIssuance = async (
      credentialConfigurationsSupported: OpenId4VciIssuerCredentialConfigurationsSupported,
      options: { storedBeforeHolderBindingWasRequired?: boolean } = {}
    ) => {
      const issuerTenant = await issuer.agent.modules.tenants.getTenantAgent({ tenantId: issuer1.tenantId })
      const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })

      const issuerRecord = await issuerTenant.modules.openid4vc.issuer.createIssuer({
        credentialConfigurationsSupported: options.storedBeforeHolderBindingWasRequired
          ? { universityDegree: universityDegreeCredentialConfigurationSupported }
          : credentialConfigurationsSupported,
      })
      // Issuers stored before 0.8 can have configurations without proof types that can't be created anymore
      if (options.storedBeforeHolderBindingWasRequired) {
        issuerRecord.credentialConfigurationsSupported = credentialConfigurationsSupported
        await issuerTenant.dependencyManager
          .resolve(OpenId4VcIssuerRepository)
          .update(issuerTenant.context, issuerRecord)
      }

      const { issuerId } = issuerRecord
      const { issuanceSession, credentialOffer } = await issuerTenant.modules.openid4vc.issuer.createCredentialOffer({
        issuerId,
        credentialConfigurationIds: Object.keys(credentialConfigurationsSupported),
        preAuthorizedCodeFlowConfig: {},
        version: 'v1',
      })

      const resolvedCredentialOffer =
        await holderTenant.modules.openid4vc.holder.resolveCredentialOffer(credentialOffer)
      const tokenResponse = await holderTenant.modules.openid4vc.holder.requestToken({ resolvedCredentialOffer })

      const getIssuanceSessionState = async () =>
        (await issuerTenant.modules.openid4vc.issuer.getIssuanceSessionById(issuanceSession.id)).state

      const endSessions = async () => {
        await holderTenant.endSession()
        await issuerTenant.endSession()
      }

      return {
        issuerTenant,
        holderTenant,
        issuanceSession,
        resolvedCredentialOffer,
        tokenResponse,
        getIssuanceSessionState,
        endSessions,
      }
    }

    it('issues a credential without holder binding when both issuer and holder opt out', async () => {
      const { issuerTenant, holderTenant, issuanceSession, resolvedCredentialOffer, tokenResponse, endSessions } =
        await startIssuance({ universityDegree: universityDegreeCredentialConfigurationSupportedBearer })
      expect(resolvedCredentialOffer.offeredCredentialConfigurations.universityDegree).not.toHaveProperty(
        'requireCryptographicHolderBinding'
      )

      const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        requireCryptographicHolderBinding: false,
      })

      await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
        state: OpenId4VcIssuanceSessionState.Completed,
        issuanceSessionId: issuanceSession.id,
        contextCorrelationId: issuerTenant.context.contextCorrelationId,
      })

      expect(credentialResponse.credentials).toHaveLength(1)
      const sdJwtVc = (credentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential
      expect(sdJwtVc.holder).toBeUndefined()
      expect(sdJwtVc.kmsKeyId).toBeUndefined()
      expect(sdJwtVc.payload).not.toHaveProperty('cnf')
      expect(sdJwtVc.payload.vct).toEqual('UniversityDegreeCredential')

      await endSessions()
    })

    it('does not request the credential when the holder keeps requiring holder binding', async () => {
      const { holderTenant, resolvedCredentialOffer, tokenResponse, getIssuanceSessionState, endSessions } =
        await startIssuance({ universityDegree: universityDegreeCredentialConfigurationSupportedBearer })

      await expect(
        holderTenant.modules.openid4vc.holder.requestCredentials({
          resolvedCredentialOffer,
          ...tokenResponse,
          credentialBindingResolver,
        })
      ).rejects.toThrow(/does not specify proof_types_supported.*requireCryptographicHolderBinding/)

      expect(await getIssuanceSessionState()).toEqual(OpenId4VcIssuanceSessionState.AccessTokenCreated)

      await endSessions()
    })

    it('rejects the credential request when the holder opts out but the issuer still requires holder binding', async () => {
      const { requireCryptographicHolderBinding: _, ...configurationWithoutOptOut } =
        universityDegreeCredentialConfigurationSupportedBearer
      const { holderTenant, resolvedCredentialOffer, tokenResponse, getIssuanceSessionState, endSessions } =
        await startIssuance(
          { universityDegree: configurationWithoutOptOut },
          { storedBeforeHolderBindingWasRequired: true }
        )

      await expect(
        holderTenant.modules.openid4vc.holder.requestCredentials({
          resolvedCredentialOffer,
          ...tokenResponse,
          requireCryptographicHolderBinding: false,
        })
      ).rejects.toThrow(/Missing required proof\(s\) in credential request/)

      expect(await getIssuanceSessionState()).toEqual(OpenId4VcIssuanceSessionState.Error)

      await endSessions()
    })

    it.each<[string, OpenId4VciCredentialConfigurationSupportedWithFormats]>([
      [
        'an mdoc configuration',
        {
          format: OpenId4VciCredentialFormatProfile.MsoMdoc,
          doctype: universityDegreeCredentialConfigurationSupportedMdoc.doctype,
        },
      ],
      [
        'a configuration with cryptographic_binding_methods_supported',
        {
          format: OpenId4VciCredentialFormatProfile.SdJwtDc,
          vct: universityDegreeCredentialConfigurationSupportedBearer.vct,
          cryptographic_binding_methods_supported: ['jwk'],
        },
      ],
    ])(
      'throws before requesting %s without proof_types_supported when the holder opts out',
      async (_, configuration) => {
        const { holderTenant, resolvedCredentialOffer, tokenResponse, getIssuanceSessionState, endSessions } =
          await startIssuance({ universityDegree: configuration }, { storedBeforeHolderBindingWasRequired: true })

        await expect(
          holderTenant.modules.openid4vc.holder.requestCredentials({
            resolvedCredentialOffer,
            ...tokenResponse,
            requireCryptographicHolderBinding: false,
          })
        ).rejects.toThrow('does not specify proof_types_supported, while the credential is bound to a key')

        expect(await getIssuanceSessionState()).toEqual(OpenId4VcIssuanceSessionState.AccessTokenCreated)

        await endSessions()
      }
    )

    it('throws when a configuration requires a proof but no credentialBindingResolver is provided', async () => {
      const { holderTenant, resolvedCredentialOffer, tokenResponse, endSessions } = await startIssuance({
        universityDegree: universityDegreeCredentialConfigurationSupportedJwkOnly,
      })

      await expect(
        holderTenant.modules.openid4vc.holder.requestCredentials({ resolvedCredentialOffer, ...tokenResponse })
      ).rejects.toThrow("requires a proof, but no 'credentialBindingResolver' was provided.")

      await endSessions()
    })

    it('rejects an SD-JWT VC bound to a key that is received for a request without proofs', async () => {
      const { issuerTenant, holderTenant, resolvedCredentialOffer, tokenResponse, endSessions } = await startIssuance({
        universityDegree: universityDegreeCredentialConfigurationSupportedBearer,
      })

      const { compact } = await issuerTenant.sdJwtVc.sign({
        payload: { vct: universityDegreeCredentialConfigurationSupportedBearer.vct },
        issuer: { method: 'did', didUrl: issuer1.verificationMethod.id },
        holder: { method: 'did', didUrl: holder1.verificationMethod.id },
      })
      vi.spyOn(
        OpenId4VcIssuerService.prototype as unknown as {
          getSignedCredentials: () => Promise<{ credentials: string[]; format: string }>
        },
        'getSignedCredentials'
      ).mockResolvedValue({ credentials: [compact], format: 'dc+sd-jwt' })

      await expect(
        holderTenant.modules.openid4vc.holder.requestCredentials({
          resolvedCredentialOffer,
          ...tokenResponse,
          requireCryptographicHolderBinding: false,
        })
      ).rejects.toThrow(
        'Received a credential that is bound to a key, while the credential request contained no proofs.'
      )

      await endSessions()
    })

    it('only calls the credentialBindingResolver for the credential that requires a proof', async () => {
      const { issuerTenant, holderTenant, issuanceSession, resolvedCredentialOffer, tokenResponse, endSessions } =
        await startIssuance({
          bound: universityDegreeCredentialConfigurationSupportedJwkOnly,
          bearer: universityDegreeCredentialConfigurationSupportedBearer,
        })
      const resolver = vi.fn<OpenId4VciCredentialBindingResolver>(() => ({
        method: 'jwk',
        keys: [holder1.publicJwk],
      }))

      const credentialResponse = await holderTenant.modules.openid4vc.holder.requestCredentials({
        resolvedCredentialOffer,
        ...tokenResponse,
        requireCryptographicHolderBinding: false,
        credentialBindingResolver: resolver,
      })

      await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
        state: OpenId4VcIssuanceSessionState.Completed,
        issuanceSessionId: issuanceSession.id,
        contextCorrelationId: issuerTenant.context.contextCorrelationId,
      })

      expect(resolver).toHaveBeenCalledTimes(1)
      expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ credentialConfigurationId: 'bound' }))

      expect(credentialResponse.credentials).toHaveLength(2)
      const byConfigurationId = Object.fromEntries(
        credentialResponse.credentials.map((credential) => [
          credential.credentialConfigurationId,
          (credential.record as SdJwtVcRecord).firstCredential,
        ])
      )
      expect(byConfigurationId.bound.holder?.method).toEqual('jwk')
      expect(byConfigurationId.bound.payload).toHaveProperty('cnf')
      expect(byConfigurationId.bearer.holder).toBeUndefined()
      expect(byConfigurationId.bearer.kmsKeyId).toBeUndefined()
      expect(byConfigurationId.bearer.payload).not.toHaveProperty('cnf')

      await endSessions()
    })
  })
})
