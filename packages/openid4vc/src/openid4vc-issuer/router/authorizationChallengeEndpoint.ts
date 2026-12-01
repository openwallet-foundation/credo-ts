import type { AgentContext } from '@credo-ts/core'
import { joinUriParts, Kms, TypedArrayEncoder, utils } from '@credo-ts/core'
import type { HttpMethod, ParseAuthorizationChallengeRequestResult, RequestLike } from '@openid4vc/oauth2'
import { decodeJwt, Oauth2ErrorCodes, Oauth2ServerErrorResponseError } from '@openid4vc/oauth2'
import type { NextFunction, Response, Router } from 'express'
import {
  OpenId4VcVerificationSessionRepository,
  OpenId4VcVerificationSessionState,
  OpenId4VcVerifierApi,
} from '../../openid4vc-verifier'
import type { OpenId4VciCredentialConfigurationsSupportedWithFormats } from '../../shared'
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
import type { OpenId4VcIssuanceSessionRecord, OpenId4VcIssuerRecord } from '../repository'
import {
  getCredentialConfigurationsForAuthorizationDetails,
  parseOpenIdCredentialAuthorizationDetails,
} from '../util/authorizationDetails'
import { getPkceFromAuthorizationRequest } from '../util/pkce'
import { getClientAttestationToVerify } from '../util/walletAttestation'
import { handlePushedAuthorizationRequest } from './pushedAuthorizationRequestEndpoint'
import type { OpenId4VcIssuanceRequest } from './requestContext'

export function configureAuthorizationChallengeEndpoint(router: Router, config: OpenId4VcIssuerModuleConfig) {
  router.post(
    config.authorizationChallengeEndpointPath,
    async (request: OpenId4VcIssuanceRequest, response: Response, next: NextFunction) => {
      const requestContext = getRequestContext(request)
      const { agentContext, issuer } = requestContext

      try {
        const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
        const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer)
        const authorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext)
        const fullRequestUrl = joinUriParts(issuerMetadata.credentialIssuer.credential_issuer, [
          config.authorizationChallengeEndpointPath,
        ])
        const requestLike = {
          headers: new Headers(request.headers as Record<string, string>),
          method: request.method as HttpMethod,
          url: fullRequestUrl,
        } as const

        const parseResult = authorizationServer.parseAuthorizationChallengeRequest({
          authorizationChallengeRequest: request.body,
          request: requestLike,
        })

        const { authorizationChallengeRequest } = parseResult

        if (authorizationChallengeRequest.auth_session) {
          await handleAuthorizationChallengeWithAuthSession({
            response,
            next,
            parseResult,
            request: requestLike,
            agentContext,
            issuer,
          })
        } else {
          // First call, no auth_session yet
          await handleAuthorizationChallengeNoAuthSession({
            agentContext,
            issuer,
            parseResult,
            request: requestLike,
          })
        }
      } catch (error) {
        if (error instanceof Oauth2ServerErrorResponseError) {
          return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
        }
        return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
      }
    }
  )
}

/**
 * Handle authorization challenge request without auth session. This endpoint
 * may fall back to a Pushed Authorization Request if no presentation during issuance
 * is required.
 */
async function handleAuthorizationChallengeNoAuthSession(options: {
  agentContext: AgentContext
  issuer: OpenId4VcIssuerRecord
  parseResult: ParseAuthorizationChallengeRequestResult
  request: RequestLike
}) {
  const { agentContext, issuer, parseResult, request } = options
  const { authorizationChallengeRequest } = parseResult

  const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
  const config = agentContext.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
  const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer)
  // The first authorization server in the issuer metadata is the internal (Credo) authorization server
  const internalAuthorizationServerMetadata = issuerMetadata.authorizationServers[0]

  let requestedAuthorizationDetails = parseOpenIdCredentialAuthorizationDetails(
    authorizationChallengeRequest.authorization_details,
    issuerMetadata,
    issuerMetadata.credentialIssuer.credential_configurations_supported
  )
  if (!authorizationChallengeRequest.scope && !requestedAuthorizationDetails) {
    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.InvalidScope,
      error_description: `Missing required 'scope' or 'authorization_details' parameter`,
    })
  }

  let issuanceSession: OpenId4VcIssuanceSessionRecord | null
  if (authorizationChallengeRequest.issuer_state) {
    issuanceSession = await openId4VcIssuerService.findSingleIssuanceSessionByQuery(agentContext, {
      issuerId: issuer.issuerId,
      issuerState: authorizationChallengeRequest.issuer_state,
    })

    const allowedStates = [OpenId4VcIssuanceSessionState.OfferCreated, OpenId4VcIssuanceSessionState.OfferUriRetrieved]
    if (!issuanceSession || !allowedStates.includes(issuanceSession.state)) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.InvalidRequest,
          error_description: `Invalid 'issuer_state' parameter`,
        },
        {
          internalMessage: !issuanceSession
            ? `Issuance session not found for 'issuer_state' parameter '${authorizationChallengeRequest.issuer_state}'`
            : `Issuance session '${issuanceSession.id}' has state '${
                issuanceSession.state
              }' but expected one of ${allowedStates.join(', ')}`,
        }
      )
    }
  } else {
    const { requestedScopes, requestedCredentialConfigurations: scopeCredentialConfigurations } =
      authorizationChallengeRequest.scope
        ? getRequestedCredentialConfigurationsForScope({
            credentialConfigurationsSupported: issuerMetadata.credentialIssuer.credential_configurations_supported,
            requestedScope: authorizationChallengeRequest.scope,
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

    issuanceSession = await openId4VcIssuerService.getDynamicIssuanceSession(agentContext, {
      origin: 'authorizationChallengeRequest',
      issuer,
      clientId: authorizationChallengeRequest.client_id,
      requestedAuthorizationDetails: requestedAuthorizationDetails ?? [],
      requestedScopes,
      requestedCredentialConfigurations:
        requestedCredentialConfigurations as OpenId4VciCredentialConfigurationsSupportedWithFormats,
      supportedAuthorizationFlows: ['chained', 'presentation'],
      walletAttestation: parseResult.clientAttestation,
      dpop: parseResult.dpop,
      request,
    })

    if (!issuanceSession) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.AccessDenied,
        },
        {
          internalMessage: `Received authorization challenge request without 'issuer_state', and the 'getDynamicIssuanceSession' callback is not configured on the openid4vc issuer module.`,
        }
      )
    }
  }

  if (issuanceSession?.chainedIdentity?.externalAuthorizationServerUrl) {
    const clientId =
      parseResult.authorizationChallengeRequest.client_id ??
      (parseResult.clientAttestation?.clientAttestationJwt
        ? // FIXME: export scheme for client attestation jwt
          // FIXME: add sub to base jwt type
          decodeJwt({
            jwt: parseResult.clientAttestation.clientAttestationJwt,
          }).payload.sub
        : undefined)

    if (!clientId || typeof clientId !== 'string') {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidClient,
        error_description: `Missing required 'client_id' parameter in authorization request.`,
      })
    }

    const { pushedAuthorizationResponse } = await handlePushedAuthorizationRequest(agentContext, {
      issuer,
      issuanceSession,
      parsedAuthorizationRequest: {
        clientAttestation: parseResult.clientAttestation,
        dpop: parseResult.dpop,
        authorizationRequest: {
          ...parseResult.authorizationChallengeRequest,
          response_type: 'code',
          client_id: clientId,
        },
      },
      request,
    })

    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.RedirectToWeb,
      error_description: 'Authorization required before issuance',
      ...pushedAuthorizationResponse,
    })
  }

  // From here on 'presentation' MUST be required
  if (!issuanceSession.presentation?.required) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidRequest,
        error_description: `Invalid 'issuer_state' parameter`,
      },
      {
        internalMessage: `Neither presentation during issuance or identity chaining was configured on issuance session '${issuanceSession.id}'`,
      }
    )
  }

  if (!config.getVerificationSession) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.ServerError,
      },
      {
        internalMessage: `Missing required 'getVerificationSession' callback in openid4vc issuer module config. This callback is required for presentation during issuance flows.`,
      }
    )
  }

  const walletPkce = getPkceFromAuthorizationRequest({
    authorizationRequest: authorizationChallengeRequest,
    // First session config, fall back to global config
    required: issuanceSession.pkce?.required ?? config.pkceRequired,
  })

  const authorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext, { issuanceSession })

  // First session config, fall back to global config
  const walletAttestationRequired = issuanceSession.walletAttestation?.required ?? config.walletAttestationsRequired

  const { clientAttestation, dpop } = await authorizationServer.verifyAuthorizationChallengeRequest({
    authorizationChallengeRequest,
    authorizationServerMetadata: internalAuthorizationServerMetadata,
    request,
    clientAttestation: {
      ...getClientAttestationToVerify(config, parseResult.clientAttestation, walletAttestationRequired),
      required: walletAttestationRequired,
      expectedConfirmationJwkThumbprint: issuanceSession.walletAttestation?.confirmationJwkThumbprint,
      // NOTE: `ensureConfirmationKeyMatchesDpopKey` is intentionally not set. Per draft §7.2/§7.3 the DPoP key
      // only has to match the attestation `cnf.jwk` in DPoP combined mode, which this endpoint doesn't support.
    },
    dpop: {
      ...parseResult.dpop,
      allowedSigningAlgs: internalAuthorizationServerMetadata.dpop_signing_alg_values_supported,
      // A per-session DPoP setting takes precedence over the global authorization request requirement.
      required: (issuanceSession.dpop?.required ?? config.dpopRequired) === true,
    },
  })

  await openId4VcIssuerService.verifyClientAttestationPopChallenge(agentContext, issuer, {
    clientAttestation,
    required: config.clientAttestationPopChallengeRequired,
  })

  // Bind dpop jwk thumbprint to session
  if (dpop)
    issuanceSession.dpop = {
      // If dpop is provided at the start, it's required from now on.
      required: true,
      dpopJkt: dpop.jwkThumbprint,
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
    authorizationChallengeRequest.authorization_details,
    issuerMetadata,
    offeredCredentialConfigurations
  )

  const allowedScopes = getScopesFromCredentialConfigurationsSupported(offeredCredentialConfigurations)
  const requestedScopes = authorizationChallengeRequest.scope
    ? getAllowedAndRequestedScopeValues({
        allowedScopes,
        requestedScope: authorizationChallengeRequest.scope,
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

  const {
    authorizationRequest,
    verificationSession,
    scopes: presentationScopes,
  } = await config.getVerificationSession({
    agentContext,
    issuanceSession,
    requestedCredentialConfigurations,
    scopes: requestedScopes,
  })

  const kms = agentContext.resolve(Kms.KeyManagementApi)
  // Store presentation during issuance session on the record
  verificationSession.presentationDuringIssuanceSession = TypedArrayEncoder.toBase64Url(kms.randomBytes({ length: 32 }))
  await agentContext.dependencyManager
    .resolve(OpenId4VcVerificationSessionRepository)
    .update(agentContext, verificationSession)

  const authSession = TypedArrayEncoder.toBase64Url(kms.randomBytes({ length: 32 }))
  issuanceSession.authorization = {
    ...issuanceSession.authorization,
    scopes: presentationScopes,
  }
  issuanceSession.presentation = {
    required: true,
    authSession,
    openId4VcVerificationSessionId: verificationSession.id,
  }

  // If client attestation is used we have verified this client_id matches with the sub
  // of the wallet attestation
  issuanceSession.clientId = clientAttestation?.clientAttestation.payload.sub ?? authorizationChallengeRequest.client_id

  await openId4VcIssuerService.updateState(
    agentContext,
    issuanceSession,
    OpenId4VcIssuanceSessionState.AuthorizationInitiated
  )

  const authorizationChallengeErrorResponse = authorizationServer.createAuthorizationChallengePresentationErrorResponse(
    {
      authSession,
      presentation: authorizationRequest,
      errorDescription: 'Presentation required before issuance',
    }
  )
  throw new Oauth2ServerErrorResponseError(authorizationChallengeErrorResponse)
}

async function handleAuthorizationChallengeWithAuthSession(options: {
  response: Response
  agentContext: AgentContext
  issuer: OpenId4VcIssuerRecord
  next: NextFunction
  parseResult: ParseAuthorizationChallengeRequestResult
  request: RequestLike
}) {
  const { agentContext, issuer, parseResult, request, response, next } = options
  const { authorizationChallengeRequest } = parseResult

  const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
  const config = agentContext.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
  const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer)
  // The first authorization server in the issuer metadata is the internal (Credo) authorization server
  const internalAuthorizationServerMetadata = issuerMetadata.authorizationServers[0]

  const verifierApi = agentContext.dependencyManager.resolve(OpenId4VcVerifierApi)

  // NOTE: we ignore scope, issuer_state etc.. parameters if auth_session is present
  // should we validate that these are not in the request? I'm not sure what best practice would be here

  const issuanceSession = await openId4VcIssuerService.findSingleIssuanceSessionByQuery(agentContext, {
    issuerId: issuer.issuerId,
    presentationAuthSession: authorizationChallengeRequest.auth_session,
  })
  const allowedStates = [OpenId4VcIssuanceSessionState.AuthorizationInitiated]
  if (
    !issuanceSession?.presentation?.openId4VcVerificationSessionId ||
    !issuanceSession.presentation.authSession ||
    !allowedStates.includes(issuanceSession.state)
  ) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidSession,
        error_description: `Invalid 'auth_session'`,
      },
      {
        internalMessage: !issuanceSession
          ? `Issuance session not found for 'auth_session' parameter '${authorizationChallengeRequest.auth_session}'`
          : !issuanceSession?.presentation
            ? `Issuance session '${issuanceSession.id}' has no 'presentation'. This should not happen and means state is corrupted`
            : `Issuance session '${issuanceSession.id}' has state '${
                issuanceSession.state
              }' but expected one of ${allowedStates.join(', ')}`,
      }
    )
  }

  const authorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext, { issuanceSession })
  const { clientAttestation, dpop } = await authorizationServer.verifyAuthorizationChallengeRequest({
    authorizationChallengeRequest,
    authorizationServerMetadata: internalAuthorizationServerMetadata,
    request,
    clientAttestation: {
      ...getClientAttestationToVerify(
        config,
        parseResult.clientAttestation,
        issuanceSession.walletAttestation?.required
      ),
      // We only look at the issuance session here. If it is required
      // it will be defined on the issuance session now.
      required: issuanceSession.walletAttestation?.required,
      expectedConfirmationJwkThumbprint: issuanceSession.walletAttestation?.confirmationJwkThumbprint,
      // NOTE: `ensureConfirmationKeyMatchesDpopKey` is intentionally not set. Per draft §7.2/§7.3 the DPoP key
      // only has to match the attestation `cnf.jwk` in DPoP combined mode, which this endpoint doesn't support.
    },
    dpop: {
      ...parseResult.dpop,
      allowedSigningAlgs: internalAuthorizationServerMetadata.dpop_signing_alg_values_supported,
      // We only look at the issuance session here. If it is required
      // it will be defined on the issuance session now.
      required: issuanceSession.dpop?.required === true,
    },
  })

  await openId4VcIssuerService.verifyClientAttestationPopChallenge(agentContext, issuer, {
    clientAttestation,
    required: config.clientAttestationPopChallengeRequired,
  })

  if (dpop && dpop.jwkThumbprint !== issuanceSession.dpop?.dpopJkt) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidDpopProof,
        error_description: 'Invalid jwk thumbprint',
      },
      {
        internalMessage: `DPoP JWK thumbprint '${dpop.jwkThumbprint}' does not match expected value '${issuanceSession.dpop?.dpopJkt}'`,
      }
    )
  }

  if (clientAttestation && clientAttestation.clientAttestation.payload.sub !== issuanceSession.clientId) {
    throw new Oauth2ServerErrorResponseError(
      {
        error: Oauth2ErrorCodes.InvalidClient,
        error_description: 'Invalid client',
      },
      {
        internalMessage: `Client id '${authorizationChallengeRequest.client_id}' from authorization challenge request does not match client id '${issuanceSession.clientId}' on issuance session`,
      }
    )
  }

  const { openId4VcVerificationSessionId } = issuanceSession.presentation

  await verifierApi
    .getVerificationSessionById(openId4VcVerificationSessionId)
    .catch(async () => {
      // Issuance session is corrupted
      issuanceSession.errorMessage = `Associated openId4VcVerificationSessionRecord with id '${openId4VcVerificationSessionId}' does not exist`
      await openId4VcIssuerService.updateState(agentContext, issuanceSession, OpenId4VcIssuanceSessionState.Error)

      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.InvalidSession,
          error_description: `Invalid 'auth_session'`,
        },
        {
          internalMessage: `Openid4vc verification session with id '${openId4VcVerificationSessionId}' not found during issuance session with id '${issuanceSession.id}'`,
        }
      )
    })
    .then(async (verificationSession) => {
      // Issuance session cannot be used anymore
      if (verificationSession.state === OpenId4VcVerificationSessionState.Error) {
        issuanceSession.errorMessage = `Associated openId4VcVerificationSessionRecord with id '${openId4VcVerificationSessionId}' has error state`
        await openId4VcIssuerService.updateState(agentContext, issuanceSession, OpenId4VcIssuanceSessionState.Error)
      }

      if (
        verificationSession.state !== OpenId4VcVerificationSessionState.ResponseVerified ||
        authorizationChallengeRequest.presentation_during_issuance_session !==
          verificationSession.presentationDuringIssuanceSession
      ) {
        throw new Oauth2ServerErrorResponseError(
          {
            error: Oauth2ErrorCodes.InvalidSession,
            error_description: `Invalid presentation for 'auth_session'`,
          },
          {
            internalMessage:
              verificationSession.state !== OpenId4VcVerificationSessionState.ResponseVerified
                ? `Openid4vc verification session with id '${openId4VcVerificationSessionId}' has state '${verificationSession.state}', while '${OpenId4VcVerificationSessionState.ResponseVerified}' was expected.`
                : `Openid4vc verification session with id '${openId4VcVerificationSessionId}' has 'presentation_during_issuance_session' '${verificationSession.presentationDuringIssuanceSession}', but authorization challenge request provided value '${authorizationChallengeRequest.presentation_during_issuance_session}'.`,
          }
        )
      }
    })

  // Grant authorization
  const kms = agentContext.resolve(Kms.KeyManagementApi)
  const authorizationCode = TypedArrayEncoder.toBase64Url(kms.randomBytes({ length: 32 }))
  const authorizationCodeExpiresAt = utils.addSecondsToDate(new Date(), config.authorizationCodeExpiresInSeconds)

  issuanceSession.authorization = {
    ...issuanceSession.authorization,
    code: authorizationCode,
    codeExpiresAt: authorizationCodeExpiresAt,
  }

  // TODO: we need to start using locks so we can't get corrupted state
  await openId4VcIssuerService.updateState(
    agentContext,
    issuanceSession,
    OpenId4VcIssuanceSessionState.AuthorizationGranted
  )

  const { authorizationChallengeResponse } = authorizationServer.createAuthorizationChallengeResponse({
    authorizationCode,
  })

  return sendJsonResponse(response, next, authorizationChallengeResponse)
}
