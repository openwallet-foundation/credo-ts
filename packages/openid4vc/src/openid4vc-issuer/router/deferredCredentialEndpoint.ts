import { joinUriParts, utils } from '@credo-ts/core'
import type { HttpMethod } from '@openid4vc/oauth2'
import { Oauth2ErrorCodes, Oauth2ResourceUnauthorizedError, Oauth2ServerErrorResponseError } from '@openid4vc/oauth2'
import type { Response, Router } from 'express'
import type { OpenId4VciParsedDeferredCredentialRequest } from '../../shared'
import {
  getRequestContext,
  sendJsonResponse,
  sendOauth2ErrorResponse,
  sendUnauthorizedError,
  sendUnknownServerErrorResponse,
} from '../../shared/router'
import { OpenId4VcIssuanceSessionStateError } from '../OpenId4VcIssuanceSessionStateError'
import type { OpenId4VcIssuerModuleConfig } from '../OpenId4VcIssuerModuleConfig'
import { getCredentialRequestDecryptionMetadata, OpenId4VcIssuerService } from '../OpenId4VcIssuerService'
import { OpenId4VcIssuanceSessionRepository } from '../repository'
import type { OpenId4VcIssuanceRequest } from './requestContext'

export function configureDeferredCredentialEndpoint(router: Router, config: OpenId4VcIssuerModuleConfig) {
  router.post(
    config.deferredCredentialEndpointPath,
    async (request: OpenId4VcIssuanceRequest, response: Response, next) => {
      const { agentContext, issuer } = getRequestContext(request)
      const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
      const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer, true)
      const vcIssuer = openId4VcIssuerService.getIssuer(agentContext, { issuer })
      const resourceServer = openId4VcIssuerService.getResourceServer(agentContext, issuer, issuerMetadata)

      const fullRequestUrl = joinUriParts(issuerMetadata.credentialIssuer.credential_issuer, [
        config.deferredCredentialEndpointPath,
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

      let parsedCredentialRequest: OpenId4VciParsedDeferredCredentialRequest
      try {
        parsedCredentialRequest = await vcIssuer.parseDeferredCredentialRequest({
          deferredCredentialRequest: request.body,
          contentType: request.headers['content-type'],
          issuerMetadata: getCredentialRequestDecryptionMetadata(issuerMetadata, issuer),
        })
      } catch (error) {
        if (error instanceof Oauth2ServerErrorResponseError) {
          return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
        }
        return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
      }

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

      if (!issuerState && !preAuthorizedCode) {
        return sendOauth2ErrorResponse(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ServerErrorResponseError(
            {
              error: Oauth2ErrorCodes.InvalidRequest,
            },
            {
              internalMessage: `Received deferred credential request without 'pre-authorized_code' or 'issuer_state' claim. At least one of these claims is required to identify the issuance session`,
            }
          )
        )
      }

      // A session bound to another subject gets the same response as an unknown session, so the response doesn't
      // reveal that the session exists
      const sendIssuanceSessionNotFound = (internalMessage: string) =>
        sendOauth2ErrorResponse(
          response,
          next,
          agentContext.config.logger,
          new Oauth2ServerErrorResponseError({ error: Oauth2ErrorCodes.InvalidTransactionId }, { internalMessage })
        )

      const issuanceSession = await issuanceSessionRepository.findSingleByQuery(agentContext, {
        issuerId: issuer.issuerId,
        preAuthorizedCode,
        issuerState,
      })

      if (!issuanceSession) {
        agentContext.config.logger.warn(
          `No issuance session found for incoming deferred credential request for issuer ${
            issuer.issuerId
          } but access token data has ${
            issuerState ? 'issuer_state' : 'pre-authorized_code'
          }. Returning error response`,
          {
            tokenPayload,
          }
        )

        return sendIssuanceSessionNotFound(
          `No issuance session found for incoming credential request for issuer ${issuer.issuerId}, access token data and transaction id`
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

      // Verify the issuance session subject
      if (issuanceSession.authorization?.subject && issuanceSession.authorization.subject !== tokenPayload.sub) {
        return sendIssuanceSessionNotFound(
          `Issuance session authorization subject does not match with the token payload subject for issuance session '${issuanceSession.id}'`
        )
      }

      const expiresAt =
        issuanceSession.expiresAt ??
        utils.addSecondsToDate(issuanceSession.createdAt, config.statefulCredentialOfferExpirationInSeconds)

      if (Date.now() > expiresAt.getTime()) {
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
      }

      try {
        const { deferredCredentialResponse, deferredCredentialResponseJwt } =
          await openId4VcIssuerService.createDeferredCredentialResponse(agentContext, {
            issuanceSession,
            issuer,
            deferredCredentialRequest: parsedCredentialRequest.deferredCredentialRequest,
            authorization: {
              authorizationServer,
              accessToken: {
                payload: tokenPayload,
                value: accessToken,
              },
            },
          })

        if (deferredCredentialResponseJwt) {
          response
            .type('application/jwt')
            .status(deferredCredentialResponse.interval ? 202 : 200)
            .send(deferredCredentialResponseJwt)
          return next()
        }

        return sendJsonResponse(
          response,
          next,
          deferredCredentialResponse,
          undefined,
          deferredCredentialResponse.interval ? 202 : 200
        )
      } catch (error) {
        // A request that the session state doesn't allow, such as one for an unknown or already completed
        // transaction, doesn't end the session
        if (!(error instanceof OpenId4VcIssuanceSessionStateError)) {
          await openId4VcIssuerService.updateStateToError(
            agentContext,
            issuanceSession,
            typeof error.message === 'string' && error.message !== ''
              ? error.message
              : 'Failed to create a deferred credential response'
          )
        }

        if (error instanceof Oauth2ServerErrorResponseError) {
          return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
        }
        if (error instanceof Oauth2ResourceUnauthorizedError) {
          return sendUnauthorizedError(response, next, agentContext.config.logger, error)
        }

        return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
      }
    }
  )
}
