import type { DcqlQuery, DifPresentationExchangeDefinitionV2, SdJwtVc, SdJwtVcIssuer } from '@credo-ts/core'
import { ClaimFormat, SdJwtVcRecord } from '@credo-ts/core'
import {
  calculateJwkThumbprint,
  createDpopHeadersForRequest,
  decodeJwt,
  HashAlgorithm,
  type Jwk,
} from '@openid4vc/oauth2'
import { AuthorizationFlow } from '@openid4vc/openid4vci'
import express, { type Express } from 'express'
import { InMemoryWalletModule } from '../../../tests/InMemoryWalletModule'
import { setupNockToExpress } from '../../../tests/nockToExpress'
import {
  getScopesFromCredentialConfigurationsSupported,
  OpenId4VcIssuanceSessionRepository,
  OpenId4VcIssuanceSessionState,
  type OpenId4VcIssuerModuleConfigOptions,
  type OpenId4VciGetVerificationSession,
  type OpenId4VciSignSdJwtCredentials,
  OpenId4VcModule,
  type OpenId4VcVerifierModuleConfigOptions,
} from '../src'
import type { OpenId4VciCredentialBindingResolver } from '../src/openid4vc-holder'
import { getOid4vcCallbacks } from '../src/shared/callbacks'
import type { AgentType } from './utils'
import { createAgentFromModules, waitForCredentialIssuanceSessionRecordSubject } from './utils'
import { universityDegreeCredentialConfigurationSupported } from './utilsVci'

const dcqlQuery = {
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
} satisfies DcqlQuery

const presentationDefinition = {
  id: 'a34cff9d-a825-4283-9d9a-e84f97ebdd08',
  input_descriptors: [
    {
      id: 'e498bd12-be8f-4884-8ffe-2704176b99be',
      name: 'Identity Credential',
      purpose: 'To issue your university degree we need to verify your identity',
      constraints: {
        limit_disclosure: 'required',
        fields: [
          {
            path: ['$.vct'],
            filter: {
              type: 'string',
              const: 'urn:eu.europa.ec.eudi:pid:1',
            },
          },
          {
            path: ['$.given_name'],
            filter: {
              type: 'string',
            },
          },
          {
            path: ['$.family_name'],
            filter: {
              type: 'string',
            },
          },
        ],
      },
    },
  ],
} as const satisfies DifPresentationExchangeDefinitionV2

const baseUrl = 'http://localhost:4871'
const issuerBaseUrl = `${baseUrl}/oid4vci`
const verifierBaseUrl = `${baseUrl}/oid4vp`

describe('OpenId4Vc Presentation During Issuance', () => {
  let expressApp: Express
  let clearNock: () => void

  let issuer: AgentType<{
    openid4vc: OpenId4VcModule<OpenId4VcIssuerModuleConfigOptions, OpenId4VcVerifierModuleConfigOptions>
  }>

  const getVerificationSession =
    (queryMethod: 'dcql' | 'presentationDefinition'): OpenId4VciGetVerificationSession =>
    async ({ issuanceSession, scopes }) => {
      if (scopes.includes(universityDegreeCredentialConfigurationSupported.scope)) {
        const createRequestReturn = await issuer.agent.openid4vc.verifier.createAuthorizationRequest({
          verifierId: issuanceSession.issuerId,
          requestSigner: {
            method: 'x5c',
            x5c: [issuer.certificate],
          },
          version: queryMethod === 'presentationDefinition' ? 'v1.draft24' : 'v1',
          responseMode: 'direct_post.jwt',
          presentationExchange:
            queryMethod === 'presentationDefinition'
              ? {
                  definition: presentationDefinition,
                }
              : undefined,
          dcql:
            queryMethod === 'dcql'
              ? {
                  query: dcqlQuery,
                }
              : undefined,
        })

        return {
          ...createRequestReturn,
          scopes: [universityDegreeCredentialConfigurationSupported.scope],
        }
      }

      throw new Error('Unsupported scope values')
    }

  let holder: AgentType<{
    openid4vc: OpenId4VcModule
  }>

  beforeEach(async () => {
    expressApp = express()

    issuer = await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule({
          app: expressApp,
          verifier: {
            baseUrl: verifierBaseUrl,
          },
          issuer: {
            baseUrl: issuerBaseUrl,
            getVerificationSession: getVerificationSession('presentationDefinition'),
            credentialRequestToCredentialMapper: async ({ holderBinding, verification, credentialConfiguration }) => {
              if (!holderBinding) throw new Error('Expected holder binding in credential request mapper')

              if (!verification) {
                throw new Error('Expected verification in credential request mapper')
              }

              let credential: SdJwtVc

              if (verification.presentationExchange) {
                const descriptor = verification.presentationExchange.descriptors.find(
                  (descriptor) => descriptor.descriptor.id === presentationDefinition.input_descriptors[0].id
                )

                if (!descriptor || descriptor.claimFormat !== ClaimFormat.SdJwtDc) {
                  throw new Error('Expected descriptor with sd-jwt vc format')
                }

                credential = descriptor.credential
              } else {
                const [presentation] = verification.dcql.presentations[verification.dcql.query.credentials[0].id]
                if (presentation.claimFormat !== ClaimFormat.SdJwtDc) {
                  throw new Error('Expected presentation with sd-jwt vc format')
                }

                credential = presentation
              }

              const fullName = `${credential.prettyClaims.given_name} ${credential.prettyClaims.family_name}`

              if (credentialConfiguration.format === 'vc+sd-jwt' && credentialConfiguration.vct) {
                return {
                  type: 'credentials',
                  format: 'dc+sd-jwt',
                  credentials: holderBinding.keys.map((holderBinding) => ({
                    payload: { vct: credentialConfiguration.vct, full_name: fullName, degree: 'Software Engineer' },
                    holder: holderBinding,
                    issuer: {
                      method: 'x5c',
                      x5c: [issuer.certificate],
                      issuer: baseUrl,
                    },
                    disclosureFrame: {
                      _sd: ['full_name'],
                    },
                  })),
                } satisfies OpenId4VciSignSdJwtCredentials
              }
              throw new Error('Invalid request')
            },
          },
        }),
        inMemory: new InMemoryWalletModule(),
      },
      undefined,
      global.fetch
    )

    holder = await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule(),
        inMemory: new InMemoryWalletModule(),
      },
      undefined,
      global.fetch
    )

    holder.agent.x509.config.addTrustedCertificate(issuer.certificate)
    issuer.agent.x509.config.addTrustedCertificate(issuer.certificate)

    clearNock = setupNockToExpress(baseUrl, expressApp)
  })

  afterEach(async () => {
    clearNock()

    await issuer.agent.shutdown()
    await holder.agent.shutdown()
  })

  const credentialBindingResolver: OpenId4VciCredentialBindingResolver = () => ({
    method: 'jwk',
    keys: [holder.jwk],
  })

  it('e2e flow with requesting presentation of credentials before issuance succeeds with presentation definition', async () => {
    const issuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
      issuerId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const x5cIssuer = {
      method: 'x5c',
      x5c: [issuer.certificate],
      issuer: baseUrl,
    } satisfies SdJwtVcIssuer

    await issuer.agent.openid4vc.verifier.createVerifier({
      verifierId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
    })

    // Pre-store identity credential
    const holderIdentityCredential = await issuer.agent.sdJwtVc.sign({
      issuer: x5cIssuer,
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
    holderIdentityCredential.kmsKeyId = holder.jwk.keyId
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(holderIdentityCredential) })

    // Create offer for university degree
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const resolvedAuthorization = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'foo',
        redirectUri: 'http://localhost:1234/redirect',
        scope: getScopesFromCredentialConfigurationsSupported(resolvedCredentialOffer.offeredCredentialConfigurations),
      }
    )

    // Ensure presentation request
    if (resolvedAuthorization.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('Not supported')
    }
    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorization.openid4vpRequestUrl
    )
    if (!resolvedPresentationRequest.presentationExchange) {
      throw new Error('Missing presentation exchange')
    }

    // Submit presentation
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForPresentationExchangeRequest(
      resolvedPresentationRequest.presentationExchange.credentialsForRequest
    )
    const openId4VpResult = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedPresentationRequest.authorizationRequestPayload,
      presentationExchange: {
        credentials: selectedCredentials,
      },
    })
    expect(openId4VpResult.serverResponse?.status).toEqual(200)
    expect(openId4VpResult.ok).toEqual(true)
    if (!openId4VpResult.ok) {
      throw new Error('not ok')
    }

    // Request authorization code
    const { authorizationCode } = await holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
      dpop: resolvedAuthorization.dpop,
      authSession: resolvedAuthorization.authSession,
      resolvedCredentialOffer,
      presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
    })

    // The pkce code challenge from the authorization challenge request is bound to the authorization code
    expect(resolvedAuthorization.codeVerifier).toEqual(expect.any(String))
    await expect(
      holder.agent.openid4vc.holder.requestToken({
        dpop: resolvedAuthorization.dpop,
        resolvedCredentialOffer,
        code: authorizationCode,
        clientId: 'foo',
        redirectUri: 'http://localhost:1234/redirect',
      })
    ).rejects.toThrow('Received token error response with status 400')

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      dpop: resolvedAuthorization.dpop,
      resolvedCredentialOffer,
      code: authorizationCode,
      codeVerifier: resolvedAuthorization.codeVerifier,
      clientId: 'foo',
      redirectUri: 'http://localhost:1234/redirect',
    })

    // Request credential
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      clientId: 'foo',
      credentialBindingResolver,
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    const firstSdJwtVc = (credentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential
    expect(firstSdJwtVc.payload.vct).toEqual(universityDegreeCredentialConfigurationSupported.vct)
    expect(firstSdJwtVc.prettyClaims.full_name).toEqual('Erika Powerstar')
  })

  it('e2e flow with requesting presentation of credentials before issuance succeeds with dcql query', async () => {
    issuer.agent.openid4vc.issuer.config.getVerificationSession = getVerificationSession('dcql')

    const issuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
      issuerId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const x5cIssuer = {
      method: 'x5c',
      x5c: [issuer.certificate],
      issuer: baseUrl,
    } satisfies SdJwtVcIssuer

    await issuer.agent.openid4vc.verifier.createVerifier({
      verifierId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
    })

    // Pre-store identity credential
    const holderIdentityCredential = await issuer.agent.sdJwtVc.sign({
      issuer: x5cIssuer,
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
    holderIdentityCredential.kmsKeyId = holder.jwk.keyId
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(holderIdentityCredential) })

    // Create offer for university degree
    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const resolvedAuthorization = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'foo',
        redirectUri: 'http://localhost:1234/redirect',
        scope: getScopesFromCredentialConfigurationsSupported(resolvedCredentialOffer.offeredCredentialConfigurations),
      }
    )

    // Ensure presentation request
    if (resolvedAuthorization.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('Not supported')
    }
    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorization.openid4vpRequestUrl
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
    expect(openId4VpResult.serverResponse?.status).toEqual(200)
    expect(openId4VpResult.ok).toEqual(true)
    if (!openId4VpResult.ok) {
      throw new Error('not ok')
    }

    // Request authorization code
    const { authorizationCode } = await holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
      dpop: resolvedAuthorization.dpop,
      authSession: resolvedAuthorization.authSession,
      resolvedCredentialOffer,
      presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
    })

    // Request access token
    const tokenResponse = await holder.agent.openid4vc.holder.requestToken({
      dpop: resolvedAuthorization.dpop,
      resolvedCredentialOffer,
      code: authorizationCode,
      codeVerifier: resolvedAuthorization.codeVerifier,
      clientId: 'foo',
      redirectUri: 'http://localhost:1234/redirect',
    })

    // Request credential
    const credentialResponse = await holder.agent.openid4vc.holder.requestCredentials({
      resolvedCredentialOffer,
      ...tokenResponse,
      clientId: 'foo',
      credentialBindingResolver,
    })

    await waitForCredentialIssuanceSessionRecordSubject(issuer.replaySubject, {
      state: OpenId4VcIssuanceSessionState.Completed,
      issuanceSessionId: issuanceSession.id,
    })

    expect(credentialResponse.credentials).toHaveLength(1)
    const firstSdJwtVc = (credentialResponse.credentials[0].record as SdJwtVcRecord).firstCredential
    expect(firstSdJwtVc.payload.vct).toEqual(universityDegreeCredentialConfigurationSupported.vct)
    expect(firstSdJwtVc.prettyClaims.full_name).toEqual('Erika Powerstar')
  })

  it('e2e flow with requesting presentation of credentials before issuance but fails because presentation not verified', async () => {
    const issuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
      issuerId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const x5cIssuer = {
      method: 'x5c',
      x5c: [issuer.certificate],
      issuer: baseUrl,
    } satisfies SdJwtVcIssuer

    await issuer.agent.openid4vc.verifier.createVerifier({
      verifierId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
    })

    // Pre-store identity credential
    const holderIdentityCredential = await issuer.agent.sdJwtVc.sign({
      issuer: x5cIssuer,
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
    holderIdentityCredential.kmsKeyId = holder.jwk.keyId
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(holderIdentityCredential) })

    // Create offer for university degree
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const resolvedAuthorization = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'foo',
        redirectUri: 'http://localhost:1234/redirect',
        scope: getScopesFromCredentialConfigurationsSupported(resolvedCredentialOffer.offeredCredentialConfigurations),
      }
    )

    // Ensure presentation request
    if (resolvedAuthorization.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('Not supported')
    }
    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorization.openid4vpRequestUrl
    )
    if (!resolvedPresentationRequest.presentationExchange) {
      throw new Error('Missing presentation exchange')
    }

    // Requesting authorization code should fail
    await expect(
      holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
        dpop: resolvedAuthorization.dpop,
        authSession: resolvedAuthorization.authSession,
        resolvedCredentialOffer,
      })
    ).rejects.toThrow(`Invalid presentation for 'auth_session'`)
  })

  it('rejects a token request with a code_verifier when no code_challenge was bound to the authorization request', async () => {
    const issuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
      issuerId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    const x5cIssuer = {
      method: 'x5c',
      x5c: [issuer.certificate],
      issuer: baseUrl,
    } satisfies SdJwtVcIssuer

    await issuer.agent.openid4vc.verifier.createVerifier({
      verifierId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
    })

    // Pre-store identity credential
    const holderIdentityCredential = await issuer.agent.sdJwtVc.sign({
      issuer: x5cIssuer,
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
    holderIdentityCredential.kmsKeyId = holder.jwk.keyId
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(holderIdentityCredential) })

    const { issuanceSession, credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },
      authorization: {
        requirePkce: false,
      },
    })

    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)
    const resolvedAuthorization = await holder.agent.openid4vc.holder.resolveOpenId4VciAuthorizationRequest(
      resolvedCredentialOffer,
      {
        clientId: 'foo',
        redirectUri: 'http://localhost:1234/redirect',
        scope: getScopesFromCredentialConfigurationsSupported(resolvedCredentialOffer.offeredCredentialConfigurations),
      }
    )
    if (resolvedAuthorization.authorizationFlow !== AuthorizationFlow.PresentationDuringIssuance) {
      throw new Error('Not supported')
    }

    const resolvedPresentationRequest = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(
      resolvedAuthorization.openid4vpRequestUrl
    )
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForPresentationExchangeRequest(
      // biome-ignore lint/style/noNonNullAssertion: presentation exchange is used for this request
      resolvedPresentationRequest.presentationExchange!.credentialsForRequest
    )
    const openId4VpResult = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedPresentationRequest.authorizationRequestPayload,
      presentationExchange: {
        credentials: selectedCredentials,
      },
    })
    if (!openId4VpResult.ok) {
      throw new Error('not ok')
    }

    const { authorizationCode } = await holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
      dpop: resolvedAuthorization.dpop,
      authSession: resolvedAuthorization.authSession,
      resolvedCredentialOffer,
      presentationDuringIssuanceSession: openId4VpResult.presentationDuringIssuanceSession,
    })

    // Simulate an authorization request that did not bind PKCE.
    const issuanceSessionRepository = issuer.agent.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
    const issuanceSessionRecord = await issuanceSessionRepository.getById(issuer.agent.context, issuanceSession.id)
    issuanceSessionRecord.pkce = undefined
    await issuanceSessionRepository.update(issuer.agent.context, issuanceSessionRecord)

    // biome-ignore lint/style/noNonNullAssertion: credo is the authorization server for this flow
    const tokenEndpoint = resolvedCredentialOffer.metadata.authorizationServers[0].token_endpoint!
    const dpop = resolvedAuthorization.dpop
    if (!dpop) throw new Error('Expected dpop')
    const requestAccessToken = async (additionalPayload: Record<string, string>, includeDpop = true) =>
      fetch(tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(includeDpop
            ? await createDpopHeadersForRequest({
                request: { method: 'POST', url: tokenEndpoint },
                callbacks: getOid4vcCallbacks(holder.agent.context),
                signer: { method: 'jwk', alg: dpop.alg, publicJwk: dpop.jwk.toJson() as Jwk },
              })
            : undefined),
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authorizationCode,
          client_id: 'foo',
          redirect_uri: 'http://localhost:1234/redirect',
          ...additionalPayload,
        }).toString(),
      })

    // A code verifier for an authorization request without code challenge must not be ignored (RFC 9700 §2.1.1)
    const downgradeResponse = await requestAccessToken({ code_verifier: resolvedAuthorization.codeVerifier as string })
    expect(downgradeResponse.status).toBe(400)
    expect(await downgradeResponse.json()).toEqual({
      error: 'invalid_grant',
      error_description: `Unexpected 'code_verifier' in access token request, no code challenge is bound to the grant`,
    })

    // A DPoP key committed during authorization can only redeem the code with that same key.
    issuanceSessionRecord.dpop = {
      required: true,
      dpopJkt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    }
    await issuanceSessionRepository.update(issuer.agent.context, issuanceSessionRecord)
    const mismatchedDpopResponse = await requestAccessToken({})
    expect(mismatchedDpopResponse.status).toBe(400)
    expect(await mismatchedDpopResponse.json()).toMatchObject({ error: 'invalid_dpop_proof' })

    // Simulate an authorization request accepted without an early DPoP binding.
    issuanceSessionRecord.dpop = undefined
    await issuanceSessionRepository.update(issuer.agent.context, issuanceSessionRecord)
    // DPoP remains mandatory at the token endpoint when there was no early binding.
    const missingDpopResponse = await requestAccessToken({}, false)
    expect(missingDpopResponse.status).toBe(400)
    expect(await missingDpopResponse.json()).toMatchObject({ error: 'invalid_dpop_proof' })

    // A DPoP proof at the token endpoint binds the access token when the authorization code was not bound.
    const tokenResponse = await requestAccessToken({})
    expect(tokenResponse.status).toBe(200)
    const tokenResponseBody = (await tokenResponse.json()) as { access_token: string; token_type: string }
    expect(tokenResponseBody.token_type).toBe('DPoP')
    expect(decodeJwt({ jwt: tokenResponseBody.access_token }).payload.cnf).toEqual({
      jkt: await calculateJwkThumbprint({
        hashAlgorithm: HashAlgorithm.Sha256,
        hashCallback: getOid4vcCallbacks(holder.agent.context).hash,
        jwk: dpop.jwk.toJson() as Jwk,
      }),
    })
  })

  it('e2e flow with requesting presentation of credentials before issuance but fails because invalid auth session', async () => {
    const issuerRecord = await issuer.agent.openid4vc.issuer.createIssuer({
      issuerId: '2f9c0385-7191-4c50-aa22-40cf5839d52b',
      credentialConfigurationsSupported: {
        universityDegree: universityDegreeCredentialConfigurationSupported,
      },
    })

    // Create offer for university degree
    const { credentialOffer } = await issuer.agent.openid4vc.issuer.createCredentialOffer({
      issuerId: issuerRecord.issuerId,
      credentialConfigurationIds: ['universityDegree'],
      authorizationCodeFlowConfig: {
        requirePresentationDuringIssuance: true,
      },
    })

    // Resolve offer
    const resolvedCredentialOffer = await holder.agent.openid4vc.holder.resolveCredentialOffer(credentialOffer)

    await expect(
      holder.agent.openid4vc.holder.retrieveAuthorizationCodeUsingPresentation({
        authSession: 'some auth session',
        resolvedCredentialOffer,
      })
    ).rejects.toThrow("Invalid 'auth_session'")
  })
})
