import { joinUriParts, utils } from '@credo-ts/core'
import type { HttpMethod } from '@openid4vc/oauth2'
import { Oauth2ErrorCodes, Oauth2ResourceUnauthorizedError, Oauth2ServerErrorResponseError } from '@openid4vc/oauth2'
import {
  type CredentialConfigurationsSupportedWithFormats,
  getCredentialConfigurationsMatchingRequestFormat,
} from '@openid4vc/openid4vci'
import type { Response, Router } from 'express'
import { getCredentialConfigurationsSupportedForScopes, type OpenId4VciParsedCredentialRequest } from '../../shared'
import {
  getRequestContext,
  sendJsonResponse,
  sendOauth2ErrorResponse,
  sendUnauthorizedError,
  sendUnknownServerErrorResponse,
} from '../../shared/router'
import { decodeUnverifiedAccessToken } from '../externalAuthorizationServerCache'
import { OpenId4VcIssuanceSessionState } from '../OpenId4VcIssuanceSessionState'
import type { OpenId4VcIssuerModuleConfig } from '../OpenId4VcIssuerModuleConfig'
import { getCredentialRequestDecryptionMetadata, OpenId4VcIssuerService } from '../OpenId4VcIssuerService'
import { OpenId4VcIssuanceSessionRecord, OpenId4VcIssuanceSessionRepository } from '../repository'
import { getOpenId4VciVersion } from '../util/openId4VciVersion'
import type { OpenId4VcIssuanceRequest } from './requestContext'

export function configureCredentialEndpoint(router: Router, config: OpenId4VcIssuerModuleConfig) {
  router.post(config.credentialEndpointPath, async (request: OpenId4VcIssuanceRequest, response: Response, next) => {
    const { agentContext, issuer } = getRequestContext(request)
    const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
    // Read before verification, to only fetch the authorization server and key the token needs. An opaque
    // token has no issuer, so every authorization server is fetched to introspect it
    const unverifiedAccessToken = decodeUnverifiedAccessToken(request.headers.authorization)
    const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(
      agentContext,
      issuer,
      unverifiedAccessToken.issuer ? [unverifiedAccessToken.issuer] : true
    )
    const vcIssuer = openId4VcIssuerService.getIssuer(agentContext, { issuer })
    const resourceServer = openId4VcIssuerService.getResourceServer(agentContext, issuer, issuerMetadata, {
      jwksKid: unverifiedAccessToken.kid,
    })

    const fullRequestUrl = joinUriParts(issuerMetadata.credentialIssuer.credential_issuer, [
      config.credentialEndpointPath,
    ])
    const resourceRequestResult = await resourceServer
      .verifyResourceRequest({
        authorizationServers: issuerMetadata.authorizationServers,
        resourceServer: issuerMetadata.credentialIssuer.credential_issuer,
        request: {
          headers: new Headers(request.headers as Record<string, string>),
          method: request.method as HttpMethod,
          url: fullRequestUrl,
        },
      })
      .catch((error) => {
        // Only a rejected token or DPoP proof is a client error, anything else (e.g. a misconfigured resource server) is ours
        if (error instanceof Oauth2ResourceUnauthorizedError) {
          sendUnauthorizedError(response, next, agentContext.config.logger, error)
        } else {
          sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
        }
      })
    if (!resourceRequestResult) return
    const { tokenPayload, accessToken, scheme, authorizationServer } = resourceRequestResult

    const issuanceSessionRepository = agentContext.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)

    let parsedCredentialRequest: OpenId4VciParsedCredentialRequest
    try {
      parsedCredentialRequest = await vcIssuer.parseCredentialRequest({
        credentialRequest: request.body,
        contentType: request.headers['content-type'],
        issuerMetadata: getCredentialRequestDecryptionMetadata(issuerMetadata, issuer),
      })
    } catch (error) {
      if (error instanceof Oauth2ServerErrorResponseError) {
        return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
      }
      return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
    }

    let issuanceSession: OpenId4VcIssuanceSessionRecord | null = null
    let subjectWasSet = false
    const preAuthorizedCode =
      typeof tokenPayload['pre-authorized_code'] === 'string' ? tokenPayload['pre-authorized_code'] : undefined
    const issuerState = typeof tokenPayload.issuer_state === 'string' ? tokenPayload.issuer_state : undefined

    const subject = tokenPayload.sub
    if (!subject) {
      return sendOauth2ErrorResponse(
        response,
        next,
        agentContext.config.logger,
        new Oauth2ServerErrorResponseError(
          {
            error: Oauth2ErrorCodes.ServerError,
          },
          {
            internalMessage: `Received token without 'sub' claim. Subject is required for binding issuance session`,
          }
        )
      )
    }

    // Already handle request without format/credential_configuration_id. Simplifies next code sections
    if (!parsedCredentialRequest.format && !parsedCredentialRequest.credentialConfiguration) {
      return sendOauth2ErrorResponse(
        response,
        next,
        agentContext.config.logger,
        new Oauth2ServerErrorResponseError({
          // Credo never grants credential_identifiers in the token response, so any identifier is unknown
          error: parsedCredentialRequest.credentialIdentifier
            ? Oauth2ErrorCodes.UnknownCredentialIdentifier
            : Oauth2ErrorCodes.UnsupportedCredentialFormat,
          error_description: parsedCredentialRequest.credentialIdentifier
            ? `Credential identifier '${parsedCredentialRequest.credentialIdentifier}' is unknown`
            : parsedCredentialRequest.credentialConfigurationId
              ? `Credential configuration '${parsedCredentialRequest.credentialConfigurationId}' not supported`
              : `Credential format '${parsedCredentialRequest.credentialRequest.format}' not supported`,
        })
      )
    }

    if (preAuthorizedCode || issuerState) {
      issuanceSession = await issuanceSessionRepository.findSingleByQuery(agentContext, {
        issuerId: issuer.issuerId,
        preAuthorizedCode,
        issuerState,
      })

      if (!issuanceSession) {
        agentContext.config.logger.warn(
          `No issuance session found for incoming credential request for issuer ${
            issuer.issuerId
          } but access token data has ${
            issuerState ? 'issuer_state' : 'pre-authorized_code'
          }. Returning error response`,
          {
            tokenPayload,
          }
        )

        return sendOauth2ErrorResponse(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ServerErrorResponseError(
            {
              error: Oauth2ErrorCodes.CredentialRequestDenied,
            },
            {
              internalMessage: `No issuance session found for incoming credential request for issuer ${issuer.issuerId} and access token data`,
            }
          )
        )
      }

      // Use issuance session dpop config
      if (issuanceSession.dpop?.required && !resourceRequestResult.dpop) {
        return sendUnauthorizedError(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ResourceUnauthorizedError('Missing required DPoP proof', {
            scheme,
            error: Oauth2ErrorCodes.InvalidDpopProof,
          })
        )
      }

      // A failed session keeps the error that failed it. The subject isn't verified yet, so the response is the same
      // as for an unknown session
      if (issuanceSession.state === OpenId4VcIssuanceSessionState.Error) {
        return sendOauth2ErrorResponse(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ServerErrorResponseError(
            {
              error: Oauth2ErrorCodes.CredentialRequestDenied,
            },
            {
              internalMessage: `Issuance session '${issuanceSession.id}' failed and does not accept credential requests. Returning error response`,
            }
          )
        )
      }

      const expiresAt =
        issuanceSession.expiresAt ??
        utils.addSecondsToDate(issuanceSession.createdAt, config.statefulCredentialOfferExpirationInSeconds)

      // Verify the issuance session subject
      if (issuanceSession.authorization?.subject) {
        if (issuanceSession.authorization.subject !== tokenPayload.sub) {
          return sendOauth2ErrorResponse(
            response,
            next,
            agentContext.config.logger,
            new Oauth2ServerErrorResponseError(
              {
                error: Oauth2ErrorCodes.CredentialRequestDenied,
              },
              {
                internalMessage: `Issuance session authorization subject does not match with the token payload subject for issuance session '${issuanceSession.id}'. Returning error response`,
              }
            )
          )
        }
      }

      // Stateful session expired
      else if (Date.now() > expiresAt.getTime()) {
        return sendOauth2ErrorResponse(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ServerErrorResponseError({
            // What is the best error here?
            error: Oauth2ErrorCodes.CredentialRequestDenied,
            error_description: 'Session expired',
          })
        )
      } else {
        issuanceSession.authorization = {
          ...issuanceSession.authorization,
          subject: tokenPayload.sub,
        }
        // Not saved here: the subject is stored with the credential response, or when the request fails
        subjectWasSet = true
      }
    }

    const isExistingSession = issuanceSession !== null
    if (!issuanceSession) {
      // No session bound to the access token. This is a dynamic (wallet-initiated) issuance request
      // for an external authorization server. The credential configurations that can be issued are
      // derived from the access token scope and the credential request.
      const configurationsForScope = getCredentialConfigurationsSupportedForScopes(
        issuerMetadata.credentialIssuer.credential_configurations_supported,
        tokenPayload.scope?.split(' ') ?? []
      )

      // All credential configurations that match the request scope and credential request
      // This is just so we don't create an issuance session that will fail immediately after
      let configurationsForToken: CredentialConfigurationsSupportedWithFormats = {}

      if (parsedCredentialRequest.credentialConfigurationId && parsedCredentialRequest.credentialConfiguration) {
        if (configurationsForScope[parsedCredentialRequest.credentialConfigurationId]) {
          configurationsForToken = {
            [parsedCredentialRequest.credentialConfigurationId]: parsedCredentialRequest.credentialConfiguration,
          }
        }
      } else if (parsedCredentialRequest.format) {
        configurationsForToken = getCredentialConfigurationsMatchingRequestFormat({
          issuerMetadata,
          requestFormat: parsedCredentialRequest.format,
        })
      }

      if (Object.keys(configurationsForToken).length === 0) {
        return sendUnauthorizedError(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ResourceUnauthorizedError(
            'No credential configurations match credential request and access token scope',
            {
              scheme,
              error: Oauth2ErrorCodes.InsufficientScope,
            }
          ),
          // Forbidden for InsufficientScope
          403
        )
      }

      // Resolve a dynamic (wallet-initiated) issuance session for the external authorization server
      // flow. This invokes the `getDynamicIssuanceSession` callback, or falls back to the deprecated
      // `allowDynamicIssuanceSessions` config. Throws an oauth2 error if the request is denied or
      // neither is configured.
      try {
        issuanceSession = await openId4VcIssuerService.getDynamicIssuanceSession(agentContext, {
          origin: 'credentialRequest',
          issuer,
          clientId: tokenPayload.client_id,
          requestedScopes: tokenPayload.scope?.split(' ') ?? [],
          requestedCredentialConfigurations: configurationsForToken,
          supportedAuthorizationFlows: ['external'],
          accessTokenPayload: tokenPayload,
        })
      } catch (error) {
        if (error instanceof Oauth2ServerErrorResponseError) {
          return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
        }
        return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
      }

      // If the created session requires DPoP, ensure a DPoP proof was provided in the request.
      if (issuanceSession.dpop?.required && !resourceRequestResult.dpop) {
        return sendUnauthorizedError(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ResourceUnauthorizedError('Missing required DPoP proof', {
            scheme,
            error: Oauth2ErrorCodes.InvalidDpopProof,
          })
        )
      }
    }

    // A request for a finished session is denied without changing the session
    if (issuanceSession.isFinishedState) {
      return sendOauth2ErrorResponse(
        response,
        next,
        agentContext.config.logger,
        new Oauth2ServerErrorResponseError(
          {
            error: Oauth2ErrorCodes.CredentialRequestDenied,
          },
          {
            internalMessage: `Received credential request for issuance session '${issuanceSession.id}' in state '${issuanceSession.state}'. Returning error response`,
          }
        )
      )
    }

    const previousState = issuanceSession.state
    try {
      const { credentialResponse, credentialResponseJwt } = await openId4VcIssuerService.createCredentialResponse(
        agentContext,
        {
          issuanceSession,
          issuanceSessionIsNew: !isExistingSession,
          issuer,
          parsedCredentialRequest,
          authorization: {
            authorizationServer,
            accessToken: {
              payload: tokenPayload,
              value: accessToken,
            },
          },
        }
      )

      if (credentialResponseJwt) {
        response
          .type('application/jwt')
          .status(credentialResponse.transaction_id ? 202 : 200)
          .send(credentialResponseJwt)
        return next()
      }

      return sendJsonResponse(
        response,
        next,
        credentialResponse,
        undefined,
        credentialResponse.transaction_id ? 202 : 200
      )
    } catch (error) {
      // A wallet recovers from invalid_nonce with a fresh nonce from the nonce endpoint. Before draft 15 there is
      // no nonce endpoint or invalid_nonce, and an invalid_proof carries the c_nonce to retry with.
      const errorCode = error instanceof Oauth2ServerErrorResponseError ? error.errorResponse.error : undefined
      const canRetry =
        isExistingSession &&
        (errorCode === Oauth2ErrorCodes.InvalidNonce ||
          (errorCode === Oauth2ErrorCodes.InvalidProof &&
            getOpenId4VciVersion(issuanceSession, parsedCredentialRequest) === 'v1.draft11-14'))

      if (issuanceSession && !canRetry) {
        issuanceSession.errorMessage =
          typeof error.message === 'string' && error.message !== ''
            ? error.message
            : 'Failed to create a credential response'
        await openId4VcIssuerService.updateState(agentContext, issuanceSession, OpenId4VcIssuanceSessionState.Error, {
          isNew: !isExistingSession,
        })
      } else if (subjectWasSet || issuanceSession.state !== previousState) {
        // The subject binds the session, so it is stored even when the wallet can retry
        await issuanceSessionRepository
          .update(agentContext, issuanceSession)
          .catch((error) => agentContext.config.logger.error('Failed to store issuance session', { error }))
      }

      if (error instanceof Oauth2ServerErrorResponseError) {
        return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
      }
      if (error instanceof Oauth2ResourceUnauthorizedError) {
        return sendUnauthorizedError(response, next, agentContext.config.logger, error)
      }

      return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
    }
  })
}
