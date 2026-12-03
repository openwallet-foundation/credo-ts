import {
  AgentContext,
  ClaimFormat,
  CredoError,
  EventEmitter,
  injectable,
  JwsService,
  Jwt,
  JwtPayload,
  joinUriParts,
  Kms,
  MdocApi,
  parseDid,
  type Query,
  type QueryOptions,
  SdJwtVcApi,
  TypedArrayEncoder,
  utils,
  W3cCredentialService,
  W3cV2CredentialService,
} from '@credo-ts/core'
import {
  type AccessTokenProfileJwtPayload,
  type AuthorizationServerMetadata,
  authorizationCodeGrantIdentifier,
  calculateJwkThumbprint,
  HashAlgorithm,
  type Jwk,
  type JwtSignerJwk,
  type JwtSignerWithJwk,
  Oauth2AuthorizationServer,
  Oauth2Client,
  Oauth2ErrorCodes,
  Oauth2ResourceServer,
  Oauth2ServerErrorResponseError,
  PkceCodeChallengeMethod,
  preAuthorizedCodeGrantIdentifier,
  type RequestDpopOptions,
  refreshTokenGrantIdentifier,
  SupportedClientAuthenticationMethod,
  type TokenIntrospectionResponse,
} from '@openid4vc/oauth2'
import {
  type CredentialConfigurationSupportedWithFormats,
  type CredentialConfigurationsSupportedWithFormats,
  type CredentialIssuerMetadata,
  type CredentialRequestFormatSpecific,
  type CredentialResponse,
  type DeferredCredentialResponse,
  extractScopesForCredentialConfigurationIds,
  getCredentialConfigurationsMatchingRequestFormat,
  Openid4vciIssuer,
  Openid4vciVersion,
  type ParseCredentialRequestReturn,
} from '@openid4vc/openid4vci'
import { OpenId4VcVerifierApi } from '../openid4vc-verifier'
import type {
  OpenId4VciCredentialConfigurationSupportedWithFormats,
  OpenId4VciCredentialIssuerMetadata,
  OpenId4VciCredentialOfferPayload,
  OpenId4VciMetadata,
  OpenId4VcJwtIssuer,
  VerifiedOpenId4VcCredentialHolderBinding,
} from '../shared'
import { keyAttestationLevelSatisfies, OpenId4VciCredentialFormatProfile } from '../shared'
import { dynamicOid4vciClientAuthentication, getOid4vcCallbacks } from '../shared/callbacks'
import { getDpopOptions } from '../shared/dpop'
import {
  assertW3cCredentialTypeMatchesConfiguration,
  getCredentialConfigurationsSupportedForScopes,
  getOfferedCredentials,
  getScopesFromCredentialConfigurationsSupported,
} from '../shared/issuerMetadataUtils'
import { getLocalAccessTokenJwks, getOid4vcLocalJwksCallback } from '../shared/localJwks'
import type {
  OpenId4VciChainedAuthorizationServerConfig,
  OpenId4VciChainedAuthorizationServerDpopPolicy,
} from '../shared/models/OpenId4VciAuthorizationServerConfig'
import { storeActorIdForContextCorrelationId } from '../shared/router'
import {
  credoJwtIssuerToOpenId4VcJwtIssuer,
  decodeJwtIssuer,
  encodeJwtIssuer,
  getJwkSignerKey,
  getPublicJwkFromDid,
  getPublishedJwk,
  getThumbprintKid,
  supportedResponseEncryptionContentAlgorithms,
  supportedResponseEncryptionKeyAgreementAlgorithms,
} from '../shared/utils'
import { OpenId4VcIssuanceSessionState } from './OpenId4VcIssuanceSessionState'
import { OpenId4VcIssuanceSessionStateError } from './OpenId4VcIssuanceSessionStateError'
import {
  type OpenId4VcIssuanceSessionNotificationReceivedEvent,
  type OpenId4VcIssuanceSessionStateChangedEvent,
  OpenId4VcIssuerEvents,
} from './OpenId4VcIssuerEvents'
import { OpenId4VcIssuerModuleConfig } from './OpenId4VcIssuerModuleConfig'
import type {
  OpenId4VcDpopRequirement,
  OpenId4VciAccessTokenSigner,
  OpenId4VciAuthorizationCodeFlowConfig,
  OpenId4VciCreateCredentialOfferOptions,
  OpenId4VciCreateCredentialResponseOptions,
  OpenId4VciCreateDeferredCredentialResponseOptions,
  OpenId4VciCreateIssuerOptions,
  OpenId4VciCreateStatelessCredentialOfferOptions,
  OpenId4VciCredentialRequestAuthorization,
  OpenId4VciCredentialRequestEncryptionOptions,
  OpenId4VciCredentialRequestToCredentialMapperOptions,
  OpenId4VciDynamicIssuanceAuthorizationFlow,
  OpenId4VciDynamicIssuanceSessionOptions,
  OpenId4VciGetDynamicIssuanceSessionAuthorizationOptions,
  OpenId4VciGetDynamicIssuanceSessionCredentialOptions,
  OpenId4VciGetDynamicIssuanceSessionOptions,
  OpenId4VciPreAuthorizedCodeFlowConfig,
  OpenId4VciReceiveNotificationOptions,
  OpenId4VciSignCredentials,
  OpenId4VciSignW3cCredentials,
  OpenId4VcUpdateIssuanceSessionWithLockOptions,
  OpenId4VcUpdateIssuerOptions,
} from './OpenId4VcIssuerServiceOptions'
import {
  type OpenId4VcIssuanceSessionChainedIdentityDpop,
  type OpenId4VcIssuanceSessionNotification,
  OpenId4VcIssuanceSessionRecord,
  OpenId4VcIssuanceSessionRepository,
  OpenId4VcIssuerRecord,
  type OpenId4VcIssuerRecordCredentialRequestEncryption,
  type OpenId4VcIssuerRecordKey,
  OpenId4VcIssuerRepository,
  toOpenId4VcIssuerRecordKey,
} from './repository'
import { offerUsesInternalAuthorizationServer } from './util/authorizationServer'
import { credentialRequestStates, unfinishedStates } from './util/issuanceSessionState'
import { getOpenId4VciVersion } from './util/openId4VciVersion'
import { generateTxCode } from './util/txCode'

/**
 * @internal
 */
@injectable()
export class OpenId4VcIssuerService {
  private w3cCredentialService: W3cCredentialService
  private w3cV2CredentialService: W3cV2CredentialService
  private openId4VcIssuerConfig: OpenId4VcIssuerModuleConfig
  private openId4VcIssuerRepository: OpenId4VcIssuerRepository
  private openId4VcIssuanceSessionRepository: OpenId4VcIssuanceSessionRepository

  public constructor(
    w3cCredentialService: W3cCredentialService,
    w3cV2CredentialService: W3cV2CredentialService,
    openId4VcIssuerConfig: OpenId4VcIssuerModuleConfig,
    openId4VcIssuerRepository: OpenId4VcIssuerRepository,
    openId4VcIssuanceSessionRepository: OpenId4VcIssuanceSessionRepository
  ) {
    this.w3cCredentialService = w3cCredentialService
    this.w3cV2CredentialService = w3cV2CredentialService
    this.openId4VcIssuerConfig = openId4VcIssuerConfig
    this.openId4VcIssuerRepository = openId4VcIssuerRepository
    this.openId4VcIssuanceSessionRepository = openId4VcIssuanceSessionRepository
  }

  public async createStatelessCredentialOffer(
    agentContext: AgentContext,
    options: OpenId4VciCreateStatelessCredentialOfferOptions & { issuer: OpenId4VcIssuerRecord }
  ): Promise<{ credentialOffer: string; credentialOfferObject: OpenId4VciCredentialOfferPayload }> {
    const { authorizationCodeFlowConfig, issuer, credentialConfigurationIds } = options
    const vcIssuer = this.getIssuer(agentContext)
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)

    const uniqueOfferedCredentials = Array.from(new Set(options.credentialConfigurationIds))
    if (uniqueOfferedCredentials.length !== credentialConfigurationIds.length) {
      throw new CredoError('All offered credentials must have unique ids.')
    }

    // Check if all the offered credential configuration ids have a scope value. If not, it won't be possible to actually request
    // issuance of the credential later on
    extractScopesForCredentialConfigurationIds({
      credentialConfigurationIds: options.credentialConfigurationIds,
      issuerMetadata,
      throwOnConfigurationWithoutScope: true,
    })

    if (authorizationCodeFlowConfig.authorizationServerUrl === issuerMetadata.credentialIssuer.credential_issuer) {
      throw new CredoError(
        'Stateless offers can only be created for external authorization servers. Make sure to configure an external authorization server on the issuer record, and provide the authoriation server url.'
      )
    }

    const { credentialOffer, credentialOfferObject } = await vcIssuer.createCredentialOffer({
      credentialConfigurationIds: options.credentialConfigurationIds,
      grants: {
        authorization_code: {
          authorization_server: authorizationCodeFlowConfig.authorizationServerUrl,
        },
      },
      credentialOfferScheme: options.baseUri,
      issuerMetadata,
    })

    return {
      credentialOffer,
      credentialOfferObject,
    }
  }

  public async createCredentialOffer(
    agentContext: AgentContext,
    options: OpenId4VciCreateCredentialOfferOptions & { issuer: OpenId4VcIssuerRecord }
  ) {
    const {
      preAuthorizedCodeFlowConfig,
      authorizationCodeFlowConfig,
      issuer,
      credentialConfigurationIds,
      version = 'v1',
      authorization,
    } = options
    if (!preAuthorizedCodeFlowConfig && !authorizationCodeFlowConfig) {
      throw new CredoError('Authorization Config or Pre-Authorized Config must be provided.')
    }

    if (typeof options.expirationInSeconds !== 'undefined' && options.expirationInSeconds <= 0) {
      throw new CredoError('Credential offer expiration must be a positive integer if provided.')
    }

    const vcIssuer = this.getIssuer(agentContext)
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)

    // Refresh tokens are only issued by Credo, so they don't apply when all grants use an external authorization server
    if (
      offerUsesInternalAuthorizationServer({
        issuer,
        credentialIssuer: issuerMetadata.credentialIssuer.credential_issuer,
        preAuthorizedCodeFlowConfig,
        authorizationCodeFlowConfig,
      })
    ) {
      this.assertRefreshTokensRequireDpop({
        generateRefreshTokens: options.generateRefreshTokens,
        requireDpop: authorization?.requireDpop,
      })
    }

    const uniqueOfferedCredentials = Array.from(new Set(options.credentialConfigurationIds))
    if (uniqueOfferedCredentials.length !== credentialConfigurationIds.length) {
      throw new CredoError('All offered credentials must have unique ids.')
    }

    if (uniqueOfferedCredentials.length === 0) {
      throw new CredoError('You need to offer at least one credential.')
    }

    // We always use shortened URIs currently
    const credentialOfferId = utils.uuid()
    const hostedCredentialOfferUri = joinUriParts(issuerMetadata.credentialIssuer.credential_issuer, [
      this.openId4VcIssuerConfig.credentialOfferEndpointPath,
      credentialOfferId,
    ])

    // Check if all the offered credential configuration ids have a scope value. If not, it won't be possible to actually request
    // issuance of the credential later on. For pre-auth it's not needed to add a scope.
    if (options.authorizationCodeFlowConfig) {
      const authorizationCodeConfig = options.authorizationCodeFlowConfig
      extractScopesForCredentialConfigurationIds({
        credentialConfigurationIds: options.credentialConfigurationIds,
        issuerMetadata,
        throwOnConfigurationWithoutScope: true,
      })

      // Chained authorization adds a second, structural check: every offered internal
      // scope must have a static mapping to upstream authorization-server scopes.
      const chainedAuthorizationServerConfig = issuer.chainedAuthorizationServerConfigs?.find(
        (config) => config.issuer === authorizationCodeConfig.authorizationServerUrl
      )
      if (
        chainedAuthorizationServerConfig?.type === 'chained' &&
        !this.openId4VcIssuerConfig.getChainedAuthorizationRequestParameters
      ) {
        const offeredCredentialConfigurations = getOfferedCredentials(
          options.credentialConfigurationIds,
          issuerMetadata.credentialIssuer.credential_configurations_supported
        )
        this.getStaticChainedAuthorizationScopes({
          authorizationServerConfig: chainedAuthorizationServerConfig,
          requestedScopes: getScopesFromCredentialConfigurationsSupported(offeredCredentialConfigurations),
        })
      }
    }

    const grants = await this.getGrantsFromConfig(agentContext, {
      issuer,
      issuerMetadata,
      preAuthorizedCodeFlowConfig,
      authorizationCodeFlowConfig,
    })

    const { credentialOffer, credentialOfferObject } = await vcIssuer.createCredentialOffer({
      credentialConfigurationIds: options.credentialConfigurationIds,
      grants,
      credentialOfferUri: hostedCredentialOfferUri,
      credentialOfferScheme: options.baseUri,
      issuerMetadata: {
        ...issuerMetadata,
        originalDraftVersion: version === 'v1.draft11-14' ? Openid4vciVersion.Draft11 : Openid4vciVersion.Draft15,
      },
    })

    const createdAt = new Date()
    const expiresAt = utils.addSecondsToDate(
      createdAt,
      options.expirationInSeconds ?? this.openId4VcIssuerConfig.statefulCredentialOfferExpirationInSeconds
    )

    const chainedAuthorizationServerConfig = issuer.chainedAuthorizationServerConfigs?.find(
      (config) => config.issuer === authorizationCodeFlowConfig?.authorizationServerUrl
    )

    const issuanceSessionRepository = this.openId4VcIssuanceSessionRepository
    const issuanceSession = new OpenId4VcIssuanceSessionRecord({
      createdAt,
      expiresAt,
      credentialOfferPayload: credentialOfferObject,
      credentialOfferUri: hostedCredentialOfferUri,
      credentialOfferId,
      issuerId: issuer.issuerId,
      state: OpenId4VcIssuanceSessionState.OfferCreated,
      authorization: credentialOfferObject.grants?.authorization_code?.issuer_state
        ? {
            issuerState: credentialOfferObject.grants?.authorization_code?.issuer_state,
          }
        : undefined,
      presentation: authorizationCodeFlowConfig?.requirePresentationDuringIssuance
        ? {
            required: true,
          }
        : undefined,
      dpop:
        authorization?.requireDpop !== undefined
          ? {
              required: authorization.requireDpop,
            }
          : undefined,
      walletAttestation:
        authorization?.requireWalletAttestation !== undefined
          ? {
              required: authorization.requireWalletAttestation,
            }
          : undefined,
      pkce:
        authorization?.requirePkce !== undefined
          ? {
              required: authorization.requirePkce,
            }
          : undefined,
      chainedIdentity: chainedAuthorizationServerConfig
        ? {
            externalAuthorizationServerUrl: chainedAuthorizationServerConfig.issuer,
          }
        : undefined,
      // TODO: how to mix pre-auth and auth? Need to do state checks
      preAuthorizedCode: credentialOfferObject.grants?.[preAuthorizedCodeGrantIdentifier]?.['pre-authorized_code'],
      userPin: preAuthorizedCodeFlowConfig?.txCode
        ? generateTxCode(agentContext, preAuthorizedCodeFlowConfig.txCode)
        : undefined,
      generateRefreshTokens: options.generateRefreshTokens,
      issuanceMetadata: options.issuanceMetadata,
      openId4VciVersion: version,
    })
    await issuanceSessionRepository.save(agentContext, issuanceSession)
    this.emitStateChangedEvent(agentContext, issuanceSession, null)

    return {
      issuanceSession,
      credentialOffer,
    }
  }

  /**
   * Resolve and create an issuance session for a dynamic (wallet-initiated) issuance request by
   * invoking the `getDynamicIssuanceSession` callback, which is the single decision point for
   * dynamic issuance.
   *
   * If no callback is configured, the deprecated `allowDynamicIssuanceSessions` flag is used as a
   * fallback, but only for the `external` authorization flow (i.e. the credential endpoint). When
   * the flag is enabled and the `external` flow is supported at the calling endpoint, a session is
   * created based on the requested credential configurations. Returns `null` if neither the callback
   * nor the fallback applies (the caller can then produce an appropriate error).
   *
   * If the callback denies the request (by throwing or returning `undefined`/`null`), or returns
   * options for an `authorizationFlow` that is not in `supportedAuthorizationFlows`, an
   * `Oauth2ServerErrorResponseError` is thrown.
   *
   * The flow is validated **before** the session is created, so no session is persisted when the
   * request is denied or the flow is not supported.
   */
  public async getDynamicIssuanceSession(
    agentContext: AgentContext,
    options:
      | Omit<OpenId4VciGetDynamicIssuanceSessionAuthorizationOptions, 'agentContext'>
      | Omit<OpenId4VciGetDynamicIssuanceSessionCredentialOptions, 'agentContext'>
  ): Promise<OpenId4VcIssuanceSessionRecord> {
    const { issuer, clientId, requestedCredentialConfigurations } = options
    const supportedAuthorizationFlows: OpenId4VciDynamicIssuanceAuthorizationFlow[] =
      options.supportedAuthorizationFlows
    const accessTokenPayload = options.origin === 'credentialRequest' ? options.accessTokenPayload : undefined

    const getDynamicIssuanceSession = this.openId4VcIssuerConfig.getDynamicIssuanceSession
    if (!getDynamicIssuanceSession) {
      if (
        !this.openId4VcIssuerConfig.allowDynamicIssuanceSessions ||
        !supportedAuthorizationFlows.includes('external')
      ) {
        throw new Oauth2ServerErrorResponseError(
          {
            error: Oauth2ErrorCodes.AccessDenied,
          },
          {
            internalMessage: `No 'getDynamicIssuanceSession' has been registered, and the 'allowDynamicIssuanceSessions' + supportedAuthorizationFlows does not allow dynamic creation.`,
          }
        )
      }

      return this.createDynamicIssuanceSession(agentContext, {
        issuer,
        clientId,
        accessTokenPayload,
        sessionOptions: {
          authorizationFlow: 'external',
          credentialConfigurationIds: Object.keys(requestedCredentialConfigurations),
        },
        // The legacy dynamic issuance session honors the global token endpoint DPoP requirement.
        requireDpop: this.openId4VcIssuerConfig.dpopRequired !== false,
      })
    }

    let sessionOptions: OpenId4VciDynamicIssuanceSessionOptions | undefined
    try {
      sessionOptions = await getDynamicIssuanceSession({
        agentContext,
        ...options,
      } as OpenId4VciGetDynamicIssuanceSessionOptions)
    } catch (error) {
      // Let oauth2 errors propagate so they are serialized to a proper oauth2 error response.
      if (error instanceof Oauth2ServerErrorResponseError) throw error
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.ServerError,
        },
        {
          internalMessage: `Error in 'getDynamicIssuanceSession' callback for dynamic issuance request for issuer '${issuer.issuerId}'.`,
          cause: error,
        }
      )
    }

    if (!sessionOptions) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.AccessDenied,
        },
        {
          internalMessage: `The 'getDynamicIssuanceSession' callback denied the dynamic issuance request for issuer '${issuer.issuerId}'.`,
        }
      )
    }

    // Validate the returned flow is supported at the calling endpoint before creating anything.
    if (!supportedAuthorizationFlows.includes(sessionOptions.authorizationFlow)) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.ServerError,
        },
        {
          internalMessage: `The 'getDynamicIssuanceSession' callback returned the '${
            sessionOptions.authorizationFlow
          }' flow, but only the following flows are supported at this endpoint: ${supportedAuthorizationFlows.join(
            ', '
          )}. This is a server side error that needs to be addressed.`,
        }
      )
    }

    return this.createDynamicIssuanceSession(agentContext, {
      issuer,
      sessionOptions,
      clientId,
      accessTokenPayload,
    })
  }

  /**
   * Create and persist the issuance session for a dynamic (wallet-initiated) issuance request based
   * on the options returned by the `getDynamicIssuanceSession` callback.
   *
   * The created session has either `chainedIdentity` (chained authorization server flow),
   * `presentation` (presentation during issuance flow), or an `authorization.subject` binding
   * (external authorization server flow) configured, ready to be processed by the corresponding
   * endpoint.
   */
  private async createDynamicIssuanceSession(
    agentContext: AgentContext,
    options: {
      issuer: OpenId4VcIssuerRecord
      sessionOptions: OpenId4VciDynamicIssuanceSessionOptions
      clientId?: string
      accessTokenPayload?: AccessTokenProfileJwtPayload | TokenIntrospectionResponse

      /**
       * DPoP policy for the session. Only used for the legacy `external` flow fallback based on the
       * deprecated `allowDynamicIssuanceSessions` config (for the other flows DPoP is configured through
       * the session options).
       */
      requireDpop?: OpenId4VcDpopRequirement
    }
  ): Promise<OpenId4VcIssuanceSessionRecord> {
    const { issuer, sessionOptions, accessTokenPayload } = options
    const { credentialConfigurationIds } = sessionOptions
    const clientId = sessionOptions.clientId ?? options.clientId

    if (credentialConfigurationIds.length === 0) {
      throw new CredoError('You need to bind at least one credential configuration to the issuance session.')
    }

    const invalidConfigurationId = credentialConfigurationIds.find(
      (id) => !issuer.credentialConfigurationsSupported[id]
    )
    if (invalidConfigurationId) {
      throw new CredoError(
        `Credential configuration id '${invalidConfigurationId}' is not part of the 'credentialConfigurationsSupported' of issuer '${issuer.issuerId}'.`
      )
    }

    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)

    let chainedIdentity: OpenId4VcIssuanceSessionRecord['chainedIdentity']
    let presentation: OpenId4VcIssuanceSessionRecord['presentation']
    let sessionAuthorization: OpenId4VcIssuanceSessionRecord['authorization']
    let state: OpenId4VcIssuanceSessionState

    if (sessionOptions.authorizationFlow === 'chained') {
      const { authorizationServerUrl } = sessionOptions
      const chainedAuthorizationServerConfig = issuer.chainedAuthorizationServerConfigs?.find(
        (config) => config.issuer === authorizationServerUrl
      )
      if (!chainedAuthorizationServerConfig) {
        throw new CredoError(
          `Issuer '${issuer.issuerId}' does not have a chained authorization server config for issuer '${authorizationServerUrl}'.`
        )
      }

      chainedIdentity = {
        externalAuthorizationServerUrl: chainedAuthorizationServerConfig.issuer,
      }
      // Bind a generated issuer state to the session. Even though there is no credential offer (and
      // thus no `issuer_state` was provided by a wallet), the issuer state is used to bind the
      // access token (created later by Credo) to the issuance session at the credential endpoint,
      // just like the issuer-initiated authorization code flow.
      sessionAuthorization = { issuerState: utils.uuid() }
      state = OpenId4VcIssuanceSessionState.OfferCreated
    } else if (sessionOptions.authorizationFlow === 'presentation') {
      if (!this.openId4VcIssuerConfig.getVerificationSession) {
        throw new CredoError(
          `A 'presentation' authorization flow was requested, but the 'getVerificationSession' callback is not configured on the openid4vc issuer module. This callback is required for presentation during issuance flows.`
        )
      }

      presentation = { required: true }
      sessionAuthorization = { issuerState: utils.uuid() }
      state = OpenId4VcIssuanceSessionState.OfferCreated
    } else {
      // external authorization server: the access token already exists, so we bind the session to
      // the token subject and put it in the `CredentialRequestReceived` state.
      const subject = accessTokenPayload?.sub
      if (!subject) {
        throw new CredoError(
          `An 'external' authorization flow was requested, but the access token does not contain a 'sub' claim to bind the issuance session to.`
        )
      }

      sessionAuthorization = { subject }
      state = OpenId4VcIssuanceSessionState.CredentialRequestReceived
    }

    const createdAt = new Date()
    const expiresAt = utils.addSecondsToDate(
      createdAt,
      sessionOptions.expirationInSeconds ?? this.openId4VcIssuerConfig.statefulCredentialOfferExpirationInSeconds
    )

    // Wallet attestation, PKCE and refresh tokens only apply to the internal authorization flows. DPoP can
    // be configured for the internal flows through the session options, or for the legacy `external`
    // flow fallback through the `requireDpop` override.
    const internalOptions =
      sessionOptions.authorizationFlow === 'external'
        ? {
            requireDpop: options.requireDpop,
            requireWalletAttestation: undefined,
            requirePkce: undefined,
            generateRefreshTokens: false,
          }
        : sessionOptions

    this.assertRefreshTokensRequireDpop({
      generateRefreshTokens: internalOptions.generateRefreshTokens,
      requireDpop: internalOptions.requireDpop,
    })

    const issuanceSession = new OpenId4VcIssuanceSessionRecord({
      // Optional: allows the `getDynamicIssuanceSession` callback to bind the session to an id it
      // generated itself, as it cannot otherwise know the id of the session it just authorized.
      id: sessionOptions.id,
      createdAt,
      expiresAt,
      issuerId: issuer.issuerId,
      state,
      clientId,
      credentialOfferId: utils.uuid(),
      credentialOfferPayload: {
        credential_configuration_ids: credentialConfigurationIds,
        credential_issuer: issuerMetadata.credentialIssuer.credential_issuer,
      },
      authorization: sessionAuthorization,
      dpop: internalOptions.requireDpop !== undefined ? { required: internalOptions.requireDpop } : undefined,
      walletAttestation:
        internalOptions.requireWalletAttestation !== undefined
          ? { required: internalOptions.requireWalletAttestation }
          : undefined,
      pkce: internalOptions.requirePkce !== undefined ? { required: internalOptions.requirePkce } : undefined,
      chainedIdentity,
      presentation,
      issuanceMetadata: sessionOptions.issuanceMetadata,
      generateRefreshTokens: internalOptions.generateRefreshTokens,
      openId4VciVersion: sessionOptions.version ?? 'v1',
    })

    await this.openId4VcIssuanceSessionRepository.save(agentContext, issuanceSession)
    this.emitStateChangedEvent(agentContext, issuanceSession, null)

    return issuanceSession
  }

  public async createCredentialResponse(
    agentContext: AgentContext,
    options: OpenId4VciCreateCredentialResponseOptions & {
      issuanceSession: OpenId4VcIssuanceSessionRecord
      /** The issuer of the session, when the caller already has it. */
      issuer?: OpenId4VcIssuerRecord
    }
  ): Promise<{
    issuanceSession: OpenId4VcIssuanceSessionRecord
    credentialResponse: CredentialResponse
    credentialResponseJwt?: string
  }> {
    if (!credentialRequestStates.includes(options.issuanceSession.state)) {
      throw new OpenId4VcIssuanceSessionStateError(
        {
          error: Oauth2ErrorCodes.CredentialRequestDenied,
          error_description: 'The issuance session does not accept credential requests',
        },
        {
          internalMessage: `Issuance session '${options.issuanceSession.id}' has state '${options.issuanceSession.state}' but expected one of ${credentialRequestStates.join(', ')}`,
        }
      )
    }
    const { issuanceSession } = options
    const issuer = await this.getIssuerForIssuanceSession(agentContext, issuanceSession, options.issuer)
    const vcIssuer = this.getIssuer(agentContext, { issuanceSession })
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)

    const { parsedCredentialRequest } = options
    const { credentialRequest, credentialIdentifier, format } = parsedCredentialRequest

    if (credentialIdentifier) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidCredentialRequest,
        error_description: `Using unsupported 'credential_identifier'`,
      })
    }

    if (credentialRequest.format && !format && !parsedCredentialRequest.credentialConfigurationId) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.UnsupportedCredentialFormat,
        error_description: `Unsupported credential request based on format '${credentialRequest.format}'`,
      })
    }

    if (parsedCredentialRequest.credentialConfigurationId && !parsedCredentialRequest.credentialConfiguration) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.UnsupportedCredentialFormat,
        error_description: `Unsupported credential request based on credential configuration id ${credentialRequest.credential_configuration_id}`,
      })
    }

    const { credentialConfiguration, credentialConfigurationId } = this.getCredentialConfigurationsForRequest({
      issuanceSession,
      issuerMetadata,
      requestFormat: format,
      credentialConfigurations:
        parsedCredentialRequest.credentialConfiguration && parsedCredentialRequest.credentialConfigurationId
          ? {
              [parsedCredentialRequest.credentialConfigurationId]: parsedCredentialRequest.credentialConfiguration,
            }
          : undefined,
      authorization: options.authorization,
    })

    const verifiedCredentialRequestProofs = await this.verifyCredentialRequestProofs(agentContext, {
      issuanceSession,
      issuer,
      parsedCredentialRequest,
      credentialConfiguration,
      credentialConfigurationId,
    })

    const mapper =
      options.credentialRequestToCredentialMapper ?? this.openId4VcIssuerConfig.credentialRequestToCredentialMapper

    let verification: OpenId4VciCredentialRequestToCredentialMapperOptions['verification']

    // NOTE: this will throw an error if the verifier module is not registered and there is a
    // verification session. But you can't get here without the verifier module anyway
    if (issuanceSession.presentation?.openId4VcVerificationSessionId) {
      const verifierApi = agentContext.dependencyManager.resolve(OpenId4VcVerifierApi)
      const session = await verifierApi.getVerificationSessionById(
        issuanceSession.presentation.openId4VcVerificationSessionId
      )

      const response = await verifierApi.getVerifiedAuthorizationResponse(
        issuanceSession.presentation.openId4VcVerificationSessionId
      )

      if (response.presentationExchange) {
        verification = {
          session,
          presentationExchange: response.presentationExchange,
        }
      } else if (response.dcql) {
        verification = {
          session,
          dcql: response.dcql,
        }
      } else {
        throw new CredoError(
          `Verified authorization response for verification session with id '${session.id}' does not have presentationExchange or dcql defined.`
        )
      }
    }

    const signOptionsOrDeferral = await mapper({
      agentContext,
      issuanceSession,
      holderBinding: verifiedCredentialRequestProofs,
      credentialOffer: issuanceSession.credentialOfferPayload,

      verification,

      credentialRequest,
      credentialRequestFormat: format,

      // Matching credential configuration
      credentialConfiguration,
      credentialConfigurationId,

      // Authorization
      authorization: options.authorization,
    })

    let credentialResponse: CredentialResponse
    let credentialResponseJwt: string | undefined
    let applyResult: (record: OpenId4VcIssuanceSessionRecord) => void

    // NOTE: nonce in credential response is deprecated in newer drafts, but for now we keep it in
    const { cNonce, cNonceExpiresInSeconds } = await this.createNonce(agentContext, issuer)

    if (signOptionsOrDeferral.type === 'deferral') {
      const deferralResult = await vcIssuer.createCredentialResponse({
        transactionId: signOptionsOrDeferral.transactionId,
        interval: signOptionsOrDeferral.interval,
        cNonce,
        cNonceExpiresInSeconds,
        credentialRequest: parsedCredentialRequest,
        credentialResponseEncryption: parsedCredentialRequest.credentialResponseEncryption,
      })
      credentialResponse = deferralResult.credentialResponse
      credentialResponseJwt = deferralResult.credentialResponseJwt

      applyResult = (record) => {
        // Save transaction data for deferred issuance
        record.transactions.push({
          transactionId: signOptionsOrDeferral.transactionId,
          numberOfCredentials: verifiedCredentialRequestProofs.keys.length,
          deferredUntil: utils.addSecondsToDate(new Date(), signOptionsOrDeferral.interval),
          credentialConfigurationId,
          holderBinding: verifiedCredentialRequestProofs,
        })

        // Update expiry time to allow for re-check
        this.updateExpiresAt(record, signOptionsOrDeferral.interval)

        record.state =
          record.state === OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued
            ? OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued
            : OpenId4VcIssuanceSessionState.CredentialRequestReceived
      }
    } else {
      const credentials = await this.getSignedCredentials(agentContext, signOptionsOrDeferral, {
        issuanceSession,
        credentialConfiguration,
        expectedLength: verifiedCredentialRequestProofs.keys.length,
      })

      const openId4VciVersion = getOpenId4VciVersion(issuanceSession, parsedCredentialRequest)

      const notificationId = this.openId4VcIssuerConfig.enableNotificationEndpoint ? utils.uuid() : undefined
      const immediateResult = await vcIssuer.createCredentialResponse({
        credential: credentialRequest.proof ? credentials.credentials[0] : undefined,
        credentials: credentialRequest.proofs
          ? openId4VciVersion === 'v1' || openId4VciVersion === 'v1.draft15'
            ? credentials.credentials.map((c) => ({ credential: c }))
            : credentials.credentials
          : undefined,
        cNonce,
        cNonceExpiresInSeconds,
        credentialRequest: parsedCredentialRequest,
        credentialResponseEncryption: parsedCredentialRequest.credentialResponseEncryption,
        notificationId,
      })
      credentialResponse = immediateResult.credentialResponse
      credentialResponseJwt = immediateResult.credentialResponseJwt

      applyResult = (record) => {
        record.issuedCredentials.push(credentialConfigurationId)
        if (notificationId) record.notifications.push({ notificationId, credentialConfigurationId })
        record.state =
          record.issuedCredentials.length >= record.credentialOfferPayload.credential_configuration_ids.length
            ? OpenId4VcIssuanceSessionState.Completed
            : OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued
      }
    }

    // A concurrent request may have issued or deferred this credential since the checks above
    const result = await this.updateIssuanceSessionWithLock(agentContext, issuanceSession, {
      allowedStates: credentialRequestStates,
      update: (record) => {
        if (
          record.issuedCredentials.includes(credentialConfigurationId) ||
          record.transactions.some((tx) => tx.credentialConfigurationId === credentialConfigurationId)
        ) {
          return false
        }

        applyResult(record)
        return true
      },
      error: new OpenId4VcIssuanceSessionStateError({
        error: Oauth2ErrorCodes.CredentialRequestDenied,
        error_description:
          'Credential request does not match any credential configurations from credential offer that have not been issued yet',
      }),
    })
    this.emitStateChangedEvent(agentContext, result.issuanceSession, result.previousState)

    return {
      credentialResponse,
      credentialResponseJwt,
      issuanceSession: result.issuanceSession,
    }
  }

  public async createDeferredCredentialResponse(
    agentContext: AgentContext,
    options: OpenId4VciCreateDeferredCredentialResponseOptions & {
      issuanceSession: OpenId4VcIssuanceSessionRecord
      /** The issuer of the session, when the caller already has it. */
      issuer?: OpenId4VcIssuerRecord
    }
  ): Promise<{
    issuanceSession: OpenId4VcIssuanceSessionRecord
    deferredCredentialResponse: DeferredCredentialResponse
    deferredCredentialResponseJwt?: string
  }> {
    const { issuanceSession, deferredCredentialRequest, authorization, deferredCredentialRequestToCredentialMapper } =
      options

    const allowedStates = [
      OpenId4VcIssuanceSessionState.CredentialRequestReceived,
      OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued,
    ]
    const transaction = issuanceSession.transactions.find(
      (tx) => tx.transactionId === deferredCredentialRequest.transaction_id
    )
    if (!transaction) {
      throw new OpenId4VcIssuanceSessionStateError({
        error: Oauth2ErrorCodes.InvalidTransactionId,
        error_description: `No issuance session found for incoming credential request for issuer ${issuanceSession.issuerId}, access token data and transaction id`,
      })
    }
    // The session can no longer issue the credential (OpenID4VCI 1.0 section 9.3)
    if (!allowedStates.includes(issuanceSession.state)) {
      throw new OpenId4VcIssuanceSessionStateError({
        error: Oauth2ErrorCodes.CredentialRequestDenied,
        error_description: 'The issuance session can no longer issue the credential',
      })
    }

    const issuer = await this.getIssuerForIssuanceSession(agentContext, issuanceSession, options.issuer)
    const vcIssuer = this.getIssuer(agentContext, { issuanceSession })

    // Optimization: if the deferral interval hasn't passed yet, we immediately
    // return a new deferral response with the remaining interval. This avoids
    // calling the mapper earlier than necessary, which could trigger expensive
    // operations.
    const deferredUntil = transaction.deferredUntil?.getTime()
    const now = Date.now()
    const remainingInterval = deferredUntil ? Math.round((deferredUntil - now) / 1000) : undefined
    if (remainingInterval && remainingInterval > 0) {
      const earlyDeferralResult = await vcIssuer.createDeferredCredentialResponse({
        interval: remainingInterval,
        transactionId: transaction.transactionId,
        credentialResponseEncryption: deferredCredentialRequest.credential_response_encryption,
      })
      return {
        deferredCredentialResponse: earlyDeferralResult.deferredCredentialResponse,
        deferredCredentialResponseJwt: earlyDeferralResult.deferredCredentialResponseJwt,
        issuanceSession,
      }
    }

    const credentialConfigurationId = transaction.credentialConfigurationId
    const credentialConfiguration = issuer.credentialConfigurationsSupported[transaction.credentialConfigurationId]
    if (!credentialConfiguration) {
      throw new CredoError(
        'Issuer does not contain credential configuration for the given credential configuration id.'
      )
    }

    const mapper =
      deferredCredentialRequestToCredentialMapper ??
      this.openId4VcIssuerConfig.deferredCredentialRequestToCredentialMapper
    if (!mapper) {
      throw new CredoError(
        'OpenId4VcIssuerService does not have a defined deferredCredentialRequestToCredentialMapper.'
      )
    }

    const signOptionsOrDeferral = await mapper({
      agentContext,
      issuanceSession,
      deferredCredentialRequest,
      authorization,
      transaction,
    })

    let deferredCredentialResponse: DeferredCredentialResponse
    let deferredCredentialResponseJwt: string | undefined
    let applyResult: (record: OpenId4VcIssuanceSessionRecord) => void

    if (signOptionsOrDeferral.type === 'deferral') {
      const deferralResult = await vcIssuer.createDeferredCredentialResponse({
        interval: signOptionsOrDeferral.interval,
        transactionId: signOptionsOrDeferral.transactionId,
        credentialResponseEncryption: deferredCredentialRequest.credential_response_encryption,
      })
      deferredCredentialResponse = deferralResult.deferredCredentialResponse
      deferredCredentialResponseJwt = deferralResult.deferredCredentialResponseJwt

      applyResult = (record) => {
        // Update transaction with the new deferredUntil value
        record.transactions = record.transactions.map((tx) => {
          if (tx.transactionId === transaction.transactionId) {
            return {
              ...tx,
              deferredUntil: utils.addSecondsToDate(new Date(), signOptionsOrDeferral.interval),
            }
          }

          return tx
        })

        // Update expiry time to allow for re-check
        this.updateExpiresAt(record, signOptionsOrDeferral.interval)
      }
    } else {
      const credentials = await this.getSignedCredentials(agentContext, signOptionsOrDeferral, {
        issuanceSession,
        credentialConfiguration,
        expectedLength: transaction.numberOfCredentials,
      })

      const notificationId = this.openId4VcIssuerConfig.enableNotificationEndpoint ? utils.uuid() : undefined
      const immediateResult = await vcIssuer.createDeferredCredentialResponse({
        credentials: credentials.credentials.map((c) => ({ credential: c })),
        credentialResponseEncryption: deferredCredentialRequest.credential_response_encryption,
        notificationId,
      })
      deferredCredentialResponse = immediateResult.deferredCredentialResponse
      deferredCredentialResponseJwt = immediateResult.deferredCredentialResponseJwt

      applyResult = (record) => {
        record.issuedCredentials.push(credentialConfigurationId)
        if (notificationId) record.notifications.push({ notificationId, credentialConfigurationId })

        // Remove the transaction from the session, as it is now completed
        record.transactions = record.transactions.filter((tx) => tx.transactionId !== transaction.transactionId)

        record.state =
          record.issuedCredentials.length >= record.credentialOfferPayload.credential_configuration_ids.length
            ? OpenId4VcIssuanceSessionState.Completed
            : OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued
      }
    }

    // A concurrent request may have completed this transaction since the checks above
    const result = await this.updateIssuanceSessionWithLock(agentContext, issuanceSession, {
      allowedStates,
      update: (record) => {
        if (!record.transactions.some((tx) => tx.transactionId === transaction.transactionId)) return false

        applyResult(record)
        return true
      },
      error: new OpenId4VcIssuanceSessionStateError({
        error: Oauth2ErrorCodes.InvalidTransactionId,
        error_description: 'The transaction has already been completed',
      }),
    })
    // A repeated deferral keeps the session state, so it doesn't emit a state changed event
    if (signOptionsOrDeferral.type !== 'deferral') {
      this.emitStateChangedEvent(agentContext, result.issuanceSession, result.previousState)
    }

    return {
      deferredCredentialResponse,
      deferredCredentialResponseJwt,
      issuanceSession: result.issuanceSession,
    }
  }

  /**
   * Store a notification the wallet sent for a credential response of the issuance session,
   * and emit an {@link OpenId4VcIssuerEvents.IssuanceSessionNotificationReceived} event.
   * Only the first notification per notification id is stored, as the event is the outcome of the issuance. According to OpenID4VCI, the notification from the Wallet is idempotent. When multiple identical calls from the Wallet for the same notification_id are received it should return a successful response.
   *
   * @throws Oauth2ServerErrorResponseError - with `invalid_notification_id` if the issuance session
   *  did not return the notification id, or `invalid_notification_request` if a different event was already received
   */
  public async receiveNotification(
    agentContext: AgentContext,
    options: OpenId4VciReceiveNotificationOptions & { issuanceSession: OpenId4VcIssuanceSessionRecord }
  ) {
    const findNotification = (issuanceSession: OpenId4VcIssuanceSessionRecord) =>
      issuanceSession.notifications.find((notification) => notification.notificationId === options.notificationId)

    if (!findNotification(options.issuanceSession)) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidNotificationId,
      })
    }

    // Locked, so concurrent retries from the wallet don't both store the notification and emit the event
    const issuanceSession = await this.openId4VcIssuanceSessionRepository.updateByIdWithLock(
      agentContext,
      options.issuanceSession.id,
      async (record) => {
        const notification = findNotification(record) as OpenId4VcIssuanceSessionNotification
        if (!notification.event) {
          notification.event = options.event
          notification.eventDescription = options.eventDescription
          return record
        }

        if (notification.event !== options.event) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidNotificationRequest,
            error_description: `Event '${notification.event}' was already received for notification id '${options.notificationId}'`,
          })
        }
        return false
      }
    )
    // A repeat of the stored event
    if (!issuanceSession) return

    const notification = findNotification(issuanceSession) as OpenId4VcIssuanceSessionNotification
    const eventEmitter = agentContext.dependencyManager.resolve(EventEmitter)
    eventEmitter.emit<OpenId4VcIssuanceSessionNotificationReceivedEvent>(agentContext, {
      type: OpenId4VcIssuerEvents.IssuanceSessionNotificationReceived,
      payload: {
        issuanceSession: issuanceSession.clone(),
        notification: { ...notification },
      },
    })
  }

  private async verifyCredentialRequestProofs(
    agentContext: AgentContext,
    options: {
      parsedCredentialRequest: ParseCredentialRequestReturn
      issuer: OpenId4VcIssuerRecord
      issuanceSession: OpenId4VcIssuanceSessionRecord
      credentialConfigurationId: string
      credentialConfiguration: CredentialConfigurationSupportedWithFormats
    }
  ): Promise<VerifiedOpenId4VcCredentialHolderBinding> {
    const { parsedCredentialRequest, issuer, issuanceSession, credentialConfiguration, credentialConfigurationId } =
      options
    const { proofs } = parsedCredentialRequest

    const vcIssuer = this.getIssuer(agentContext, { issuanceSession })
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)

    // Before draft 15 there is no nonce endpoint or invalid_nonce error, so a wallet gets the next c_nonce from an
    // invalid_proof error response
    const isLegacyVersion = getOpenId4VciVersion(issuanceSession, parsedCredentialRequest) === 'v1.draft11-14'
    const legacyErrorNonce = async () => {
      if (!isLegacyVersion) return {}

      const { cNonce, cNonceExpiresInSeconds } = await this.createNonce(agentContext, issuer)
      return { c_nonce: cNonce, c_nonce_expires_in: cNonceExpiresInSeconds }
    }

    const allowedProofTypes = credentialConfiguration.proof_types_supported ?? {
      jwt: {
        proof_signing_alg_values_supported: agentContext
          .resolve(Kms.KeyManagementApi)
          .supportedJwaSignatureAlgorithms({ operation: 'verify' }),
      },
    }

    const [proofType, proofValue] = (Object.entries(proofs ?? {})[0] as [string, string[]] | undefined) ?? []
    if (!proofType || !proofValue || proofValue.length === 0) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidProof,
        error_description: 'Missing required proof(s) in credential request',
        ...(await legacyErrorNonce()),
      })
    }

    if (proofType !== 'jwt' && proofType !== 'attestation') {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidProof,
        error_description: `Proof type '${proofType}' is not supported `,
      })
    }

    const supportedProofType = allowedProofTypes[proofType]
    if (!supportedProofType) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidProof,
        error_description: `Proof type '${proofType}' is not supported for credential configuration '${credentialConfigurationId}'`,
      })
    }

    // Without binding methods in the metadata, key binding isn't required, so any signer is accepted.
    const bindingMethods = credentialConfiguration.cryptographic_binding_methods_supported
    const assertBindingMethodSupported = (signer: { method: 'jwk' } | { method: 'did'; didUrl: string }) => {
      if (!bindingMethods) return

      // Same mapping as the holder: a jwk proof key can be bound as 'jwk' or 'cose_key', and 'did' allows any did method.
      const bindingMethod = signer.method === 'jwk' ? 'jwk' : `did:${parseDid(signer.didUrl).method}`
      const isSupported =
        bindingMethod === 'jwk'
          ? bindingMethods.includes('jwk') || bindingMethods.includes('cose_key')
          : bindingMethods.includes('did') || bindingMethods.includes(bindingMethod)

      if (!isSupported) {
        throw new Oauth2ServerErrorResponseError({
          error: Oauth2ErrorCodes.InvalidProof,
          error_description: `Binding method '${bindingMethod}' is not supported for credential configuration '${credentialConfigurationId}'. Supported binding methods are ${bindingMethods.join(', ')}`,
        })
      }
    }

    if (proofType === 'attestation' && proofValue.length !== 1) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidProof,
        error_description: "Only a single proofs entry is supported for proof type 'attestation'",
      })
    }

    // Under a lock, so it doesn't overwrite the progress of a concurrent credential request, or move a session with
    // issued credentials back to `CredentialRequestReceived`
    const result = await this.updateIssuanceSessionWithLock(agentContext, issuanceSession, {
      allowedStates: credentialRequestStates,
      update: (record) => {
        if (record.state !== OpenId4VcIssuanceSessionState.CredentialsPartiallyIssued) {
          record.state = OpenId4VcIssuanceSessionState.CredentialRequestReceived
        }
        return true
      },
      error: new OpenId4VcIssuanceSessionStateError({
        error: Oauth2ErrorCodes.CredentialRequestDenied,
        error_description: 'The issuance session does not accept credential requests',
      }),
    })
    if (result.issuanceSession.state !== result.previousState) {
      this.emitStateChangedEvent(agentContext, result.issuanceSession, result.previousState)
    }

    if (proofType === 'attestation') {
      const keyAttestationJwt = proofValue[0]
      const keyAttestation = await vcIssuer.verifyCredentialRequestAttestationProof({
        issuerMetadata,
        keyAttestationJwt,
      })
      assertBindingMethodSupported({ method: 'jwk' })

      if (!supportedProofType.proof_signing_alg_values_supported.includes(keyAttestation.header.alg)) {
        throw new Oauth2ServerErrorResponseError({
          error: Oauth2ErrorCodes.InvalidProof,
          error_description: `Proof signing alg value '${keyAttestation.header.alg}' is not supported for proof type 'attestation' in credential configuration '${credentialConfigurationId}'`,
        })
      }

      if (!keyAttestation.payload.nonce) {
        throw new Oauth2ServerErrorResponseError({
          error: Oauth2ErrorCodes.InvalidProof,
          error_description:
            'Missing nonce in attestation proof in credential request. If no nonce is present in the attestation, use the jwt proof type instead',
          ...(await legacyErrorNonce()),
        })
      }

      if (supportedProofType.key_attestations_required && keyAttestation) {
        const expectedKeyStorage = supportedProofType.key_attestations_required.key_storage
        const expectedUserAuthentication = supportedProofType.key_attestations_required.user_authentication

        if (
          expectedKeyStorage &&
          !keyAttestationLevelSatisfies(expectedKeyStorage, keyAttestation.payload.key_storage)
        ) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: `Insufficient key_storage for key attestation. Proof type 'attestation' for credential configuration '${credentialConfigurationId}', expects one of key_storage values ${expectedKeyStorage.join(', ')}`,
          })
        }

        if (
          expectedUserAuthentication &&
          !keyAttestationLevelSatisfies(expectedUserAuthentication, keyAttestation.payload.user_authentication)
        ) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: `Insufficient user_authentication for key attestation. Proof type 'attestation' for credential configuration '${credentialConfigurationId}', expects one of user_authentication values ${expectedUserAuthentication.join(', ')}`,
          })
        }
      }

      await this.verifyNonce(agentContext, issuer, keyAttestation.payload.nonce).catch(async (error) => {
        throw new Oauth2ServerErrorResponseError(
          {
            error: isLegacyVersion ? Oauth2ErrorCodes.InvalidProof : Oauth2ErrorCodes.InvalidNonce,
            error_description: 'Invalid nonce in credential request',
            ...(await legacyErrorNonce()),
          },
          {
            cause: error,
          }
        )
      })

      return {
        bindingMethod: 'jwk',
        keys: keyAttestation.payload.attested_keys.map((attestedKey) => {
          return {
            method: 'jwk',
            jwk: Kms.PublicJwk.fromUnknown(attestedKey),
          }
        }),
        proofType: 'attestation',

        // It's up to the credential request mapper to ensure we trust the key attestation signer
        // For x5c it's kinda covered already.
        keyAttestation,
      }
    }

    if (proofType === 'jwt') {
      let firstNonce: string | undefined
      const proofSigners: Array<(JwtSignerWithJwk & { method: 'did' }) | JwtSignerJwk> = []

      for (const jwt of proofValue) {
        const { signer, payload, header, keyAttestation } = await vcIssuer.verifyCredentialRequestJwtProof({
          issuerMetadata,
          jwt,
          // The `iss` of the proof must be the client id of the session. It's only undefined, and so `iss` must be
          // omitted, with anonymous access to the token endpoint in the pre-authorized code flow.
          clientId: issuanceSession.clientId,
        })

        // TODO: we should probably do this check before signature verification, but we then we
        // first need to decode the jwt
        if (!supportedProofType.proof_signing_alg_values_supported.includes(header.alg)) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: `Proof signing alg value '${header.alg}' is not supported for proof type 'jwt' in credential configuration '${credentialConfigurationId}'`,
          })
        }

        if (signer.method !== 'jwk' && signer.method !== 'did') {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: "Only 'jwk' and 'did' binding methods supported for jwt proof",
          })
        }
        assertBindingMethodSupported(signer)

        if (proofSigners[0] && signer.method !== proofSigners[0].method) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description:
              "All proofs must be signed using the same binding method. Found a mix of 'did' and 'jwk'",
          })
        }

        if (proofSigners[0] && signer.alg !== proofSigners[0].alg) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description:
              "All proofs must be signed using the same alg value. Found a mix of different 'alg' values.",
          })
        }

        if (keyAttestation && signer.method === 'did') {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: "Binding method 'did' is not supported when a key attestation is provided.",
          })
        }

        if (supportedProofType.key_attestations_required && !keyAttestation) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: `Missing required key attestation. Key attestations are required for proof type 'jwt' in credential configuration '${credentialConfigurationId}'`,
          })
        }

        if (supportedProofType.key_attestations_required && keyAttestation) {
          const expectedKeyStorage = supportedProofType.key_attestations_required.key_storage
          const expectedUserAuthentication = supportedProofType.key_attestations_required.user_authentication

          if (
            expectedKeyStorage &&
            !keyAttestationLevelSatisfies(expectedKeyStorage, keyAttestation.payload.key_storage)
          ) {
            throw new Oauth2ServerErrorResponseError({
              error: Oauth2ErrorCodes.InvalidProof,
              error_description: `Insufficient key_storage for key attestation. Proof type 'jwt' for credential configuration '${credentialConfigurationId}', expects one of key_storage values ${expectedKeyStorage.join(', ')}`,
            })
          }

          if (
            expectedUserAuthentication &&
            !keyAttestationLevelSatisfies(expectedUserAuthentication, keyAttestation.payload.user_authentication)
          ) {
            throw new Oauth2ServerErrorResponseError({
              error: Oauth2ErrorCodes.InvalidProof,
              error_description: `Insufficient user_authentication for key attestation. Proof type 'jwt' for credential configuration '${credentialConfigurationId}', expects one of user_authentication values ${expectedUserAuthentication.join(', ')}`,
            })
          }
        }

        if (keyAttestation && proofValue.length > 1) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description:
              "Only a single proofs entry is supported when jwt proof header contains  'key_attestation'",
          })
        }

        if (!payload.nonce) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: 'Missing nonce in proof(s) in credential request',
            ...(await legacyErrorNonce()),
          })
        }

        // IF nonce is provided in the key attestation (not required with jwt proof) then
        // it MUST match with the nonce of the JWT proof
        if (keyAttestation?.payload.nonce && keyAttestation.payload.nonce !== payload.nonce) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description:
              'If a nonce is present in the key attestation, the nonce in the proof jwt must be equal to the nonce in the key attestation',
          })
        }

        // The first nonce is verified, the nonces of the other proofs must be equal to it
        if (!firstNonce) {
          await this.verifyNonce(agentContext, issuer, payload.nonce).catch(async (error) => {
            throw new Oauth2ServerErrorResponseError(
              {
                error: isLegacyVersion ? Oauth2ErrorCodes.InvalidProof : Oauth2ErrorCodes.InvalidNonce,
                error_description: 'Invalid nonce in credential request',
                ...(await legacyErrorNonce()),
              },
              {
                cause: error,
              }
            )
          })
          firstNonce = payload.nonce
        } else if (firstNonce !== payload.nonce) {
          throw new Oauth2ServerErrorResponseError({
            error: Oauth2ErrorCodes.InvalidProof,
            error_description: 'Not all nonce values in proofs are equal',
            ...(await legacyErrorNonce()),
          })
        }

        if (keyAttestation) {
          return {
            proofType: 'jwt',
            bindingMethod: 'jwk',
            keys: keyAttestation.payload.attested_keys.map((attestedKey) => {
              return {
                method: 'jwk',
                jwk: Kms.PublicJwk.fromUnknown(attestedKey),
              }
            }),
            keyAttestation,
          }
        }
        proofSigners.push(signer)
      }

      if (proofSigners[0].method === 'did') {
        const signers = proofSigners as Array<JwtSignerWithJwk & { method: 'did' }>
        return {
          proofType: 'jwt',
          bindingMethod: 'did',
          keys: signers.map((signer) => ({
            didUrl: signer.didUrl,
            method: 'did',
            jwk: Kms.PublicJwk.fromUnknown(signer.publicJwk),
          })),
        }
      }

      return {
        proofType: 'jwt',
        bindingMethod: 'jwk',
        keys: (proofSigners as JwtSignerJwk[]).map((signer) => {
          return {
            method: 'jwk',
            jwk: Kms.PublicJwk.fromUnknown(signer.publicJwk),
          }
        }),
      }
    }

    // This will not happen, but to make TS happy
    throw new Oauth2ServerErrorResponseError({
      error: Oauth2ErrorCodes.InvalidProof,
      error_description: 'Missing required proof(s) in credential request',
    })
  }

  public async findIssuanceSessionsByQuery(
    agentContext: AgentContext,
    query: Query<OpenId4VcIssuanceSessionRecord>,
    queryOptions?: QueryOptions
  ) {
    return this.openId4VcIssuanceSessionRepository.findByQuery(agentContext, query, queryOptions)
  }

  public async findSingleIssuanceSessionByQuery(
    agentContext: AgentContext,
    query: Query<OpenId4VcIssuanceSessionRecord>
  ) {
    return this.openId4VcIssuanceSessionRepository.findSingleByQuery(agentContext, query)
  }

  public async getIssuanceSessionById(agentContext: AgentContext, issuanceSessionId: string) {
    return this.openId4VcIssuanceSessionRepository.getById(agentContext, issuanceSessionId)
  }

  public async deleteIssuanceSessionById(
    agentContext: AgentContext,
    issuanceSessionId: string,
    options?: { deleteChainedDpopKey?: boolean }
  ) {
    const issuanceSession = await this.openId4VcIssuanceSessionRepository.getById(agentContext, issuanceSessionId)
    const chainedDpop = issuanceSession?.chainedIdentity?.externalDpop

    await this.openId4VcIssuanceSessionRepository.deleteById(agentContext, issuanceSessionId)

    // Deleted after the record, so a failed delete leaves an unused key rather than a session without its key
    if ((options?.deleteChainedDpopKey ?? true) && chainedDpop?.keyGeneratedForSession) {
      await agentContext
        .resolve(Kms.KeyManagementApi)
        .deleteKey({ keyId: chainedDpop.keyId, backend: chainedDpop.kmsBackend })
    }
  }

  public async getAllIssuers(agentContext: AgentContext) {
    return this.openId4VcIssuerRepository.getAll(agentContext)
  }

  public async getIssuerByIssuerId(agentContext: AgentContext, issuerId: string) {
    return this.openId4VcIssuerRepository.getByIssuerId(agentContext, issuerId)
  }

  private async getIssuerForIssuanceSession(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    issuer?: OpenId4VcIssuerRecord
  ) {
    if (!issuer) return this.getIssuerByIssuerId(agentContext, issuanceSession.issuerId)

    // The issuer's metadata and keys are used to sign, so it must be the issuer of the session.
    if (issuer.issuerId !== issuanceSession.issuerId) {
      throw new CredoError(
        `Issuer '${issuer.issuerId}' is not the issuer '${issuanceSession.issuerId}' of issuance session '${issuanceSession.id}'.`
      )
    }

    return issuer
  }

  public async updateIssuer(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    options?: OpenId4VcUpdateIssuerOptions
  ) {
    assertCredentialEncryptionConfiguration(issuer)
    warnMissingIssuerKmsBackends(agentContext, issuer, options?.metadataSigner)

    // An explicitly provided signer takes precedence (including `null` to remove it). Otherwise the
    // previously configured signer is reused, so the signed metadata stays in sync with the updated
    // issuer metadata.
    const metadataSigner =
      options?.metadataSigner !== undefined
        ? options.metadataSigner
        : issuer.signedMetadata
          ? decodeJwtIssuer(agentContext, issuer.signedMetadata.signer)
          : undefined

    if (metadataSigner) {
      const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer, false)
      issuer.signedMetadata = await this.createSignedMetadata(
        agentContext,
        issuerMetadata.credentialIssuer,
        metadataSigner
      )
    } else {
      issuer.signedMetadata = undefined
    }

    await this.openId4VcIssuerRepository.update(agentContext, issuer)
  }

  public async createIssuer(agentContext: AgentContext, options: OpenId4VciCreateIssuerOptions) {
    const credentialRequestEncryption = toCredentialRequestEncryptionRecord(options.credentialRequestEncryption)
    assertCredentialEncryptionConfiguration({ ...options, credentialRequestEncryption })
    warnMissingIssuerKmsBackends(agentContext, options, options.metadataSigner)

    // TODO: ideally we can store additional data with a key, such as:
    // - createdAt
    // - purpose
    const accessTokenSignerKey = await getOrCreateAccessTokenSignerKey(agentContext, options.accessTokenSigner)

    const openId4VcIssuer = new OpenId4VcIssuerRecord({
      issuerId: options.issuerId ?? utils.uuid(),
      display: options.display,
      issuerInfo: options.issuerInfo,
      dpopSigningAlgValuesSupported: options.dpopSigningAlgValuesSupported,
      clientAttestationSigningAlgValuesSupported: options.clientAttestationSigningAlgValuesSupported,
      clientAttestationPopSigningAlgValuesSupported: options.clientAttestationPopSigningAlgValuesSupported,
      accessTokenKey: toOpenId4VcIssuerRecordKey(Kms.PublicJwk.fromKmsKey(accessTokenSignerKey)),
      authorizationServerConfigs: options.authorizationServerConfigs,
      credentialConfigurationsSupported: options.credentialConfigurationsSupported,
      batchCredentialIssuance: options.batchCredentialIssuance,
      credentialResponseEncryption: options.credentialResponseEncryption,
      credentialRequestEncryption,
    })

    if (options.metadataSigner) {
      const issuerMetadata = await this.getIssuerMetadata(agentContext, openId4VcIssuer, false)
      openId4VcIssuer.signedMetadata = await this.createSignedMetadata(
        agentContext,
        issuerMetadata.credentialIssuer,
        options.metadataSigner
      )
    }

    await this.openId4VcIssuerRepository.save(agentContext, openId4VcIssuer)
    await storeActorIdForContextCorrelationId(agentContext, openId4VcIssuer.issuerId)
    return openId4VcIssuer
  }

  private async createSignedMetadata(
    agentContext: AgentContext,
    credentialIssuerMetadata: OpenId4VciCredentialIssuerMetadata,
    metadataSigner: OpenId4VcJwtIssuer
  ) {
    // Wallets must establish trust in the metadata signer (OID4VCI 1.0 section 12.2.3), which a bare jwk can't provide.
    if (metadataSigner.method === 'jwk') {
      throw new CredoError(
        `Signing the credential issuer metadata with a 'jwk' signer is not supported. Use 'x5c' or 'did' to sign the credential issuer metadata, or set 'metadataSigner' to null to stop signing it.`
      )
    }

    const issuer = this.getIssuer(agentContext)
    const credentialIssuerMetadataJwt = await issuer.createSignedCredentialIssuerMetadataJwt({
      credentialIssuerMetadata,
      signer: await credoJwtIssuerToOpenId4VcJwtIssuer(agentContext, metadataSigner),
    })

    return {
      jwt: credentialIssuerMetadataJwt,
      signer: encodeJwtIssuer(metadataSigner),
    }
  }

  public async rotateAccessTokenSigningKey(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    options?: Pick<OpenId4VciCreateIssuerOptions, 'accessTokenSigner'>
  ) {
    const previousKey = issuer.resolvedAccessTokenPublicJwk
    const accessTokenSignerKey = await getOrCreateAccessTokenSignerKey(
      agentContext,
      options?.accessTokenSigner ?? {
        createKey: { type: { kty: 'OKP', crv: 'Ed25519' }, backend: previousKey.kmsBackend },
      }
    )
    // Deleting the previous keys would otherwise delete the key that signs
    if (issuer.resolvedAccessTokenPublicJwks.some((key) => key.keyId === accessTokenSignerKey.keyId)) {
      throw new CredoError(
        `Key with key id '${accessTokenSignerKey.keyId}' is already an access token signing key of the issuer.`
      )
    }

    // The previous key keeps verifying tokens it signed until it's deleted with deletePreviousAccessTokenSigningKeys
    issuer.previousAccessTokenKeys = [
      toOpenId4VcIssuerRecordKey(previousKey),
      ...(issuer.previousAccessTokenKeys ?? []),
    ]
    issuer.accessTokenKey = toOpenId4VcIssuerRecordKey(Kms.PublicJwk.fromKmsKey(accessTokenSignerKey))
    // Records from before `accessTokenKey` stored the current key in these fields
    issuer.accessTokenPublicJwk = undefined
    issuer.accessTokenSignerKmsBackend = undefined
    issuer.accessTokenPublicKeyFingerprint = undefined
    await this.openId4VcIssuerRepository.update(agentContext, issuer)
  }

  /**
   * Deletes the access token signing keys that were rotated out, so tokens they signed no longer verify.
   * Pass `keyIds` to only delete those previous keys.
   */
  public async deletePreviousAccessTokenSigningKeys(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    options?: { keyIds?: string[] }
  ) {
    const kms = agentContext.resolve(Kms.KeyManagementApi)

    const previousKeys = issuer.previousAccessTokenKeys ?? []
    const unknownKeyIds = options?.keyIds?.filter((keyId) => !previousKeys.some((key) => key.keyId === keyId))
    if (unknownKeyIds?.length) {
      throw new CredoError(`No previous access token signing keys found with key ids '${unknownKeyIds.join("', '")}'.`)
    }

    const shouldDelete = (keyId: string) => !options?.keyIds || options.keyIds.includes(keyId)
    const remainingKeys = previousKeys.filter((key) => !shouldDelete(key.keyId))
    issuer.previousAccessTokenKeys = remainingKeys.length ? remainingKeys : undefined
    await this.openId4VcIssuerRepository.update(agentContext, issuer)

    // Deleted after the record, so a failed delete leaves an unused key rather than a record pointing to a deleted key
    for (const previousKey of previousKeys.filter((key) => shouldDelete(key.keyId))) {
      await kms.deleteKey({ keyId: previousKey.keyId, backend: previousKey.kmsBackend })
    }
  }

  /**
   * @param fetchExternalAuthorizationServerMetadata defaults to false
   */
  public async getIssuerMetadata(
    agentContext: AgentContext,
    issuerRecord: OpenId4VcIssuerRecord,
    fetchExternalAuthorizationServerMetadata = false
  ) {
    const config = agentContext.dependencyManager.resolve(OpenId4VcIssuerModuleConfig)
    const issuerUrl = joinUriParts(config.baseUrl, [issuerRecord.issuerId])
    const oauth2Client = this.getOauth2Client(agentContext)
    const directAuthorizationServerConfigs = issuerRecord.directAuthorizationServerConfigs

    const extraAuthorizationServers: AuthorizationServerMetadata[] =
      fetchExternalAuthorizationServerMetadata && directAuthorizationServerConfigs
        ? await Promise.all(
            directAuthorizationServerConfigs.map(async (server) => {
              const metadata = await oauth2Client.fetchAuthorizationServerMetadata(server.issuer)
              if (!metadata)
                throw new CredoError(`Authorization server metadata not found for issuer '${server.issuer}'`)
              return metadata
            })
          )
        : []

    const authorizationServers =
      directAuthorizationServerConfigs && directAuthorizationServerConfigs.length > 0
        ? [
            ...directAuthorizationServerConfigs.map((authorizationServer) => authorizationServer.issuer),
            // Our issuer is also a valid authorization server (for pre-auth and chained auth)
            issuerUrl,
          ]
        : undefined

    const credentialIssuerMetadata = {
      credential_issuer: issuerUrl,
      credential_endpoint: joinUriParts(issuerUrl, [config.credentialEndpointPath]),
      deferred_credential_endpoint: joinUriParts(issuerUrl, [config.deferredCredentialEndpointPath]),
      notification_endpoint: config.enableNotificationEndpoint
        ? joinUriParts(issuerUrl, [config.notificationEndpointPath])
        : undefined,
      credential_configurations_supported: issuerRecord.credentialConfigurationsSupported ?? {},
      authorization_servers: authorizationServers,
      display: issuerRecord.display,
      issuer_info: issuerRecord.issuerInfo,
      nonce_endpoint: joinUriParts(issuerUrl, [config.nonceEndpointPath]),
      batch_credential_issuance: issuerRecord.batchCredentialIssuance
        ? {
            batch_size: issuerRecord.batchCredentialIssuance.batchSize,
          }
        : undefined,
      credential_response_encryption: getCredentialResponseEncryptionMetadata(agentContext, issuerRecord),
      credential_request_encryption: getCredentialRequestEncryptionMetadata(issuerRecord),
    } satisfies CredentialIssuerMetadata

    const clientAttestationAuthMethods = [
      // Standard method: Client Attestation JWT + standalone Client Attestation PoP JWT.
      ...(issuerRecord.clientAttestationSigningAlgValuesSupported &&
      issuerRecord.clientAttestationPopSigningAlgValuesSupported
        ? [SupportedClientAuthenticationMethod.ClientAttestationJwt]
        : []),
      // DPoP-bound method (§5.2): Client Attestation JWT + DPoP proof.
      ...(issuerRecord.clientAttestationSigningAlgValuesSupported
        ? [SupportedClientAuthenticationMethod.ClientAttestationJwtDpop]
        : []),
    ]
    const clientAttestationAuthMethodsSupported =
      clientAttestationAuthMethods.length > 0 ? clientAttestationAuthMethods : undefined

    const issuerAuthorizationServer = {
      issuer: issuerUrl,
      token_endpoint: joinUriParts(issuerUrl, [config.accessTokenEndpointPath]),
      'pre-authorized_grant_anonymous_access_supported': true,

      jwks_uri: joinUriParts(issuerUrl, [config.jwksEndpointPath]),

      grant_types_supported: [
        authorizationCodeGrantIdentifier,
        preAuthorizedCodeGrantIdentifier,
        refreshTokenGrantIdentifier,
      ],

      authorization_challenge_endpoint: joinUriParts(issuerUrl, [config.authorizationChallengeEndpointPath]),
      authorization_endpoint: joinUriParts(issuerUrl, [config.authorizationEndpoint]),
      response_types_supported: ['code'],

      // Client Attestation based client authentication (draft 09)
      token_endpoint_auth_methods_supported: clientAttestationAuthMethodsSupported,

      // Client Attestation (draft 09) signing algorithm support.
      client_attestation_signing_alg_values_supported: issuerRecord.clientAttestationSigningAlgValuesSupported,
      client_attestation_pop_signing_alg_values_supported: issuerRecord.clientAttestationPopSigningAlgValuesSupported,

      // Client Attestation PoP challenge (draft 09). Only advertised when enabled, since per §6.1
      // offering a challenge endpoint makes including a fresh challenge mandatory for clients.
      challenge_endpoint: config.clientAttestationPopChallengeRequired
        ? joinUriParts(issuerUrl, [config.clientAttestationChallengeEndpointPath])
        : undefined,

      pushed_authorization_request_endpoint: joinUriParts(issuerUrl, [config.pushedAuthorizationRequestEndpoint]),
      require_pushed_authorization_requests: true,

      code_challenge_methods_supported: [PkceCodeChallengeMethod.S256],
      dpop_signing_alg_values_supported:
        issuerRecord.dpopSigningAlgValuesSupported ??
        config.dpopSigningAlgValuesSupported ??
        agentContext.resolve(Kms.KeyManagementApi).supportedJwaSignatureAlgorithms({ operation: 'verify' }),
      authorization_response_iss_parameter_supported: true,
    } satisfies AuthorizationServerMetadata

    return {
      originalDraftVersion: Openid4vciVersion.V1,
      credentialIssuer: credentialIssuerMetadata,
      authorizationServers: [issuerAuthorizationServer, ...extraAuthorizationServers],
      knownCredentialConfigurations: credentialIssuerMetadata.credential_configurations_supported,

      signedMetadataJwt: issuerRecord.signedMetadata?.jwt,
    }
  }

  public async createNonce(agentContext: AgentContext, issuer: OpenId4VcIssuerRecord) {
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)
    const jwsService = agentContext.dependencyManager.resolve(JwsService)

    const cNonceExpiresInSeconds = this.openId4VcIssuerConfig.cNonceExpiresInSeconds
    const cNonceExpiresAt = utils.addSecondsToDate(new Date(), cNonceExpiresInSeconds)

    const key = issuer.resolvedAccessTokenPublicJwk
    const cNonce = await jwsService.createJwsCompact(agentContext, {
      key: key,
      payload: JwtPayload.fromJson({
        iss: issuerMetadata.credentialIssuer.credential_issuer,
        exp: utils.dateToSeconds(cNonceExpiresAt),
      }),
      protectedHeaderOptions: {
        typ: 'credo+cnonce',
        kid: getThumbprintKid(key),
        alg: key.signatureAlgorithm,
      },
    })

    return {
      cNonce,
      cNonceExpiresAt,
      cNonceExpiresInSeconds,
    }
  }

  /**
   * @todo nonces are very short lived (1 min), but it might be nice to also cache the nonces
   * in the cache if we have 'seen' them. They will only be in the cache for a short time
   * and it will prevent replay
   */
  private async verifyNonce(agentContext: AgentContext, issuer: OpenId4VcIssuerRecord, cNonce: string) {
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)
    const jwsService = agentContext.dependencyManager.resolve(JwsService)

    const jwt = Jwt.fromSerializedJwt(cNonce)
    const key = issuer.getAccessTokenPublicJwk(jwt.header.kid)
    jwt.payload.validate({
      skewSeconds: agentContext.config.validitySkewSeconds,
    })

    if (jwt.payload.iss !== issuerMetadata.credentialIssuer.credential_issuer) {
      throw new CredoError(`Invalid 'iss' claim in cNonce jwt`)
    }
    if (jwt.header.typ !== 'credo+cnonce') {
      throw new CredoError(`Invalid 'typ' claim in cNonce jwt header`)
    }

    const verification = await jwsService.verifyJws(agentContext, {
      jws: cNonce,
      jwsSigner: {
        method: 'jwk',
        jwk: key,
      },
      allowedJwsSignerMethods: ['jwk'],
    })

    if (!verification.isValid) {
      throw new CredoError('Invalid nonce')
    }
  }

  /**
   * Creates a challenge (nonce) to be included in the `challenge` claim of a Client Attestation
   * PoP JWT, as defined in draft 09 of OAuth 2.0 Attestation-Based Client Authentication.
   *
   * The challenge is a stateless signed JWT, following the same approach as {@link createNonce}.
   */
  public async createClientAttestationChallenge(agentContext: AgentContext, issuer: OpenId4VcIssuerRecord) {
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)
    const jwsService = agentContext.dependencyManager.resolve(JwsService)

    const expiresInSeconds = this.openId4VcIssuerConfig.cNonceExpiresInSeconds
    const expiresAt = utils.addSecondsToDate(new Date(), expiresInSeconds)

    const key = issuer.resolvedAccessTokenPublicJwk
    const challenge = await jwsService.createJwsCompact(agentContext, {
      key: key,
      payload: JwtPayload.fromJson({
        iss: issuerMetadata.credentialIssuer.credential_issuer,
        exp: utils.dateToSeconds(expiresAt),
      }),
      protectedHeaderOptions: {
        typ: 'credo+attestation-challenge',
        kid: getThumbprintKid(key),
        alg: key.signatureAlgorithm,
      },
    })

    return { challenge, expiresAt, expiresInSeconds }
  }

  /**
   * Verifies a Client Attestation PoP challenge previously issued by {@link createClientAttestationChallenge}.
   */
  public async verifyClientAttestationChallenge(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    challenge: string
  ) {
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)
    const jwsService = agentContext.dependencyManager.resolve(JwsService)

    const jwt = Jwt.fromSerializedJwt(challenge)
    const key = issuer.getAccessTokenPublicJwk(jwt.header.kid)
    jwt.payload.validate({
      skewSeconds: agentContext.config.validitySkewSeconds,
    })

    if (jwt.payload.iss !== issuerMetadata.credentialIssuer.credential_issuer) {
      throw new CredoError(`Invalid 'iss' claim in client attestation challenge jwt`)
    }
    if (jwt.header.typ !== 'credo+attestation-challenge') {
      throw new CredoError(`Invalid 'typ' claim in client attestation challenge jwt header`)
    }

    const verification = await jwsService.verifyJws(agentContext, {
      jws: challenge,
      jwsSigner: {
        method: 'jwk',
        jwk: key,
      },
      allowedJwsSignerMethods: ['jwk'],
    })

    if (!verification.isValid) {
      throw new CredoError('Invalid client attestation challenge')
    }
  }

  /**
   * Non-throwing variant of {@link verifyClientAttestationChallenge}. Returns `false` when no challenge
   * is provided or it is invalid/expired. Used by the token endpoint to decide whether to respond with
   * a `use_attestation_challenge` error.
   */
  public async isClientAttestationPopChallengeValid(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    challenge?: string
  ): Promise<boolean> {
    if (!challenge) return false
    try {
      await this.verifyClientAttestationChallenge(agentContext, issuer, challenge)
      return true
    } catch {
      return false
    }
  }

  /**
   * Enforces the Client Attestation PoP `challenge` (draft 09) on an authorization server verify result
   * (pushed authorization request / authorization challenge). A `challenge` that is present is always
   * validated; a missing `challenge` is only an error when the issuer requires it (`required`).
   */
  public async verifyClientAttestationPopChallenge(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    options: {
      clientAttestation?: { clientAttestationPop: { payload: { challenge?: string } } }
      required: boolean
    }
  ) {
    // No client attestation provided, so there's no pop challenge to enforce. Whether a client
    // attestation itself is required is handled by the authorization server verify call.
    if (!options.clientAttestation) return

    const challenge = options.clientAttestation.clientAttestationPop.payload.challenge
    if (challenge === undefined) {
      // A missing challenge is only rejected when the issuer requires it.
      if (options.required) {
        throw new Oauth2ServerErrorResponseError({
          error: Oauth2ErrorCodes.InvalidClient,
          error_description: `Missing required 'challenge' claim in client attestation pop jwt.`,
        })
      }
      return
    }

    // A provided challenge is always validated, even when not required.
    try {
      await this.verifyClientAttestationChallenge(agentContext, issuer, challenge)
    } catch (error) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.InvalidClient,
          error_description: `Invalid 'challenge' claim in client attestation pop jwt.`,
        },
        { cause: error }
      )
    }
  }

  public async createRefreshToken(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    options: {
      issuerState?: string
      preAuthorizedCode?: string
      dpop?: {
        jwk: Jwk
      }
    }
  ) {
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)
    const jwsService = agentContext.dependencyManager.resolve(JwsService)

    const expiresInSeconds = this.openId4VcIssuerConfig.refreshTokenExpiresInSeconds
    const expiresAt = utils.addSecondsToDate(new Date(), expiresInSeconds)

    const dpopJkt = options.dpop
      ? await calculateJwkThumbprint({
          hashAlgorithm: HashAlgorithm.Sha256,
          hashCallback: getOid4vcCallbacks(agentContext).hash,
          jwk: options.dpop.jwk,
        })
      : undefined

    const key = issuer.resolvedAccessTokenPublicJwk
    const refreshToken = await jwsService.createJwsCompact(agentContext, {
      key: key,
      payload: JwtPayload.fromJson({
        iss: issuerMetadata.credentialIssuer.credential_issuer,
        aud: issuerMetadata.credentialIssuer.credential_issuer,
        exp: utils.dateToSeconds(expiresAt),
        issuer_state: options.issuerState,
        'pre-authorized_code': options.preAuthorizedCode,
        cnf: dpopJkt ? { jkt: dpopJkt } : undefined,
      }),
      protectedHeaderOptions: {
        typ: 'credo+refresh_token',
        kid: getThumbprintKid(key),
        alg: key.signatureAlgorithm,
      },
    })

    return refreshToken
  }

  public parseRefreshToken(agentContext: AgentContext, token: string) {
    const jwt = Jwt.fromSerializedJwt(token)
    jwt.payload.validate({
      skewSeconds: agentContext.config.validitySkewSeconds,
    })

    if (!jwt.payload.exp) {
      throw new CredoError(`Missing 'exp' claim in refresh token jwt`)
    }
    if (jwt.header.typ !== 'credo+refresh_token') {
      throw new CredoError(`Invalid 'typ' claim in refresh token jwt header`)
    }

    const { 'pre-authorized_code': preAuthorizedCode, issuer_state: issuerState, cnf } = jwt.payload.additionalClaims

    if (preAuthorizedCode && typeof preAuthorizedCode !== 'string') {
      throw new CredoError(`Invalid 'pre-authorized_code' claim in refresh token jwt payload`)
    }

    if (issuerState && typeof issuerState !== 'string') {
      throw new CredoError(`Invalid 'issuer_state' claim in refresh token jwt payload`)
    }

    if (!preAuthorizedCode && !issuerState) {
      throw new CredoError(`Missing 'issuer_state' or 'pre-authorized_code' claim in refresh token jwt payload`)
    }

    let jwkThumbprint: string | undefined
    if (cnf) {
      if (typeof cnf !== 'object' || !('jkt' in cnf) || typeof cnf.jkt !== 'string') {
        throw new CredoError(`Invalid 'cnf' claim in refresh token jwt payload`)
      }

      jwkThumbprint = cnf.jkt
    }

    return {
      jwt,
      expiresAt: new Date(jwt.payload.exp * 1000),
      issuerState: issuerState as string | undefined,
      preAuthorizedCode: preAuthorizedCode as string | undefined,
      dpop: jwkThumbprint
        ? {
            jwkThumbprint,
          }
        : undefined,
    }
  }

  public async verifyRefreshToken(
    agentContext: AgentContext,
    issuer: OpenId4VcIssuerRecord,
    parsedRefreshToken: ReturnType<OpenId4VcIssuerService['parseRefreshToken']>
  ) {
    const issuerMetadata = await this.getIssuerMetadata(agentContext, issuer)
    const jwsService = agentContext.dependencyManager.resolve(JwsService)

    const key = issuer.getAccessTokenPublicJwk(parsedRefreshToken.jwt.header.kid)

    if (parsedRefreshToken.jwt.payload.iss !== issuerMetadata.credentialIssuer.credential_issuer) {
      throw new CredoError(`Invalid 'iss' claim in refresh token jwt`)
    }
    if (parsedRefreshToken.jwt.payload.aud !== issuerMetadata.credentialIssuer.credential_issuer) {
      throw new CredoError(`Invalid 'aud' claim in refresh token jwt`)
    }

    const verification = await jwsService.verifyJws(agentContext, {
      jws: parsedRefreshToken.jwt.serializedJwt,
      jwsSigner: {
        method: 'jwk',
        jwk: key,
      },
      allowedJwsSignerMethods: ['jwk'],
    })

    if (!verification.isValid) {
      throw new CredoError('Invalid refresh token')
    }
  }

  /**
   * @param options.issuer the issuer record, to decrypt credential requests with the backend of its request encryption keys
   */
  public getIssuer(
    agentContext: AgentContext,
    options: { issuanceSession?: OpenId4VcIssuanceSessionRecord; issuer?: OpenId4VcIssuerRecord } = {}
  ) {
    return new Openid4vciIssuer({
      callbacks: getOid4vcCallbacks(agentContext, {
        issuanceSession: options.issuanceSession,
        decryptionKeys: getCredentialRequestDecryptionKeys(options.issuer),
      }),
    })
  }

  public async getChainedDpopOptions(
    agentContext: AgentContext,
    options: {
      issuanceSession: OpenId4VcIssuanceSessionRecord
      chainedAuthorizationServerConfig: OpenId4VciChainedAuthorizationServerConfig
      authorizationServerMetadata: AuthorizationServerMetadata
      // Only the authorization request creates a key, later requests reuse the persisted one.
      createKey?: boolean
      // Overrides the policy of the authorization server config. Only used by the authorization request.
      policy?: OpenId4VciChainedAuthorizationServerDpopPolicy
    }
  ): Promise<{
    dpop?: RequestDpopOptions
    session?: OpenId4VcIssuanceSessionChainedIdentityDpop
  }> {
    const persisted = options.issuanceSession.chainedIdentity?.externalDpop
    const dpopConfig = options.chainedAuthorizationServerConfig.dpop
    const policy = options.policy ?? dpopConfig?.policy
    const supportedSigningAlgorithms = options.authorizationServerMetadata.dpop_signing_alg_values_supported

    // The authorization request decides on DPoP. Later requests use the key it stored, or no DPoP without one.
    if (!persisted && (!options.createKey || policy === 'disallowed')) return {}

    if (!supportedSigningAlgorithms) {
      if (persisted) {
        throw new CredoError('Authorization server no longer advertises DPoP support for this issuance session.')
      }
      if (policy === 'required') {
        throw new CredoError(`Authorization server does not support DPoP.`)
      }

      agentContext.config.logger.debug(`Authorization server does not support DPoP. Continuing without DPoP.`)
      return {}
    }
    if (supportedSigningAlgorithms.length === 0) {
      throw new CredoError(`Authorization server advertises DPoP support without any signing algorithms.`)
    }
    const persistedPublicJwk = persisted?.publicJwk
      ? Kms.PublicJwk.fromKmsKey({
          keyId: persisted.keyId,
          backend: persisted.kmsBackend,
          publicJwk: persisted.publicJwk,
        })
      : undefined

    const dpop = await getDpopOptions(agentContext, {
      dpopSigningAlgValuesSupported: supportedSigningAlgorithms,
      signingAlgValuesSupported: persisted
        ? [persisted.alg].filter((algorithm) => dpopConfig?.signingAlgValuesSupported?.includes(algorithm) ?? true)
        : dpopConfig?.signingAlgValuesSupported,
      keyId: persisted?.keyId ?? dpopConfig?.keyId,
      kmsBackend: persisted ? persisted.kmsBackend : dpopConfig?.kmsBackend,
      jwk: persistedPublicJwk,
      nonce: persisted?.nonce,
    })

    const publicJwk = getJwkSignerKey(dpop.signer)
    return {
      dpop,
      session: persisted
        ? { ...persisted }
        : {
            keyId: publicJwk.keyId,
            publicJwk: publicJwk.toJson(),
            kmsBackend: publicJwk.kmsBackend,
            alg: dpop.signer.alg as Kms.KnownJwaSignatureAlgorithm,
            keyGeneratedForSession: !dpopConfig?.keyId,
          },
    }
  }

  public getOauth2Client(agentContext: AgentContext, issuerRecord?: OpenId4VcIssuerRecord) {
    return new Oauth2Client({
      callbacks: {
        ...getOid4vcCallbacks(agentContext),
        ...(issuerRecord
          ? { clientAuthentication: dynamicOid4vciClientAuthentication(agentContext, issuerRecord) }
          : {}),
      },
    })
  }

  public getOauth2AuthorizationServer(
    agentContext: AgentContext,
    options: { issuanceSession?: OpenId4VcIssuanceSessionRecord } = {}
  ) {
    return new Oauth2AuthorizationServer({
      callbacks: getOid4vcCallbacks(agentContext, options),
      // Allowed clock skew for the client attestation and DPoP verification of all authorization server requests
      allowedSkewInSeconds: agentContext.config.validitySkewSeconds,
    })
  }

  public getResourceServer(
    agentContext: AgentContext,
    issuerRecord: OpenId4VcIssuerRecord,
    issuerMetadata: Awaited<ReturnType<OpenId4VcIssuerService['getIssuerMetadata']>>
  ) {
    // Access tokens issued by this agent are signed with the issuer record's access token key, and
    // the JWKs endpoint of our built-in authorization server publishes the current and previous keys.
    // Resolve them locally so verifying an access token we issued ourselves does not require an HTTP
    // request to our own JWKs endpoint.
    //
    // NOTE: the jwks uri is taken from the same issuer metadata that is used to verify the access
    // token, so the url we register here always matches the url that will be resolved.
    const issuerAuthorizationServer = issuerMetadata.authorizationServers.find(
      ({ issuer }) => issuer === issuerMetadata.credentialIssuer.credential_issuer
    )
    const localJwks = issuerAuthorizationServer?.jwks_uri
      ? getLocalAccessTokenJwks(issuerAuthorizationServer.jwks_uri, issuerRecord)
      : {}

    return new Oauth2ResourceServer({
      callbacks: {
        ...getOid4vcCallbacks(agentContext),
        ...getOid4vcLocalJwksCallback(agentContext, localJwks),
        clientAuthentication: dynamicOid4vciClientAuthentication(agentContext, issuerRecord),
      },
    })
  }

  /**
   * Update the expiresAt field of the issuance session to ensure it remains
   * valid during the deferral process.
   *
   * We set it to the maximum between the current expiresAt and the current time
   * plus interval and the grace period. This accounts for the chance of multiple
   * deferrals happening, always retaining the longer interval.
   */
  private updateExpiresAt(issuanceSession: OpenId4VcIssuanceSessionRecord, intervalInSeconds: number) {
    const expiresAt =
      issuanceSession.expiresAt ??
      utils.addSecondsToDate(
        issuanceSession.createdAt,
        this.openId4VcIssuerConfig.statefulCredentialOfferExpirationInSeconds
      )

    issuanceSession.expiresAt = new Date(
      Math.max(
        expiresAt.getTime(),
        utils
          .addSecondsToDate(
            new Date(),
            intervalInSeconds + this.openId4VcIssuerConfig.deferralIntervalGracePeriodInSeconds
          )
          .getTime()
      )
    )
  }

  /**
   * Updates the stored copy of `issuanceSession` under a record lock, if it is still in one of `allowedStates`.
   * `update` applies the changes of the request to the stored record, so changes made by concurrent requests are
   * kept. When the session isn't updated, nothing is written and `error` is thrown, or `undefined` is returned without
   * it. Doesn't emit a state changed event.
   */
  public async updateIssuanceSessionWithLock(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    options: OpenId4VcUpdateIssuanceSessionWithLockOptions & { error: Error }
  ): Promise<{ issuanceSession: OpenId4VcIssuanceSessionRecord; previousState: OpenId4VcIssuanceSessionState }>
  public async updateIssuanceSessionWithLock(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    options: OpenId4VcUpdateIssuanceSessionWithLockOptions
  ): Promise<
    { issuanceSession: OpenId4VcIssuanceSessionRecord; previousState: OpenId4VcIssuanceSessionState } | undefined
  >
  public async updateIssuanceSessionWithLock(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    { allowedStates, update, error }: OpenId4VcUpdateIssuanceSessionWithLockOptions
  ) {
    let previousState = issuanceSession.state
    const updatedIssuanceSession = await this.openId4VcIssuanceSessionRepository.updateByIdWithLock(
      agentContext,
      issuanceSession.id,
      async (record) => {
        previousState = record.state
        return allowedStates.includes(record.state) && update(record) ? record : false
      }
    )
    if (!updatedIssuanceSession) {
      if (error) throw error
      return undefined
    }
    return { issuanceSession: updatedIssuanceSession, previousState }
  }

  /**
   * Update the record to a new state and emit an state changed event. Also updates the record
   * in storage.
   */
  public async updateState(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    newState: OpenId4VcIssuanceSessionState
  ) {
    agentContext.config.logger.debug(
      `Updating openid4vc issuance session record ${issuanceSession.id} to state ${newState} (previous=${issuanceSession.state})`
    )

    const previousState = issuanceSession.state
    issuanceSession.state = newState
    await this.openId4VcIssuanceSessionRepository.update(agentContext, issuanceSession)

    this.emitStateChangedEvent(agentContext, issuanceSession, previousState)
  }

  /**
   * Moves the stored copy of `issuanceSession` to `newState` under a record lock, if it is still in one of
   * `allowedStates`, and emits a state changed event. `update` applies the other changes of the request to the stored
   * record, and an error it throws is rethrown as is. When the session isn't updated, nothing is written and `error`
   * is thrown, or `undefined` is returned without it.
   */
  public async updateStateWithLock(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    options: {
      newState: OpenId4VcIssuanceSessionState
      allowedStates: OpenId4VcIssuanceSessionState[]
      update?: (issuanceSession: OpenId4VcIssuanceSessionRecord) => void
      error?: Error
    }
  ) {
    const result = await this.updateIssuanceSessionWithLock(agentContext, issuanceSession, {
      allowedStates: options.allowedStates,
      error: options.error,
      update: (record) => {
        options.update?.(record)
        record.state = options.newState
        return true
      },
    })
    if (!result) return undefined

    this.emitStateChangedEvent(agentContext, result.issuanceSession, result.previousState)
    return result.issuanceSession
  }

  /**
   * Moves the stored session to `Error` under a record lock, unless it is already finished. So a failed request
   * doesn't overwrite changes that concurrent requests made after it read the session.
   */
  public async updateStateToError(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    errorMessage: string
  ) {
    await this.updateStateWithLock(agentContext, issuanceSession, {
      newState: OpenId4VcIssuanceSessionState.Error,
      allowedStates: unfinishedStates,
      update: (record) => {
        record.errorMessage = errorMessage
      },
    })
  }

  public emitStateChangedEvent(
    agentContext: AgentContext,
    issuanceSession: OpenId4VcIssuanceSessionRecord,
    previousState: OpenId4VcIssuanceSessionState | null
  ) {
    const eventEmitter = agentContext.dependencyManager.resolve(EventEmitter)

    eventEmitter.emit<OpenId4VcIssuanceSessionStateChangedEvent>(agentContext, {
      type: OpenId4VcIssuerEvents.IssuanceSessionStateChanged,
      payload: {
        issuanceSession: issuanceSession.clone(),
        previousState: previousState,
      },
    })
  }

  private async getGrantsFromConfig(
    agentContext: AgentContext,
    config: {
      issuer: OpenId4VcIssuerRecord
      issuerMetadata: OpenId4VciMetadata
      preAuthorizedCodeFlowConfig?: OpenId4VciPreAuthorizedCodeFlowConfig
      authorizationCodeFlowConfig?: OpenId4VciAuthorizationCodeFlowConfig
    }
  ) {
    const kms = agentContext.resolve(Kms.KeyManagementApi)
    const { preAuthorizedCodeFlowConfig, authorizationCodeFlowConfig, issuer, issuerMetadata } = config

    // TODO: export type
    const grants: Parameters<Openid4vciIssuer['createCredentialOffer']>[0]['grants'] = {}

    // Pre auth
    if (preAuthorizedCodeFlowConfig) {
      const { txCode, authorizationServerUrl, preAuthorizedCode } = preAuthorizedCodeFlowConfig

      grants[preAuthorizedCodeGrantIdentifier] = {
        'pre-authorized_code': preAuthorizedCode ?? TypedArrayEncoder.toBase64Url(kms.randomBytes({ length: 32 })),
        tx_code: txCode,
        authorization_server: config.issuerMetadata.credentialIssuer.authorization_servers
          ? authorizationServerUrl
          : undefined,
      }
    }

    // Auth
    if (authorizationCodeFlowConfig) {
      const { requirePresentationDuringIssuance } = authorizationCodeFlowConfig
      let authorizationServerUrl = authorizationCodeFlowConfig.authorizationServerUrl
      const scope = authorizationCodeFlowConfig.scope

      if (requirePresentationDuringIssuance) {
        if (authorizationServerUrl && authorizationServerUrl !== issuerMetadata.credentialIssuer.credential_issuer) {
          throw new CredoError(
            `When 'requirePresentationDuringIssuance' is set, 'authorizationServerUrl' must be undefined or match the credential issuer identifier`
          )
        }

        authorizationServerUrl = issuerMetadata.credentialIssuer.credential_issuer
      }

      const authorizationServerConfig = issuer.authorizationServerConfigs?.find(
        (server) => server.issuer === authorizationServerUrl
      )
      if (authorizationServerConfig?.type === 'chained') {
        authorizationServerUrl = issuerMetadata.credentialIssuer.credential_issuer
      }

      grants.authorization_code = {
        issuer_state:
          // TODO: the issuer_state should not be guessable, so it's best if we generate it and now allow the user to provide it?
          // but same is true for the pre-auth code and users of credo can also provide that value. We can't easily do unique constraint with askat
          authorizationCodeFlowConfig.issuerState ?? TypedArrayEncoder.toBase64Url(kms.randomBytes({ length: 32 })),
        authorization_server: config.issuerMetadata.credentialIssuer.authorization_servers
          ? authorizationServerUrl
          : undefined,
        scope,
      }
    }

    return grants
  }

  public getStaticChainedAuthorizationScopes(options: {
    authorizationServerConfig: {
      issuer: string
      scopesMapping?: Record<string, string[]>
    }
    requestedScopes: string[]
  }): string[] {
    const { authorizationServerConfig, requestedScopes } = options
    const scopesMapping = authorizationServerConfig.scopesMapping
    if (!scopesMapping) {
      throw new CredoError(
        `Issuer does not have a static scope mapping for chained authorization server '${authorizationServerConfig.issuer}'.`
      )
    }

    const missingScope = requestedScopes.find((scope) => !(scope in scopesMapping))
    if (missingScope) {
      throw new CredoError(
        `Issuer does not have a scope mapping for '${missingScope}' for chained authorization server '${authorizationServerConfig.issuer}'.`
      )
    }

    return requestedScopes.flatMap((scope) => scopesMapping[scope])
  }

  private getCredentialConfigurationsForRequest(options: {
    issuerMetadata: OpenId4VciMetadata
    issuanceSession: OpenId4VcIssuanceSessionRecord
    authorization: OpenId4VciCredentialRequestAuthorization
    requestFormat?: CredentialRequestFormatSpecific
    credentialConfigurations?: CredentialConfigurationsSupportedWithFormats
  }): { credentialConfigurationId: string; credentialConfiguration: CredentialConfigurationSupportedWithFormats } {
    const { requestFormat, issuanceSession, issuerMetadata, authorization, credentialConfigurations } = options

    // Check against all credential configurations
    const configurationsMatchingRequest = credentialConfigurations
      ? credentialConfigurations
      : requestFormat
        ? getCredentialConfigurationsMatchingRequestFormat({
            requestFormat,
            issuerMetadata,
          })
        : undefined

    if (!configurationsMatchingRequest) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidCredentialRequest,
        error_description: `Either 'credential_configuration_id' or 'format' needs to be defined'`,
      })
    }

    if (Object.keys(configurationsMatchingRequest).length === 0) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidCredentialRequest,
        error_description: 'Credential request does not match any credential configuration',
      })
    }

    // Limit to offered configurations
    const configurationsMatchingRequestAndOffer = getOfferedCredentials(
      issuanceSession.credentialOfferPayload.credential_configuration_ids,
      configurationsMatchingRequest,
      { ignoreNotFoundIds: true }
    )
    if (Object.keys(configurationsMatchingRequestAndOffer).length === 0) {
      throw new Oauth2ServerErrorResponseError({
        error: Oauth2ErrorCodes.InvalidCredentialRequest,
        error_description: 'Credential request does not match any credential configurations from credential offer',
      })
    }

    // Limit to not-issued and not-deferred configurations
    const deferredCredentialConfigurationIds = issuanceSession.transactions.map((tx) => tx.credentialConfigurationId)
    const configurationsMatchingRequestAndOfferNotIssued = getOfferedCredentials(
      issuanceSession.credentialOfferPayload.credential_configuration_ids.filter(
        (id) => !issuanceSession.issuedCredentials.includes(id) && !deferredCredentialConfigurationIds.includes(id)
      ),
      configurationsMatchingRequestAndOffer,
      { ignoreNotFoundIds: true }
    )
    if (Object.keys(configurationsMatchingRequestAndOfferNotIssued).length === 0) {
      throw new OpenId4VcIssuanceSessionStateError({
        error: Oauth2ErrorCodes.CredentialRequestDenied,
        error_description:
          'Credential request does not match any credential configurations from credential offer that have not been issued yet',
      })
    }

    // For pre-auth we allow all ids from the offer
    if (authorization.accessToken.payload['pre-authorized_code']) {
      // We return the first one that matches all checks. Pre draft 15 it could be multiple entries, but only if you offer
      // multiple credentials of the same type. We need to do checks on this, so we pick the first one
      const [credentialConfigurationId, credentialConfiguration] = Object.entries(
        configurationsMatchingRequestAndOfferNotIssued
      )[0]
      return {
        credentialConfigurationId,
        credentialConfiguration,
      }
    }

    // Limit to scopes from the token
    // We only do this for auth flow, so it's not required to add a scope for every configuration.
    const configurationsMatchingRequestOfferScope = getCredentialConfigurationsSupportedForScopes(
      configurationsMatchingRequestAndOfferNotIssued,
      authorization.accessToken.payload.scope?.split(' ') ?? []
    )
    if (Object.keys(configurationsMatchingRequestOfferScope).length === 0) {
      throw new Oauth2ServerErrorResponseError(
        {
          error: Oauth2ErrorCodes.InsufficientScope,
          error_description:
            'Scope does not grant issuance for any requested credential configurations from credential offer',
        },
        {
          status: 403,
        }
      )
    }

    // We return the first one that matches all checks. Pre draft 15 it could be multiple entries, but only if you offer
    // multiple credentials of the same type. We need to do checks on this, so we pick the first one
    const [credentialConfigurationId, credentialConfiguration] = Object.entries(
      configurationsMatchingRequestOfferScope
    )[0]
    return {
      credentialConfigurationId,
      credentialConfiguration: credentialConfiguration as CredentialConfigurationSupportedWithFormats,
    }
  }

  private async getSignedCredentials(
    agentContext: AgentContext,
    signOptions: OpenId4VciSignCredentials,
    options: {
      issuanceSession: OpenId4VcIssuanceSessionRecord
      credentialConfiguration: OpenId4VciCredentialConfigurationSupportedWithFormats
      expectedLength: number
    }
  ): Promise<{
    credentials: string[] | Record<string, unknown>[]
    format: `${OpenId4VciCredentialFormatProfile}`
  }> {
    const { credentialConfiguration, expectedLength } = options

    // NOTE: we may want to allow a mismatch between this (as there is a match batch length), but for now it needs to match
    if (signOptions.credentials.length !== expectedLength) {
      throw new CredoError(
        `Credential request to credential mapper returned '${signOptions.credentials.length}' to be signed, while '${expectedLength}' holder binding entries were provided. Make sure to return one credential for each holder binding entry`
      )
    }

    const claimFormats: Record<string, ClaimFormat> = {
      [OpenId4VciCredentialFormatProfile.JwtVcJson]: ClaimFormat.JwtVc,
      [OpenId4VciCredentialFormatProfile.JwtVcJsonLd]: ClaimFormat.JwtVc,
      [OpenId4VciCredentialFormatProfile.LdpVc]: ClaimFormat.LdpVc,
      [OpenId4VciCredentialFormatProfile.MsoMdoc]: ClaimFormat.MsoMdoc,
      [OpenId4VciCredentialFormatProfile.SdJwtDc]: ClaimFormat.SdJwtDc,
      // A vc+sd-jwt configuration with a vct is an SD-JWT VC, otherwise a W3C VC secured with SD-JWT
      [OpenId4VciCredentialFormatProfile.SdJwtVc]: credentialConfiguration.vct
        ? ClaimFormat.SdJwtDc
        : ClaimFormat.SdJwtW3cVc,
    }
    const expectedClaimFormat = claimFormats[credentialConfiguration.format]
    if (signOptions.format !== expectedClaimFormat) {
      throw new CredoError(
        `Invalid credential format returned by sign options. Expected '${expectedClaimFormat}', received '${signOptions.format}'.`
      )
    }

    if (signOptions.format === ClaimFormat.JwtVc || signOptions.format === ClaimFormat.LdpVc) {
      for (const { credential } of signOptions.credentials) {
        assertW3cCredentialTypeMatchesConfiguration(credential.type, credentialConfiguration)
      }

      return {
        format: credentialConfiguration.format,
        credentials: (await Promise.all(
          signOptions.credentials.map((credential) =>
            this.signW3cCredential(agentContext, signOptions.format, credential).then((signed) => signed.encoded)
          )
        )) as string[] | Record<string, unknown>[],
      }
    }
    if (signOptions.format === ClaimFormat.SdJwtDc) {
      if (!signOptions.credentials.every((c) => c.payload.vct === credentialConfiguration.vct)) {
        throw new CredoError(
          `One or more vct values of the offered credential(s) do not match the vct of the requested credential. Offered ${Array.from(
            new Set(signOptions.credentials.map((c) => `'${c.payload.vct}'`))
          ).join(', ')} Requested '${credentialConfiguration.vct}'.`
        )
      }

      const sdJwtVcApi = agentContext.dependencyManager.resolve(SdJwtVcApi)
      return {
        format: credentialConfiguration.format,
        credentials: await Promise.all(
          signOptions.credentials.map((credential) =>
            sdJwtVcApi
              .sign({
                ...credential,
                // Set header type based on the oid4vci format
                headerType:
                  credentialConfiguration.format === OpenId4VciCredentialFormatProfile.SdJwtVc
                    ? OpenId4VciCredentialFormatProfile.SdJwtVc
                    : OpenId4VciCredentialFormatProfile.SdJwtDc,
              })
              .then((signed) => signed.compact)
          )
        ),
      }
    }
    if (signOptions.format === ClaimFormat.MsoMdoc) {
      if (!signOptions.credentials.every((c) => c.docType === credentialConfiguration.doctype)) {
        throw new CredoError(
          `One or more doctype values of the offered credential(s) do not match the doctype of the requested credential. Offered ${Array.from(
            new Set(signOptions.credentials.map((c) => `'${c.docType}'`))
          ).join(', ')} Requested '${credentialConfiguration.doctype}'.`
        )
      }

      const mdocApi = agentContext.dependencyManager.resolve(MdocApi)
      return {
        format: OpenId4VciCredentialFormatProfile.MsoMdoc,
        credentials: await Promise.all(
          signOptions.credentials.map((credential) => mdocApi.sign(credential).then((signed) => signed.base64Url))
        ),
      }
    }
    if (signOptions.format === ClaimFormat.SdJwtW3cVc) {
      for (const { credential } of signOptions.credentials) {
        assertW3cCredentialTypeMatchesConfiguration(credential.type, credentialConfiguration)
      }

      return {
        format: credentialConfiguration.format,
        credentials: (await Promise.all(
          signOptions.credentials.map((credential) =>
            this.w3cV2CredentialService
              .signCredential(agentContext, {
                format: ClaimFormat.SdJwtW3cVc,
                ...credential,
              })
              .then((signed) => signed.encoded)
          )
        )) as string[] | Record<string, unknown>[],
      }
    }
    throw new CredoError(`Unsupported credential format ${signOptions.format}`)
  }

  private async signW3cCredential(
    agentContext: AgentContext,
    format: `${ClaimFormat.JwtVc}` | `${ClaimFormat.LdpVc}`,
    options: OpenId4VciSignW3cCredentials['credentials'][number]
  ) {
    if (format === ClaimFormat.JwtVc) {
      const publicJwk = await getPublicJwkFromDid(agentContext, options.verificationMethod)
      return await this.w3cCredentialService.signCredential(agentContext, {
        format: ClaimFormat.JwtVc,
        credential: options.credential,
        verificationMethod: options.verificationMethod,
        alg: publicJwk.signatureAlgorithm,
      })
    }

    // No proofType, so signing picks the suite from the verification method type, as the key type alone is not enough
    return await this.w3cCredentialService.signCredential(agentContext, {
      format: ClaimFormat.LdpVc,
      credential: options.credential,
      verificationMethod: options.verificationMethod,
    })
  }

  // Refresh tokens are only issued bound to a DPoP key, as a wallet is a public client (RFC 9700 §2.2.2)
  private assertRefreshTokensRequireDpop(options: {
    generateRefreshTokens?: boolean
    requireDpop?: OpenId4VcDpopRequirement
  }) {
    const generateRefreshTokens = options.generateRefreshTokens ?? this.openId4VcIssuerConfig.generateRefreshTokens
    const requireDpop = (options.requireDpop ?? this.openId4VcIssuerConfig.dpopRequired) !== false

    if (generateRefreshTokens && !requireDpop) {
      throw new CredoError(
        `Refresh tokens can only be generated when DPoP is required. Either require DPoP, or disable 'generateRefreshTokens'.`
      )
    }
  }
}

function getCredentialResponseEncryptionMetadata(agentContext: AgentContext, issuerRecord: OpenId4VcIssuerRecord) {
  if (!issuerRecord.credentialRequestEncryption) {
    if (issuerRecord.credentialResponseEncryption) {
      agentContext.config.logger.warn(
        `Issuer '${issuerRecord.issuerId}' has 'credentialResponseEncryption' configured without 'credentialRequestEncryption'. Credential response encryption is not advertised, as OID4VCI requires an encrypted credential request when response encryption is used.`
      )
    }
    return undefined
  }

  return {
    alg_values_supported: issuerRecord.credentialResponseEncryption?.algValuesSupported ?? [
      ...supportedResponseEncryptionKeyAgreementAlgorithms,
    ],
    enc_values_supported: issuerRecord.credentialResponseEncryption?.encValuesSupported ?? [
      ...supportedResponseEncryptionContentAlgorithms,
    ],
    encryption_required: issuerRecord.credentialResponseEncryption?.required ?? false,
  }
}

/**
 * The credential request encryption options as the issuer record stores them.
 */
export function toCredentialRequestEncryptionRecord(
  options: OpenId4VciCredentialRequestEncryptionOptions | undefined
): OpenId4VcIssuerRecordCredentialRequestEncryption | undefined {
  if (!options) return undefined

  const keyWithoutKeyId = [...options.keys, ...(options.previousKeys ?? [])].find((key) => !key.hasKeyId)
  if (keyWithoutKeyId) {
    throw new CredoError(
      `Credential request encryption key '${getThumbprintKid(keyWithoutKeyId)}' has no KMS key id. Create it with 'PublicJwk.fromKmsKey'.`
    )
  }

  const [firstKey, ...keys] = options.keys
  return {
    required: options.required,
    keys: [toOpenId4VcIssuerRecordKey(firstKey), ...keys.map(toOpenId4VcIssuerRecordKey)],
    previousKeys: options.previousKeys?.map(toOpenId4VcIssuerRecordKey),
  }
}

function toCredentialRequestEncryptionJwk({ publicJwk }: OpenId4VcIssuerRecordKey) {
  return { ...getPublishedJwk(publicJwk), use: 'enc', alg: 'ECDH-ES' }
}

/**
 * The KMS key for each published `kid` (the JWK thumbprint) a credential request can be encrypted to.
 */
function getCredentialRequestDecryptionKeys(issuerRecord: OpenId4VcIssuerRecord | undefined) {
  const requestEncryption = issuerRecord?.credentialRequestEncryption
  if (!requestEncryption) return undefined

  return Object.fromEntries(
    [...requestEncryption.keys, ...(requestEncryption.previousKeys ?? [])].map(({ publicJwk, keyId, kmsBackend }) => [
      getThumbprintKid(publicJwk),
      { keyId, kmsBackend } satisfies Kms.KmsKeyReference,
    ])
  )
}

function getCredentialRequestEncryptionMetadata(issuerRecord: OpenId4VcIssuerRecord) {
  if (!issuerRecord.credentialRequestEncryption) return undefined

  return {
    jwks: {
      keys: issuerRecord.credentialRequestEncryption.keys.map(toCredentialRequestEncryptionJwk),
    },
    enc_values_supported: [...supportedResponseEncryptionContentAlgorithms],
    encryption_required: issuerRecord.credentialRequestEncryption.required ?? false,
  }
}

/**
 * Issuer metadata to parse (deferred) credential requests with. The library only decrypts with keys
 * from the metadata, so this adds the previous request encryption keys that are not advertised.
 */
export function getCredentialRequestDecryptionMetadata(
  issuerMetadata: OpenId4VciMetadata,
  issuerRecord: OpenId4VcIssuerRecord
): OpenId4VciMetadata {
  const requestEncryption = issuerMetadata.credentialIssuer.credential_request_encryption
  const previousKeys = issuerRecord.credentialRequestEncryption?.previousKeys
  if (!requestEncryption || !previousKeys?.length) return issuerMetadata

  return {
    ...issuerMetadata,
    credentialIssuer: {
      ...issuerMetadata.credentialIssuer,
      credential_request_encryption: {
        ...requestEncryption,
        jwks: {
          ...requestEncryption.jwks,
          keys: [...requestEncryption.jwks.keys, ...previousKeys.map(toCredentialRequestEncryptionJwk)],
        },
      },
    },
  }
}

// Only new keys, as a stored key can only get a backend by rotating it, which isn't worth it for this warning.
async function getOrCreateAccessTokenSignerKey(
  agentContext: AgentContext,
  signer: OpenId4VciAccessTokenSigner = { createKey: { type: { kty: 'OKP', crv: 'Ed25519' } } }
) {
  const kms = agentContext.resolve(Kms.KeyManagementApi)
  if ('createKey' in signer) return kms.createKey(signer.createKey)

  const { publicKey, backend } = await kms.getPublicKey({ keyId: signer.keyId, backend: signer.kmsBackend })
  if (publicKey.kty === 'oct' || Kms.PublicJwk.fromPublicJwk(publicKey).supportedSignatureAlgorithms.length === 0) {
    throw new CredoError(`Key with key id '${signer.keyId}' can't sign access tokens.`)
  }

  return { keyId: signer.keyId, backend, publicJwk: publicKey }
}

function warnMissingIssuerKmsBackends(
  agentContext: AgentContext,
  options: Pick<OpenId4VcIssuerRecord, 'authorizationServerConfigs'>,
  metadataSigner: OpenId4VcJwtIssuer | null | undefined
) {
  Kms.checkKmsKeyReferences(agentContext, [
    ...(options.authorizationServerConfigs ?? []).flatMap((config) =>
      config.type === 'chained' && config.dpop?.keyId
        ? [{ keyId: config.dpop.keyId, backend: config.dpop.kmsBackend }]
        : []
    ),
    ...(metadataSigner?.method === 'x5c'
      ? [{ keyId: metadataSigner.x5c[0].keyId, backend: metadataSigner.x5c[0].kmsBackend }]
      : []),
  ])
}

export function assertCredentialEncryptionConfiguration(
  options: Pick<OpenId4VcIssuerRecord, 'credentialRequestEncryption' | 'credentialResponseEncryption'>
) {
  if (options.credentialResponseEncryption && !options.credentialRequestEncryption) {
    throw new CredoError(
      `'credentialResponseEncryption' requires 'credentialRequestEncryption' to be configured, as OID4VCI requires an encrypted credential request when response encryption is used.`
    )
  }

  const requestEncryptionKeys = [
    ...(options.credentialRequestEncryption?.keys ?? []),
    ...(options.credentialRequestEncryption?.previousKeys ?? []),
  ]

  const keyWithoutBackend = requestEncryptionKeys.find(({ kmsBackend }) => !kmsBackend)
  if (keyWithoutBackend) {
    throw new CredoError(
      `Credential request encryption key '${keyWithoutBackend.keyId}' has no KMS backend. Create it with 'PublicJwk.fromKmsKey'.`
    )
  }

  const duplicateKey = requestEncryptionKeys.find(
    (key, index) => requestEncryptionKeys.findIndex(({ keyId }) => keyId === key.keyId) !== index
  )
  if (duplicateKey) {
    throw new CredoError(
      `Credential request encryption key '${duplicateKey.keyId}' must be unique across 'keys' and 'previousKeys'.`
    )
  }

  const unsupportedKey = requestEncryptionKeys.find(
    ({ publicJwk }) => !Kms.allowedKeyDerivationAlgsForKey(publicJwk).includes('ECDH-ES')
  )
  if (unsupportedKey) {
    throw new CredoError(
      `Credential request encryption key '${unsupportedKey.keyId}' does not support 'ECDH-ES' key agreement.`
    )
  }
}
