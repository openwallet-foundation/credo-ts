import { AgentContext, joinUriParts, Kms, utils } from '@credo-ts/core'
import type { HttpMethod, ParsePushedAuthorizationRequestResult, RequestLike } from '@openid4vc/oauth2'
import {
  Oauth2ErrorCodes,
  Oauth2ServerErrorResponseError,
  pushedAuthorizationRequestUriPrefix,
} from '@openid4vc/oauth2'
import { addSecondsToDate } from '@openid4vc/utils'
import type { NextFunction, Response, Router } from 'express'
import type {
  OpenId4VciChainedAuthorizationServerDpopPolicy,
  OpenId4VciCredentialConfigurationsSupportedWithFormats,
} from '../../shared'
import {
  getAllowedAndRequestedScopeValues,
  getCredentialConfigurationsSupportedForScopes,
  getOfferedCredentials,
  getRequestedCredentialConfigurationsForScope,
  getScopesFromCredentialConfigurationsSupported,
} from '../../shared'
import {
  getRequestContext,
  sendJsonResponse,
  sendOauth2ErrorResponse,
  sendUnknownServerErrorResponse,
} from '../../shared/router'
import { OpenId4VcIssuanceSessionState } from '../OpenId4VcIssuanceSessionState'
import { OpenId4VcIssuerModuleConfig } from '../OpenId4VcIssuerModuleConfig'
import { OpenId4VcIssuerService } from '../OpenId4VcIssuerService'
import {
  OpenId4VcIssuanceSessionRecord,
  OpenId4VcIssuanceSessionRepository,
  OpenId4VcIssuerRecord,
} from '../repository'
import {
  getCredentialConfigurationsForAuthorizationDetails,
  parseOpenIdCredentialAuthorizationDetails,
} from '../util/authorizationDetails'
import { getPkceFromAuthorizationRequest } from '../util/pkce'
import { getClientAttestationToVerify } from '../util/walletAttestation'
import type { OpenId4VcIssuanceRequest } from './requestContext'

export async function handlePushedAuthorizationRequest(
  agentContext: AgentContext,
  options: {
    issuer: OpenId4VcIssuerRecord
    issuanceSession: OpenId4VcIssuanceSessionRecord
    parsedAuthorizationRequest: ParsePushedAuthorizationRequestResult
    request: RequestLike
  }
) {
  const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
  const config = agentContext.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)

  const { issuanceSession, parsedAuthorizationRequest, issuer, request } = options
  const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer)
  // The first authorization server in the issuer metadata is the internal (Credo) authorization server
  const internalAuthorizationServerMetadata = issuerMetadata.authorizationServers[0]

  let requestedAuthorizationDetails = parseOpenIdCredentialAuthorizationDetails(
    parsedAuthorizationRequest.authorizationRequest.authorization_details,
    issuerMetadata,
    issuerMetadata.credentialIssuer.credential_configurations_supported
  )
  if (!parsedAuthorizationRequest.authorizationRequest.scope && !requestedAuthorizationDetails) {
    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.InvalidScope,
      error_description: `Missing required 'scope' or 'authorization_details' parameter`,
    })
  }

  if (!parsedAuthorizationRequest.authorizationRequest.redirect_uri) {
    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.InvalidRequest,
      error_description: `Missing required 'redirect_uri' parameter.`,
    })
  }

  const walletPkce = getPkceFromAuthorizationRequest({
    authorizationRequest: parsedAuthorizationRequest.authorizationRequest,
    // First session config, fall back to global config
    required: issuanceSession.pkce?.required ?? config.pkceRequired,
  })

  const allowedStates = [OpenId4VcIssuanceSessionState.OfferCreated, OpenId4VcIssuanceSessionState.OfferUriRetrieved]
  if (!allowedStates.includes(issuanceSession.state)) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidRequest,
        error_description: `Invalid 'issuer_state' parameter`,
      },
      {
        internalMessage: `Issuance session '${issuanceSession.id}' has state '${
          issuanceSession.state
        }' but expected one of ${allowedStates.join(', ')}`,
      }
    )
  }

  if (!issuanceSession.chainedIdentity?.externalAuthorizationServerUrl) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidRequest,
        error_description: `Unexpected redirect call for session.`,
      },
      {
        internalMessage: `Issuance session '${issuanceSession.id}' is not configured to use chained identity for authorization.`,
      }
    )
  }

  const authorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext, { issuanceSession })

  // First session config, fall back to global config
  const walletAttestationRequired = issuanceSession.walletAttestation?.required ?? config.walletAttestationsRequired

  const { clientAttestation, dpop } = await authorizationServer.verifyPushedAuthorizationRequest({
    authorizationRequest: parsedAuthorizationRequest.authorizationRequest,
    authorizationServerMetadata: internalAuthorizationServerMetadata,
    request,
    clientAttestation: {
      ...getClientAttestationToVerify(config, parsedAuthorizationRequest.clientAttestation, walletAttestationRequired),
      required: walletAttestationRequired,
      expectedConfirmationJwkThumbprint: issuanceSession.walletAttestation?.confirmationJwkThumbprint,
      // NOTE: `ensureConfirmationKeyMatchesDpopKey` is intentionally not set. Per draft §7.2/§7.3 the DPoP key
      // only has to match the attestation `cnf.jwk` in DPoP combined mode, which this endpoint doesn't support.
    },
    dpop: {
      ...parsedAuthorizationRequest.dpop,
      allowedSigningAlgs: internalAuthorizationServerMetadata.dpop_signing_alg_values_supported,
      // A per-session DPoP setting takes precedence over the global authorization request requirement.
      required: (issuanceSession.dpop?.required ?? config.dpopRequired) === true,
    },
  })

  await openId4VcIssuerService.verifyClientAttestationPopChallenge(agentContext, issuer, {
    clientAttestation,
    required: config.clientAttestationPopChallengeRequired,
  })

  if (dpop) {
    // Bind dpop jwk thumbprint to session
    issuanceSession.dpop = {
      // If dpop is provided at the start, it's required from now on.
      required: true,
      dpopJkt: dpop.jwkThumbprint,
    }
  }

  if (clientAttestation) {
    issuanceSession.walletAttestation = {
      // If client attestation is provided at the start, it's required from now on.
      required: true,
      confirmationJwkThumbprint: clientAttestation.clientAttestation.confirmationJwkThumbprint,
    }
  }

  // Bind the pkce code challenge to the session, it will be verified at the token endpoint
  if (walletPkce) {
    issuanceSession.pkce = {
      // If PKCE is provided by the client, it is required for the remainder of this issuance session, even if the session or global config do not require it.
      required: true,
      ...walletPkce,
    }
  }

  const offeredCredentialConfigurations = getOfferedCredentials(
    issuanceSession.credentialOfferPayload.credential_configuration_ids,
    issuerMetadata.credentialIssuer.credential_configurations_supported
  )
  requestedAuthorizationDetails = parseOpenIdCredentialAuthorizationDetails(
    parsedAuthorizationRequest.authorizationRequest.authorization_details,
    issuerMetadata,
    offeredCredentialConfigurations
  )

  const allowedScopes = getScopesFromCredentialConfigurationsSupported(offeredCredentialConfigurations)
  const requestedScopes = parsedAuthorizationRequest.authorizationRequest.scope
    ? getAllowedAndRequestedScopeValues({
        allowedScopes,
        requestedScope: parsedAuthorizationRequest.authorizationRequest.scope,
      })
    : []
  const requestedCredentialConfigurations = {
    ...getCredentialConfigurationsSupportedForScopes(offeredCredentialConfigurations, requestedScopes),
    ...getCredentialConfigurationsForAuthorizationDetails(
      requestedAuthorizationDetails,
      offeredCredentialConfigurations
    ),
  } as OpenId4VciCredentialConfigurationsSupportedWithFormats
  if (Object.keys(requestedCredentialConfigurations).length === 0) {
    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.InvalidScope,
      error_description: `No requested credentials match with offered credential configurations.`,
    })
  }

  issuanceSession.credentialAuthorizationDetails = requestedAuthorizationDetails
    ? Object.keys(requestedCredentialConfigurations).map((credentialConfigurationId) => ({
        credentialConfigurationId,
        credentialIdentifier: utils.uuid(),
      }))
    : undefined
  issuanceSession.authorization = {
    ...issuanceSession.authorization,
    scopes: requestedScopes,
  }

  // If client attestation is used we have verified this client_id matches with the sub
  // of the wallet attestation
  issuanceSession.clientId =
    clientAttestation?.clientAttestation.payload.sub ?? parsedAuthorizationRequest.authorizationRequest.client_id

  const oauth2Client = openId4VcIssuerService.getOauth2Client(agentContext, issuer)
  const authorizationServerUrl = issuanceSession.chainedIdentity.externalAuthorizationServerUrl

  const authorizationServerConfig = issuer.chainedAuthorizationServerConfigs?.find(
    (config) => config.issuer === authorizationServerUrl
  )
  if (!authorizationServerConfig) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.ServerError,
      },
      {
        internalMessage: `Issuer '${issuer.issuerId}' does not have a chained authorization server config for issuer '${authorizationServerUrl}'`,
      }
    )
  }

  const authorizationServerMetadata = await oauth2Client.fetchAuthorizationServerMetadata(
    authorizationServerConfig.issuer
  )
  if (!authorizationServerMetadata) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.ServerError,
        error_description: `Unable to retrieve authorization server metadata from external identity provider.`,
      },
      {
        internalMessage: `Unable to retrieve authorization server metadata from '${authorizationServerConfig.issuer}'`,
      }
    )
  }

  const redirectUri = joinUriParts(config.baseUrl, [issuer.issuerId, 'redirect'])
  const chainedIdentityState = utils.uuid()

  let scopes: string[] = []
  let additionalRequestPayload: Record<string, unknown> | undefined
  let redirectUris: string[] | undefined = authorizationServerConfig.redirectUris
  let dpopPolicy: OpenId4VciChainedAuthorizationServerDpopPolicy | undefined

  if (config.getChainedAuthorizationRequestParameters) {
    const dynamicConfiguration = await config.getChainedAuthorizationRequestParameters({
      agentContext,
      issuanceSession,
      chainedAuthorizationServerConfig: authorizationServerConfig,
      requestedCredentialConfigurations,
    })

    scopes = dynamicConfiguration.scopes
    additionalRequestPayload = dynamicConfiguration.additionalPayload
    redirectUris = dynamicConfiguration.redirectUris
    dpopPolicy = dynamicConfiguration.dpopPolicy
  } else {
    const requestedScopesForChainedAuthorization = [
      ...new Set([
        ...requestedScopes,
        ...Object.values(requestedCredentialConfigurations).flatMap((configuration) =>
          configuration.scope ? [configuration.scope] : []
        ),
      ]),
    ]

    try {
      scopes = openId4VcIssuerService.getStaticChainedAuthorizationScopes({
        authorizationServerConfig,
        requestedScopes: requestedScopesForChainedAuthorization,
      })
    } catch (error) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.ServerError,
        },
        {
          internalMessage: `Invalid scope mapping for chained authorization server '${authorizationServerConfig.issuer}'.`,
          cause: error,
        }
      )
    }
  }

  if (redirectUris && !redirectUris.includes(parsedAuthorizationRequest.authorizationRequest.redirect_uri)) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidRequest,
        error_description: `Invalid 'redirect_uri' parameter.`,
      },
      {
        internalMessage: `Redirect URI '${parsedAuthorizationRequest.authorizationRequest.redirect_uri}' is not allowed for external authorization server '${authorizationServerConfig.issuer}'`,
      }
    )
  }

  const chainedDpop = await openId4VcIssuerService.getChainedDpopOptions(agentContext, {
    issuanceSession,
    chainedAuthorizationServerConfig: authorizationServerConfig,
    authorizationServerMetadata,
    createKey: true,
    policy: dpopPolicy,
  })

  // Store a new key before calling upstream, so a failed request doesn't orphan it and a retry reuses it
  if (chainedDpop.session && !issuanceSession.chainedIdentity?.externalDpop) {
    const externalDpop = chainedDpop.session
    issuanceSession.chainedIdentity = { ...issuanceSession.chainedIdentity, externalDpop }
    try {
      await agentContext.resolve(OpenId4VcIssuanceSessionRepository).update(agentContext, issuanceSession)
    } catch (error) {
      if (externalDpop.keyGeneratedForSession) {
        try {
          await agentContext
            .resolve(Kms.KeyManagementApi)
            .deleteKey({ keyId: externalDpop.keyId, backend: externalDpop.kmsBackend })
        } catch (cleanupError) {
          agentContext.config.logger.error(
            'Failed to delete DPoP key after storing it on the issuance session failed',
            {
              keyId: externalDpop.keyId,
              error: cleanupError,
            }
          )
        }
      }
      throw error
    }
  }

  const {
    authorizationRequestUrl,
    pkce,
    dpop: initiatedDpop,
  } = await oauth2Client.initiateAuthorization({
    authorizationServerMetadata,
    clientId: authorizationServerConfig.clientAuthentication.clientId,
    redirectUri,
    state: chainedIdentityState,
    scope: scopes.join(' '),
    additionalRequestPayload,
    dpop: chainedDpop.dpop,
  })

  if (chainedDpop.session) {
    chainedDpop.session.nonce = initiatedDpop?.nonce
  }

  issuanceSession.chainedIdentity = {
    ...issuanceSession.chainedIdentity,
    requestUriReferenceValue: utils.uuid(),
    externalAuthorizationRequestUrl: authorizationRequestUrl,
    requestUriExpiresAt: addSecondsToDate(new Date(), config.requestUriExpiresInSeconds),
    pkceCodeVerifier: pkce?.codeVerifier,
    externalState: chainedIdentityState,
    state: parsedAuthorizationRequest.authorizationRequest.state,
    redirectUri: parsedAuthorizationRequest.authorizationRequest.redirect_uri,
    externalAuthorizationServerMetadata: authorizationServerMetadata,
    externalDpop: chainedDpop.session,
  }

  const { pushedAuthorizationResponse } = authorizationServer.createPushedAuthorizationResponse({
    expiresInSeconds: config.requestUriExpiresInSeconds,
    requestUri: pushedAuthorizationRequestUriPrefix + issuanceSession.chainedIdentity.requestUriReferenceValue,
  })

  await openId4VcIssuerService.updateState(
    agentContext,
    issuanceSession,
    OpenId4VcIssuanceSessionState.AuthorizationInitiated
  )

  return { pushedAuthorizationResponse }
}

export function configurePushedAuthorizationRequestEndpoint(router: Router, config: OpenId4VcIssuerModuleConfig) {
  router.post(
    config.pushedAuthorizationRequestEndpoint,
    async (request: OpenId4VcIssuanceRequest, response: Response, next: NextFunction) => {
      const requestContext = getRequestContext(request)
      const { agentContext, issuer } = requestContext

      try {
        const config = agentContext.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
        const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
        const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer)
        const authorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext)
        const fullRequestUrl = joinUriParts(issuerMetadata.credentialIssuer.credential_issuer, [
          config.pushedAuthorizationRequestEndpoint,
        ])

        const requestLike = {
          headers: new Headers(request.headers as Record<string, string>),
          method: request.method as HttpMethod,
          url: fullRequestUrl,
        } as const

        const parseResult = await authorizationServer.parsePushedAuthorizationRequest({
          authorizationRequest: request.body,
          request: requestLike,
        })

        if (parseResult.authorizationRequestJwt) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidRequest,
            error_description: `Using JWT-secured authorization request is not supported.`,
          })
        }

        const requestedAuthorizationDetails = parseOpenIdCredentialAuthorizationDetails(
          parseResult.authorizationRequest.authorization_details,
          issuerMetadata,
          issuerMetadata.credentialIssuer.credential_configurations_supported
        )
        if (!parseResult.authorizationRequest.scope && !requestedAuthorizationDetails) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidScope,
            error_description: `Missing required 'scope' or 'authorization_details' parameter`,
          })
        }

        let issuanceSession: OpenId4VcIssuanceSessionRecord | null
        if (parseResult.authorizationRequest.issuer_state) {
          // Issuer-initiated: the request was initiated by a credential offer.
          issuanceSession = await openId4VcIssuerService.findSingleIssuanceSessionByQuery(agentContext, {
            issuerId: issuer.issuerId,
            issuerState: parseResult.authorizationRequest.issuer_state,
          })

          if (!issuanceSession) {
            throw new Oauth2ServerErrorResponseError(
              {
                error: Oauth2ErrorCodes.InvalidRequest,
                error_description: `Invalid 'issuer_state' parameter`,
              },
              {
                internalMessage: `Issuance session not found for 'issuer_state' parameter '${parseResult.authorizationRequest.issuer_state}'`,
              }
            )
          }
        } else {
          // Wallet-initiated: no credential offer. Let the application decide whether to allow it
          // and create the issuance session through the `getWalletInitiatedIssuanceSession` callback.
          const { requestedScopes, requestedCredentialConfigurations: scopeCredentialConfigurations } = parseResult
            .authorizationRequest.scope
            ? getRequestedCredentialConfigurationsForScope({
                credentialConfigurationsSupported: issuerMetadata.credentialIssuer.credential_configurations_supported,
                requestedScope: parseResult.authorizationRequest.scope,
              })
            : { requestedScopes: [], requestedCredentialConfigurations: {} }
          const requestedCredentialConfigurations = {
            ...scopeCredentialConfigurations,
            ...getCredentialConfigurationsForAuthorizationDetails(
              requestedAuthorizationDetails,
              issuerMetadata.credentialIssuer.credential_configurations_supported
            ),
          }

          if (Object.keys(requestedCredentialConfigurations).length === 0) {
            throw new Oauth2ServerErrorResponseError({
              error: Oauth2ErrorCodes.InvalidScope,
              error_description: `No requested credentials match with the credential configurations supported by the issuer.`,
            })
          }

          // The pushed authorization request endpoint can only handle the chained authorization
          // server flow. Presentation during issuance is only supported through the authorization
          // challenge endpoint.
          issuanceSession = await openId4VcIssuerService.getDynamicIssuanceSession(agentContext, {
            origin: 'pushedAuthorizationRequest',
            issuer,
            clientId: parseResult.authorizationRequest.client_id,
            requestedScopes,
            requestedAuthorizationDetails: requestedAuthorizationDetails ?? [],
            requestedCredentialConfigurations:
              requestedCredentialConfigurations as OpenId4VciCredentialConfigurationsSupportedWithFormats,
            supportedAuthorizationFlows: ['chained'],
            walletAttestation: parseResult.clientAttestation,
            dpop: parseResult.dpop,
            request: requestLike,
          })

          if (!issuanceSession) {
            throw new Oauth2ServerErrorResponseError(
              {
                error: Oauth2ErrorCodes.AccessDenied,
              },
              {
                internalMessage: `Received pushed authorization request without 'issuer_state', but the 'getDynamicIssuanceSession' callback is not configured on the openid4vc issuer module.`,
              }
            )
          }
        }

        const { pushedAuthorizationResponse } = await handlePushedAuthorizationRequest(agentContext, {
          issuanceSession,
          issuer,
          parsedAuthorizationRequest: parseResult,
          request: requestLike,
        })

        return sendJsonResponse(response, next, pushedAuthorizationResponse, undefined, 201)
      } catch (error) {
        if (error instanceof Oauth2ServerErrorResponseError) {
          return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
        }
        return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
      }
    }
  )
}
