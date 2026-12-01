import { type AgentContext, CredoError, joinUriParts, type Query, utils } from '@credo-ts/core'
import type { HttpMethod, VerifyAccessTokenRequestReturn } from '@openid4vc/oauth2'
import {
  authorizationCodeGrantIdentifier,
  decodeJwt,
  Oauth2ErrorCodes,
  Oauth2ServerErrorResponseError,
  preAuthorizedCodeGrantIdentifier,
  refreshTokenGrantIdentifier,
} from '@openid4vc/oauth2'
import type { NextFunction, Response, Router } from 'express'
import { getCredentialConfigurationsSupportedForScopes, getOfferedCredentials } from '../../shared'
import {
  getRequestContext,
  sendJsonResponse,
  sendOauth2ErrorResponse,
  sendUnknownServerErrorResponse,
} from '../../shared/router'
import { getAccessTokenSigner } from '../../shared/utils'
import { OpenId4VcIssuanceSessionState } from '../OpenId4VcIssuanceSessionState'
import type { OpenId4VcIssuerModuleConfig } from '../OpenId4VcIssuerModuleConfig'
import { OpenId4VcIssuerService } from '../OpenId4VcIssuerService'
import { OpenId4VcIssuanceSessionRecord, OpenId4VcIssuanceSessionRepository } from '../repository'
import {
  getCredentialConfigurationsForAuthorizationDetails,
  parseOpenIdCredentialAuthorizationDetails,
} from '../util/authorizationDetails'
import { getOpenId4VciVersion } from '../util/openId4VciVersion'
import { getClientAttestationToVerify } from '../util/walletAttestation'
import type { OpenId4VcIssuanceRequest } from './requestContext'

// draft 09 §6.1 response header carrying a fresh client attestation challenge. The oid4vc-ts library
// does not export this constant, so it is defined locally.
const oauthClientAttestationChallengeHeader = 'OAuth-Client-Attestation-Challenge'

export function configureAccessTokenEndpoint(router: Router, config: OpenId4VcIssuerModuleConfig) {
  router.post(config.accessTokenEndpointPath, handleTokenRequest(config))
}

export function handleTokenRequest(config: OpenId4VcIssuerModuleConfig) {
  return async (request: OpenId4VcIssuanceRequest, response: Response, next: NextFunction) => {
    response.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' })
    const requestContext = getRequestContext(request)
    const { agentContext, issuer } = requestContext

    try {
      const openId4VcIssuerService = agentContext.dependencyManager.resolve(OpenId4VcIssuerService)
      const issuanceSessionRepository = agentContext.dependencyManager.resolve(OpenId4VcIssuanceSessionRepository)
      const issuerMetadata = await openId4VcIssuerService.getIssuerMetadata(agentContext, issuer)
      // The first authorization server in the issuer metadata is the internal (Credo) authorization server
      const internalAuthorizationServerMetadata = issuerMetadata.authorizationServers[0]
      const accessTokenSigningKey = issuer.resolvedAccessTokenPublicJwk
      let oauth2AuthorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext)

      const fullRequestUrl = joinUriParts(issuerMetadata.credentialIssuer.credential_issuer, [
        config.accessTokenEndpointPath,
      ])
      const requestLike = {
        headers: new Headers(request.headers as Record<string, string>),
        method: request.method as HttpMethod,
        url: fullRequestUrl,
      } as const

      const { accessTokenRequest, grant, dpop, clientAttestation, pkceCodeVerifier } =
        oauth2AuthorizationServer.parseAccessTokenRequest({
          accessTokenRequest: request.body,
          request: requestLike,
        })

      let allowedStates: OpenId4VcIssuanceSessionState[]
      let query: Query<OpenId4VcIssuanceSessionRecord>
      let parsedRefreshToken: ReturnType<OpenId4VcIssuerService['parseRefreshToken']> | undefined

      switch (grant.grantType) {
        case preAuthorizedCodeGrantIdentifier:
          allowedStates = [OpenId4VcIssuanceSessionState.OfferCreated, OpenId4VcIssuanceSessionState.OfferUriRetrieved]
          query = { issuerId: issuer.issuerId, preAuthorizedCode: grant.preAuthorizedCode }
          break
        case authorizationCodeGrantIdentifier:
          allowedStates = [OpenId4VcIssuanceSessionState.AuthorizationGranted]
          query = { issuerId: issuer.issuerId, authorizationCode: grant.code }
          break
        case refreshTokenGrantIdentifier:
          allowedStates = [
            OpenId4VcIssuanceSessionState.AccessTokenCreated,
            OpenId4VcIssuanceSessionState.CredentialRequestReceived,
            OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued,
          ]
          // Verify before the session lookup, so an unverified token can't select or change a session
          try {
            parsedRefreshToken = openId4VcIssuerService.parseRefreshToken(agentContext, grant.refreshToken)
            await openId4VcIssuerService.verifyRefreshToken(agentContext, issuer, parsedRefreshToken)
          } catch (error) {
            throw new Oauth2ServerErrorResponseError(
              {
                error: Oauth2ErrorCodes.InvalidGrant,
                error_description: 'Invalid refresh token',
              },
              { cause: error }
            )
          }
          query = {
            issuerId: issuer.issuerId,
            preAuthorizedCode: parsedRefreshToken.preAuthorizedCode,
            issuerState: parsedRefreshToken.issuerState,
          }
          break
        default:
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.UnsupportedGrantType,
            error_description: 'Unsupported grant type',
          })
      }

      let issuanceSession = await issuanceSessionRepository.findSingleByQuery(agentContext, query)
      if (!issuanceSession || !allowedStates.includes(issuanceSession.state)) {
        throw new Oauth2ServerErrorResponseError({
          error: Oauth2ErrorCodes.InvalidGrant,
          error_description: 'Invalid authorization code',
        })
      }

      const expiresAt =
        issuanceSession.expiresAt ??
        utils.addSecondsToDate(issuanceSession.createdAt, config.statefulCredentialOfferExpirationInSeconds)

      if (Date.now() > expiresAt.getTime()) {
        throw new Oauth2ServerErrorResponseError({
          // What is the best error here?
          error: Oauth2ErrorCodes.InvalidGrant,
          error_description: 'Session expired',
        })
      }

      oauth2AuthorizationServer = openId4VcIssuerService.getOauth2AuthorizationServer(agentContext, { issuanceSession })
      let verificationResult: VerifyAccessTokenRequestReturn

      // First session config, fall back to global config
      const walletAttestationRequired = issuanceSession.walletAttestation?.required ?? config.walletAttestationsRequired

      if (grant.grantType === preAuthorizedCodeGrantIdentifier) {
        if (issuanceSession.userPin && grant.txCode) {
          issuanceSession = await verifyTxCode(agentContext, config, issuanceSession, grant.txCode, allowedStates)
        }

        if (!issuanceSession.preAuthorizedCode) {
          throw new Oauth2ServerErrorResponseError(
            {
              error: Oauth2ErrorCodes.InvalidGrant,
              error_description: 'Invalid authorization code',
            },
            {
              internalMessage:
                'Found issuance session without preAuthorizedCode. This should not happen as the issuance session is fetched based on the pre authorized code',
            }
          )
        }

        verificationResult = await oauth2AuthorizationServer.verifyPreAuthorizedCodeAccessTokenRequest({
          accessTokenRequest,
          expectedPreAuthorizedCode: issuanceSession.preAuthorizedCode,
          grant,
          request: requestLike,
          authorizationServerMetadata: internalAuthorizationServerMetadata,
          clientAttestation: {
            ...getClientAttestationToVerify(config, clientAttestation, walletAttestationRequired),
            required: walletAttestationRequired,
            expectedClientId: issuanceSession.clientId,
            expectedConfirmationJwkThumbprint: issuanceSession.walletAttestation?.confirmationJwkThumbprint,

            // NOTE: `ensureConfirmationKeyMatchesDpopKey` is intentionally not enabled. Per draft §7.2 a request
            // with an `OAuth-Client-Attestation-PoP` header has its DPoP proof verified per RFC 9449
            // independently. The library enforces key equality itself for DPoP combined mode (§7.3).
          },
          dpop: {
            ...dpop,
            allowedSigningAlgs: internalAuthorizationServerMetadata.dpop_signing_alg_values_supported,
            // First session config, fall back to the global token endpoint requirement.
            required: (issuanceSession.dpop?.required ?? config.dpopRequired) !== false,
          },
          expectedTxCode: issuanceSession.userPin,
          preAuthorizedCodeExpiresAt:
            issuanceSession.expiresAt ??
            utils.addSecondsToDate(issuanceSession.createdAt, config.statefulCredentialOfferExpirationInSeconds),
        })
      } else if (grant.grantType === authorizationCodeGrantIdentifier) {
        if (!issuanceSession.authorization?.code || !issuanceSession.authorization?.codeExpiresAt) {
          throw new Oauth2ServerErrorResponseError(
            {
              error: Oauth2ErrorCodes.InvalidGrant,
              error_description: 'Invalid authorization code',
            },
            {
              internalMessage:
                'Found issuance session without authorization.code or authorization.codeExpiresAt. This should not happen as the issuance session is fetched based on the authorization code',
            }
          )
        }
        verificationResult = await oauth2AuthorizationServer.verifyAuthorizationCodeAccessTokenRequest({
          accessTokenRequest,
          expectedCode: issuanceSession.authorization.code,
          codeExpiresAt: issuanceSession.authorization.codeExpiresAt,
          grant,
          authorizationServerMetadata: internalAuthorizationServerMetadata,
          request: requestLike,
          clientAttestation: {
            ...getClientAttestationToVerify(config, clientAttestation, issuanceSession.walletAttestation?.required),

            // Ensure it matches the previously provided client id
            expectedClientId: issuanceSession.clientId,
            expectedConfirmationJwkThumbprint: issuanceSession.walletAttestation?.confirmationJwkThumbprint,

            // NOTE: we don't look at the global config here. As we already checked and
            // set required to true previously if client attestations were provided or required.
            required: issuanceSession.walletAttestation?.required,

            // NOTE: `ensureConfirmationKeyMatchesDpopKey` is intentionally not enabled. Per draft §7.2 a request
            // with an `OAuth-Client-Attestation-PoP` header has its DPoP proof verified per RFC 9449
            // independently. The library enforces key equality itself for DPoP combined mode (§7.3).
          },
          dpop: {
            ...dpop,
            allowedSigningAlgs: internalAuthorizationServerMetadata.dpop_signing_alg_values_supported,
            // A DPoP key supplied during authorization remains bound to the code. Without an early binding,
            // the token endpoint still enforces the session or global token endpoint requirement.
            required: (issuanceSession.dpop?.required ?? config.dpopRequired) !== false,
            expectedJwkThumbprint: issuanceSession.dpop?.dpopJkt,
          },
          pkce:
            issuanceSession.pkce?.codeChallenge && issuanceSession.pkce.codeChallengeMethod
              ? {
                  codeChallenge: issuanceSession.pkce.codeChallenge,
                  codeChallengeMethod: issuanceSession.pkce.codeChallengeMethod,
                  codeVerifier: pkceCodeVerifier,
                }
              : undefined,
        })
      } else if (grant.grantType === refreshTokenGrantIdentifier) {
        if (!parsedRefreshToken) {
          throw new CredoError('Refresh token verification is required for refresh token grant type')
        }

        verificationResult = await oauth2AuthorizationServer.verifyRefreshTokenAccessTokenRequest({
          accessTokenRequest,
          // The refresh token is verified before the session lookup
          expectedRefreshToken: grant.refreshToken,
          grant,
          request: requestLike,
          authorizationServerMetadata: internalAuthorizationServerMetadata,
          clientAttestation: {
            ...getClientAttestationToVerify(config, clientAttestation, walletAttestationRequired),
            required: walletAttestationRequired,
            expectedClientId: issuanceSession.clientId,
            expectedConfirmationJwkThumbprint: issuanceSession.walletAttestation?.confirmationJwkThumbprint,

            // NOTE: `ensureConfirmationKeyMatchesDpopKey` is intentionally not enabled. Per draft §7.2 a request
            // with an `OAuth-Client-Attestation-PoP` header has its DPoP proof verified per RFC 9449
            // independently. The library enforces key equality itself for DPoP combined mode (§7.3).
          },
          dpop: {
            ...dpop,
            allowedSigningAlgs: internalAuthorizationServerMetadata.dpop_signing_alg_values_supported,
            // A DPoP-bound refresh token can only be used with a proof for the same key (RFC 9449 §5)
            required:
              parsedRefreshToken.dpop !== undefined ||
              (issuanceSession.dpop?.required ?? config.dpopRequired) !== false,
            expectedJwkThumbprint: parsedRefreshToken.dpop?.jwkThumbprint,
          },
          refreshTokenExpiresAt: parsedRefreshToken?.expiresAt,
        })
      } else {
        throw new Oauth2ServerErrorResponseError({
          error: Oauth2ErrorCodes.UnsupportedGrantType,
          error_description: 'Unsupported grant type',
        })
      }

      // Client Attestation PoP challenge (draft 09). A provided challenge is always validated; the reactive
      // `use_attestation_challenge` flow (mint a fresh challenge, return it in the
      // `OAuth-Client-Attestation-Challenge` header, client retries) is only used when the challenge is
      // required. A provided-but-invalid challenge is rejected even when not required.
      if (verificationResult.clientAttestation) {
        // The method is discriminated by the presence of the client attestation pop jwt (draft 09 §7.3):
        // the standard method has a pop jwt (challenge in its `challenge` claim); the DPoP-bound method
        // (`attest_jwt_client_auth_dpop`) has no pop jwt and carries the challenge in the `nonce` claim of
        // the single DPoP proof. A standard-method pop without a challenge stays undefined here (it must
        // not read a standalone DPoP nonce).
        const { clientAttestationPop } = verificationResult.clientAttestation
        let popChallenge: string | undefined
        if (clientAttestationPop) {
          popChallenge = clientAttestationPop.payload.challenge
        } else if (verificationResult.dpop) {
          const dpopJwt = requestLike.headers.get('DPoP')
          const dpopNonce = dpopJwt ? decodeJwt({ jwt: dpopJwt }).payload.nonce : undefined
          popChallenge = typeof dpopNonce === 'string' ? dpopNonce : undefined
        }

        const isValid = await openId4VcIssuerService.isClientAttestationPopChallengeValid(
          agentContext,
          issuer,
          popChallenge
        )

        if (!isValid) {
          if (config.clientAttestationPopChallengeRequired) {
            const { challenge } = await openId4VcIssuerService.createClientAttestationChallenge(agentContext, issuer)
            response.set(oauthClientAttestationChallengeHeader, challenge)
            throw new Oauth2ServerErrorResponseError({
              error: Oauth2ErrorCodes.UseAttestationChallenge,
              error_description: 'A fresh client attestation challenge is required in the client attestation pop jwt.',
            })
          }

          // Not required: a missing challenge is fine, but a provided-but-invalid challenge is rejected.
          if (popChallenge !== undefined) {
            throw new Oauth2ServerErrorResponseError({
              error: Oauth2ErrorCodes.InvalidClient,
              error_description: `Invalid 'challenge' claim in client attestation pop jwt.`,
            })
          }
        }

        // Bind the wallet attestation to the session if this is the first request of the session with a wallet
        // attestation. This is the case for the pre-authorized code flow, and for a session that did not use a wallet
        // attestation before. Once bound, the client id and key never change: they are verified above to match.
        if (!issuanceSession.walletAttestation?.confirmationJwkThumbprint) {
          issuanceSession.walletAttestation = {
            // If client attestation is provided, it's required from now on.
            required: true,
            confirmationJwkThumbprint: verificationResult.clientAttestation.clientAttestation.confirmationJwkThumbprint,
          }
          issuanceSession.clientId = verificationResult.clientAttestation.clientAttestation.payload.sub
        }
      }

      const offeredCredentialConfigurations = getOfferedCredentials(
        issuanceSession.credentialOfferPayload.credential_configuration_ids,
        issuerMetadata.credentialIssuer.credential_configurations_supported
      )
      const authorizedCredentialConfigurations = issuanceSession.credentialAuthorizationDetails
        ? getOfferedCredentials(
            issuanceSession.credentialAuthorizationDetails.map((detail) => detail.credentialConfigurationId),
            offeredCredentialConfigurations
          )
        : grant.grantType === preAuthorizedCodeGrantIdentifier ||
            (grant.grantType === refreshTokenGrantIdentifier && parsedRefreshToken?.preAuthorizedCode)
          ? offeredCredentialConfigurations
          : getCredentialConfigurationsSupportedForScopes(
              offeredCredentialConfigurations,
              issuanceSession.authorization?.scopes ?? []
            )
      const requestedAuthorizationDetails = parseOpenIdCredentialAuthorizationDetails(
        accessTokenRequest.authorization_details,
        issuerMetadata,
        authorizedCredentialConfigurations
      )
      if (requestedAuthorizationDetails) {
        const requestedCredentialConfigurations = getCredentialConfigurationsForAuthorizationDetails(
          requestedAuthorizationDetails,
          authorizedCredentialConfigurations
        )
        if (!issuanceSession.credentialAuthorizationDetails) {
          if (grant.grantType === refreshTokenGrantIdentifier) {
            throw new Oauth2ServerErrorResponseError({
              error: 'invalid_authorization_details',
              error_description: "'authorization_details' cannot be added using a refresh token",
            })
          }
          issuanceSession.credentialAuthorizationDetails = Object.keys(requestedCredentialConfigurations).map(
            (credentialConfigurationId) => ({
              credentialConfigurationId,
              credentialIdentifier: utils.uuid(),
            })
          )
        }
      }

      // Do not update the session state if the grant type is refresh token. This
      // avoids the session state going "backwards".
      if (grant.grantType !== refreshTokenGrantIdentifier) {
        await openId4VcIssuerService.updateState(
          agentContext,
          issuanceSession,
          OpenId4VcIssuanceSessionState.AccessTokenRequested
        )
      }

      // Before draft 15 the token response has a c_nonce, after that a wallet uses the nonce endpoint
      const nonce =
        getOpenId4VciVersion(issuanceSession) === 'v1.draft11-14'
          ? await openId4VcIssuerService.createNonce(agentContext, issuer)
          : undefined

      // for authorization code flow we take the authorization scopes. For pre-auth we don't use scopes (we just
      // use the offered credential configuration ids so a scope is not required)
      const scopes =
        grant.grantType === authorizationCodeGrantIdentifier ? issuanceSession.authorization?.scopes : undefined
      const subject = `credo:${utils.uuid()}`

      const tokenDpop = verificationResult.dpop
        ? {
            jwk: verificationResult.dpop?.jwk,
          }
        : undefined

      // Generate a refresh token if they're enabled in the config and the grant type is not refresh token. Only
      // DPoP-bound refresh tokens are issued, as a wallet is a public client (RFC 9700 §2.2.2)
      let refreshToken: string | undefined
      const generateRefreshTokens = issuanceSession.generateRefreshTokens ?? config.generateRefreshTokens
      if (generateRefreshTokens && grant.grantType !== refreshTokenGrantIdentifier && tokenDpop) {
        refreshToken = await openId4VcIssuerService.createRefreshToken(agentContext, issuer, {
          preAuthorizedCode: grant.grantType === preAuthorizedCodeGrantIdentifier ? grant.preAuthorizedCode : undefined,
          issuerState: issuanceSession.authorization?.issuerState,
          dpop: tokenDpop,
        })
      }

      const accessTokenResponse = await oauth2AuthorizationServer.createAccessTokenResponse({
        audience: issuerMetadata.credentialIssuer.credential_issuer,
        authorizationServer: issuerMetadata.credentialIssuer.credential_issuer,
        expiresInSeconds: config.accessTokenExpiresInSeconds,
        signer: getAccessTokenSigner(accessTokenSigningKey),
        dpop: tokenDpop,
        scope: scopes?.join(' '),
        clientId: issuanceSession.clientId,

        additionalAccessTokenPayload: {
          'pre-authorized_code':
            grant.grantType === preAuthorizedCodeGrantIdentifier
              ? grant.preAuthorizedCode
              : parsedRefreshToken?.preAuthorizedCode,
          issuer_state: issuanceSession.authorization?.issuerState,
        },
        additionalAccessTokenResponsePayload: issuanceSession.credentialAuthorizationDetails
          ? {
              authorization_details: issuanceSession.credentialAuthorizationDetails.map((detail) => ({
                type: 'openid_credential',
                credential_configuration_id: detail.credentialConfigurationId,
                credential_identifiers: [detail.credentialIdentifier],
              })),
            }
          : undefined,
        // We generate a random subject for each access token and bind the issuance session to this.
        subject,
        refreshToken,
        cNonce: nonce?.cNonce,
        cNonceExpiresIn: nonce?.cNonceExpiresInSeconds,
      })

      issuanceSession.authorization = {
        ...issuanceSession.authorization,
        subject,
      }

      // A refresh keeps the session state, so it doesn't emit a state changed event
      if (grant.grantType === refreshTokenGrantIdentifier) {
        await issuanceSessionRepository.update(agentContext, issuanceSession)
      } else {
        await openId4VcIssuerService.updateState(
          agentContext,
          issuanceSession,
          OpenId4VcIssuanceSessionState.AccessTokenCreated
        )
      }

      return sendJsonResponse(response, next, accessTokenResponse)
    } catch (error) {
      if (error instanceof Oauth2ServerErrorResponseError) {
        return sendOauth2ErrorResponse(response, next, agentContext.config.logger, error)
      }

      return sendUnknownServerErrorResponse(response, next, agentContext.config.logger, error)
    }
  }
}

/**
 * Verifies the `tx_code` under a record lock and counts invalid values, so concurrent requests can't
 * exceed `txCodeMaxAttempts`. Returns the issuance session as read under the lock.
 */
async function verifyTxCode(
  agentContext: AgentContext,
  config: OpenId4VcIssuerModuleConfig,
  issuanceSession: OpenId4VcIssuanceSessionRecord,
  txCode: string,
  allowedStates: OpenId4VcIssuanceSessionState[]
) {
  const issuanceSessionRepository = agentContext.resolve(OpenId4VcIssuanceSessionRepository)

  let previousState = issuanceSession.state
  const lockedIssuanceSession = await issuanceSessionRepository.updateByIdWithLock(
    agentContext,
    issuanceSession.id,
    async (record) => {
      previousState = record.state
      if (!allowedStates.includes(record.state) || record.userPin === txCode) return record

      record.failedTxCodeAttempts = (record.failedTxCodeAttempts ?? 0) + 1
      if (record.failedTxCodeAttempts >= config.txCodeMaxAttempts) {
        record.state = OpenId4VcIssuanceSessionState.Error
        record.errorMessage = 'Maximum number of tx_code attempts reached'
      }
      return record
    }
  )

  if (!allowedStates.includes(previousState)) {
    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.InvalidGrant,
      error_description: 'Invalid authorization code',
    })
  }

  if (lockedIssuanceSession.userPin === txCode) return lockedIssuanceSession

  const maxAttemptsReached = lockedIssuanceSession.state === OpenId4VcIssuanceSessionState.Error
  if (maxAttemptsReached) {
    agentContext
      .resolve(OpenId4VcIssuerService)
      .emitStateChangedEvent(agentContext, lockedIssuanceSession, previousState)
  }

  throw new Oauth2ServerErrorResponseError({
    error: Oauth2ErrorCodes.InvalidGrant,
    error_description: maxAttemptsReached
      ? `Invalid 'tx_code' provided. The maximum number of attempts has been reached`
      : `Invalid 'tx_code' provided`,
  })
}
