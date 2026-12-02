import type {
  AgentContext,
  CanBePromise,
  ClaimFormat,
  Kms,
  MdocSignOptions,
  SdJwtVcSignOptions,
  W3cCredential,
  W3cV2SignCredentialOptions,
} from '@credo-ts/core'
import type { AccessTokenProfileJwtPayload, RequestLike, TokenIntrospectionResponse } from '@openid4vc/oauth2'
import type {
  OpenId4VcVerificationSessionRecord,
  OpenId4VpCreateAuthorizationRequestReturn,
  OpenId4VpVerifiedAuthorizationResponseDcql,
  OpenId4VpVerifiedAuthorizationResponsePresentationExchange,
} from '../openid4vc-verifier'
import type {
  OpenId4VciCredentialConfigurationSupportedWithFormats,
  OpenId4VciCredentialConfigurationsSupportedWithFormats,
  OpenId4VciCredentialIssuerMetadataDisplay,
  OpenId4VciCredentialOfferPayload,
  OpenId4VciCredentialRequest,
  OpenId4VciCredentialRequestFormatSpecific,
  OpenId4VciDeferredCredentialRequest,
  OpenId4VciIssuerInfo,
  OpenId4VciNotificationEvent,
  OpenId4VciParsedCredentialRequest,
  OpenId4VciTxCode,
  OpenId4VcJwtIssuerDid,
  OpenId4VcJwtIssuerX5c,
  VerifiedOpenId4VcCredentialHolderBinding,
} from '../shared'
import type {
  OpenId4VciAuthorizationServerConfig,
  OpenId4VciChainedAuthorizationServerConfig,
  OpenId4VciChainedAuthorizationServerDpopPolicy,
} from '../shared/models/OpenId4VciAuthorizationServerConfig'
import type {
  supportedResponseEncryptionContentAlgorithms,
  supportedResponseEncryptionKeyAgreementAlgorithms,
} from '../shared/utils'
import type { OpenId4VcIssuanceSessionState } from './OpenId4VcIssuanceSessionState'
import {
  OpenId4VcIssuanceSessionRecord,
  type OpenId4VcIssuanceSessionRecordTransaction,
  type OpenId4VcIssuerRecord,
  type OpenId4VcIssuerRecordProps,
} from './repository'

export interface OpenId4VciCredentialRequestAuthorization {
  authorizationServer: string
  accessToken: {
    payload: AccessTokenProfileJwtPayload | TokenIntrospectionResponse
    value: string
  }
}

export type OpenId4VciVersion = 'v1.draft11-14' | 'v1.draft15' | 'v1'

export type OpenId4VcDpopRequirement = boolean | 'atTokenEndpoint'

export interface OpenId4VciPreAuthorizedCodeFlowConfig {
  preAuthorizedCode?: string

  /**
   * The user pin required flag indicates whether the user needs to enter a pin to authorize the transaction.
   */
  txCode?: OpenId4VciTxCode

  // OPTIONAL string that the Wallet can use to identify the Authorization Server to use with this grant
  // type when authorization_servers parameter in the Credential Issuer metadata has multiple entries.
  authorizationServerUrl?: string
}

export interface OpenId4VciAuthorizationCodeFlowConfig {
  /**
   * OPTIONAL. String value created by the Credential Issuer and opaque to the Wallet
   * that is used to bind the subsequent Authorization Request with the Credential Issuer
   * to a context set up during previous steps.
   * If not provided, a value will be generated.
   */
  issuerState?: string

  /**
   * OPTIONAL. String value that the wallet can use to identify the authorization server to use with
   * this grant type when multiple authorization servers have been configured in the Credential Issuer
   * metadata.
   *
   * When using a chained authorization server, this option is mutually exclusive with `requirePresentationDuringIssuance`.
   */
  authorizationServerUrl?: string

  /**
   * Whether presentation using OpenID4VP is required as part of the authorization flow. The presentation
   * request will be created dynamically when the wallet initiates the authorization flow using the
   * `getVerificationSession` callback in the issuer module config.
   *
   * You can dynamically create the verification session based on the provided issuance session, or you
   * can have a more generic implementation based on credential configurations and scopes that are being
   * requested.
   *
   * In case this parameter is set to true, `authorizationServerUrl` MUST be undefined or match the
   * `credential_issuer` value, as only Credo can handle this flow.
   *
   * In case this parameter is set to true, and `getVerificationSession` is
   * not configured on the issuer module an error will be thrown.
   *
   * @default false
   */
  requirePresentationDuringIssuance?: boolean

  /**
   * Optional OAuth 2.0 scope value(s) for authorization code flow.
   *
   * This can be used to align with HAIP requirement that the issuer includes a scope
   * value so the wallet can identify the desired credential type and use it in the
   * authorization request `scope` parameter.
   */
  scope?: string
}

interface OpenId4VciCreateCredentialOfferOptionsBase {
  /**
   * The credential configurations to offer.
   *
   * At least one id must be offered, and all ids must be present in the credential configurations.
   */
  credentialConfigurationIds: string[]

  /**
   * baseUri for the credential offer uri. By default `openid-credential-offer://` will be used
   * if no value is provided. If a value is provided, make sure it contains the scheme as well as `://`.
   */
  baseUri?: string

  /**
   * @default v1
   */
  version?: OpenId4VciVersion
}

export interface OpenId4VciCreateStatelessCredentialOfferOptions extends OpenId4VciCreateCredentialOfferOptionsBase {
  authorizationCodeFlowConfig: Required<Pick<OpenId4VciAuthorizationCodeFlowConfig, 'authorizationServerUrl'>>

  /**
   * For stateless credential offers we need an external authorization server, which also means we need to
   * support `authorization_servers`.
   *
   * NOTE: `v1` credential is compatible with draft 13 credential offer as well. Only the issuer metadata
   * is different, so ensure you configure the issuer metadata in a compatible way based on the provided draft version.
   *
   * @default v1
   */
  version?: 'v1'
}

export interface OpenId4VciCreateCredentialOfferOptions extends OpenId4VciCreateCredentialOfferOptionsBase {
  preAuthorizedCodeFlowConfig?: OpenId4VciPreAuthorizedCodeFlowConfig
  authorizationCodeFlowConfig?: OpenId4VciAuthorizationCodeFlowConfig

  /**
   * Options related to authorization, for both the pre-authorized and authorization_code flows.
   */
  authorization?: {
    /**
     * Whether wallet attestations are required at the PAR, Authorization Challenge and token endpoints.
     *
     * If not provided, the value from the global agent config will be used. If `false`, wallet attestations
     * are not required for this issuance session, even if they are required in the global agent config.
     *
     * NOTE: this only has effect if the Credo authorization server is used. If an external authorization
     * server is used, it's up to the authorization server to require wallet attestations for client authentication.
     */
    requireWalletAttestation?: boolean

    /**
     * Controls when DPoP is required for this issuance session. If not provided, the global config value is used.
     *
     * - `true` requires DPoP in authorization requests and at the token endpoint.
     * - `false` does not require DPoP.
     * - `'atTokenEndpoint'` permits authorization requests without DPoP, but requires it at the token endpoint.
     *
     * NOTE: it's up to the authorization server to enforce DPoP binding. So if an external authorization server
     * is used, and DPoP is required, you should ensure the authorization server enforces DPoP. If DPoP is required
     * but not bound to the access token created by an external authorization server, the issuance will fail when the
     * credential endpoint is called.
     */
    requireDpop?: OpenId4VcDpopRequirement

    /**
     * Whether PKCE is required for the authorization code flow. When required, authorization requests
     * (pushed authorization requests and authorization challenge requests) without a `code_challenge`
     * are rejected. When a client provides a `code_challenge` it is always verified.
     *
     * If not provided, the value from the global agent config will be used. If `false`, PKCE is not required
     * for this issuance session, even if it is required in the global agent config.
     *
     * NOTE: this only has effect if the Credo authorization server is used. If an external authorization
     * server is used, it's up to the authorization server to require PKCE.
     */
    requirePkce?: boolean
  }

  /**
   * Metadata about the issuance, that will be stored in the issuance session record and
   * passed to the credential request to credential mapper. This can be used to e.g. store an
   * user identifier so user data can be fetched in the credential mapper, or the actual credential
   * data.
   */
  issuanceMetadata?: Record<string, unknown>

  /**
   * Whether this issuance session allows to generate refresh tokens. If not provided, the global config value is
   * used. Refresh tokens are bound to the DPoP key of the wallet, so this requires DPoP to be required for the session.
   */
  generateRefreshTokens?: boolean

  /**
   * Expiration time in seconds for the credential offer. This will be used to
   * calculate the expiration time of the issuance session.
   *
   * If not provided, the `statefulCredentialOfferExpirationInSeconds` value from
   * the issuer config will be used.
   */
  expirationInSeconds?: number
}

export interface OpenId4VcUpdateIssuanceSessionWithLockOptions {
  /**
   * The states of the stored session that allow the update.
   */
  allowedStates: OpenId4VcIssuanceSessionState[]

  /**
   * Applies the changes of the request to the stored session. Returns `false`, or throws, if the stored session
   * doesn't allow the change. A thrown error is rethrown as is.
   */
  update: (issuanceSession: OpenId4VcIssuanceSessionRecord) => boolean

  /**
   * Thrown when the session isn't updated. Without it, `undefined` is returned.
   */
  error?: Error
}

export interface OpenId4VciCreateCredentialResponseOptions {
  parsedCredentialRequest: OpenId4VciParsedCredentialRequest
  authorization: OpenId4VciCredentialRequestAuthorization

  /**
   * You can optionally provide a credential request to credential mapper that will be
   * dynamically invoked to return credential data based on the credential request.
   *
   * If not provided, the `credentialRequestToCredentialMapper` from the agent config
   * will be used.
   */
  credentialRequestToCredentialMapper?: OpenId4VciCredentialRequestToCredentialMapper
}

export interface OpenId4VciCreateDeferredCredentialResponseOptions {
  deferredCredentialRequest: OpenId4VciDeferredCredentialRequest
  authorization: OpenId4VciCredentialRequestAuthorization

  /**
   * You can optionally provide a deferred credential request to credential mapper that will be
   * dynamically invoked to return credential data based on the credential request.
   *
   * If not provided, the `deferredCredentialRequestToCredentialMapper` from the agent config
   * will be used.
   */
  deferredCredentialRequestToCredentialMapper?: OpenId4VciDeferredCredentialRequestToCredentialMapper
}

export interface OpenId4VciReceiveNotificationOptions {
  notificationId: string
  event: OpenId4VciNotificationEvent
  eventDescription?: string
}

/**
 * @deprecated use OpenId4VciGetVerificationSession instead.
 */
export type OpenId4VciGetVerificationSessionForIssuanceSessionAuthorization = OpenId4VciGetVerificationSession

/**
 * Callback that is called when a verification session needs to be created to complete
 * authorization of credential issuance.
 */
export type OpenId4VciGetVerificationSession = (options: {
  agentContext: AgentContext

  /**
   * The issuance session that requires the presentation. Changes to this record are not stored.
   */
  issuanceSession: OpenId4VcIssuanceSessionRecord

  /**
   * The credential configurations for which authorization has been requested based on the **scope**
   * values. It doesn't mean the wallet will request all credentials to be issued.
   */
  requestedCredentialConfigurations: OpenId4VciCredentialConfigurationsSupportedWithFormats

  /**
   * The scopes which were requested and are also present in the credential configurations supported
   * that were offered. It will match with the scope values in the `requestedCredentialConfiguration`
   * parameter
   */
  scopes: string[]
}) => Promise<
  OpenId4VpCreateAuthorizationRequestReturn & {
    /**
     * The scopes which will be granted by successfully completing the verification
     * session.
     *
     * @todo do we need more granular support? I.e. every input descriptor can satisfy a
     * different scope?
     */
    scopes: string[]
  }
>

/**
 * The authorization flow that should be used to authorize a dynamic (wallet-initiated) issuance
 * session.
 *
 * - `chained` - authorization is delegated to a chained (internal) authorization server. The
 *   wallet does not interact with the external authorization server directly; Credo bridges the
 *   request. Used at the pushed authorization request and authorization challenge endpoints.
 * - `presentation` - authorization is completed using an OpenID4VP presentation during issuance.
 *   Requires the `getVerificationSession` callback to be configured on the issuer module. Used at
 *   the authorization challenge endpoint.
 * - `external` - authorization has already been completed at an external authorization server, and
 *   the wallet directly calls the credential endpoint with an access token that is not bound to a
 *   credential offer. Used at the credential endpoint.
 */
export type OpenId4VciDynamicIssuanceAuthorizationFlow = 'chained' | 'presentation' | 'external'

interface OpenId4VciDynamicIssuanceSessionOptionsBase {
  /**
   * The id to create the issuance session record with. If not provided, a random id is generated.
   *
   * A dynamic issuance session is created by Credo *after* the `getDynamicIssuanceSession` callback
   * returns, so the callback cannot otherwise know the id of the session it just authorized.
   * Supplying the id here lets an external system reference the session before it exists, for
   * example to record it in its own database as part of handling the same request.
   *
   * Must be unique. Reusing the id of an existing issuance session overwrites that session.
   */
  id?: string

  /**
   * The ids of the credential configurations to bind to this issuance session. All ids must be
   * part of the `credentialConfigurationsSupported` of the issuer.
   */
  credentialConfigurationIds: string[]

  /**
   * The client id of the wallet making the request, if available.
   */
  clientId?: string

  /**
   * Metadata about the issuance, that will be stored in the issuance session record and passed to
   * the credential request to credential mapper.
   */
  issuanceMetadata?: Record<string, unknown>

  /**
   * Expiration time in seconds for the issuance session. If not provided, the
   * `statefulCredentialOfferExpirationInSeconds` value from the issuer config will be used.
   */
  expirationInSeconds?: number

  /**
   * The version of OpenID4VCI used for this issuance session.
   * @default 'v1'
   */
  version?: OpenId4VciVersion
}

/**
 * Options shared by the dynamic issuance flows where Credo's internal authorization server is used
 * (`chained` and `presentation`). For these flows Credo issues the access token, so DPoP/wallet
 * attestation requirements and refresh tokens can be configured.
 */
interface OpenId4VciInternalDynamicIssuanceSessionOptionsBase extends OpenId4VciDynamicIssuanceSessionOptionsBase {
  /**
   * Controls when DPoP is required for this issuance session. If not provided, the global config value is used.
   * Use `'atTokenEndpoint'` to permit authorization requests without DPoP while requiring it at the token endpoint.
   */
  requireDpop?: OpenId4VcDpopRequirement
  /**
   * Whether wallet attestations are required for this issuance session. If not provided, the global config
   * value is used. If `false`, wallet attestations are not required for this issuance session, even if they
   * are required in the global config.
   */
  requireWalletAttestation?: boolean

  /**
   * Whether PKCE is required for this issuance session. If not provided, the global config value is used.
   * If `false`, PKCE is not required for this issuance session, even if it is required in the global config.
   * When a client provides a `code_challenge` it is always verified.
   */
  requirePkce?: boolean

  /**
   * Whether this issuance session allows to generate refresh tokens. If not provided, the global config value is
   * used. Refresh tokens are bound to the DPoP key of the wallet, so this requires DPoP to be required for the session.
   */
  generateRefreshTokens?: boolean
}

/**
 * Options for creating a dynamic (wallet-initiated) issuance session. The available options are
 * typed based on the `authorizationFlow`:
 *
 * - `chained` - authorization is delegated to a chained (internal) authorization server. The
 *   `authorizationServerUrl` selects which chained authorization server to use.
 * - `presentation` - authorization is completed using an OpenID4VP presentation during issuance.
 *   Requires the `getVerificationSession` callback to be configured on the issuer module.
 * - `external` - authorization has already been completed at an external authorization server, so
 *   DPoP/wallet attestation requirements and refresh token generation cannot be configured here
 *   (they are handled by the external authorization server). The session is bound to the access
 *   token by Credo.
 */
export type OpenId4VciDynamicIssuanceSessionOptions =
  | (OpenId4VciInternalDynamicIssuanceSessionOptionsBase & {
      authorizationFlow: 'chained'

      /**
       * The `issuer` url of the chained authorization server to use. Must match the `issuer` of a
       * chained authorization server configured on the issuer.
       */
      authorizationServerUrl: string
    })
  | (OpenId4VciInternalDynamicIssuanceSessionOptionsBase & {
      authorizationFlow: 'presentation'
    })
  | (OpenId4VciDynamicIssuanceSessionOptionsBase & {
      authorizationFlow: 'external'
    })

/**
 * Parsed wallet (client) attestation as available when a dynamic issuance request is received by the
 * internal authorization server.
 *
 * NOTE: at this point the attestation has only been **parsed**, not yet verified. Verification
 * happens after the issuance session has been created.
 */
export interface OpenId4VciDynamicIssuanceWalletAttestation {
  clientAttestationJwt: string
  clientAttestationPopJwt?: string
}

/**
 * Parsed DPoP information as available when a dynamic issuance request is received by the internal
 * authorization server.
 *
 * NOTE: at this point the DPoP proof has only been **parsed**, not yet verified. Verification
 * happens after the issuance session has been created.
 */
export interface OpenId4VciDynamicIssuanceDpop {
  jwt?: string
  jwkThumbprint?: string
}

interface OpenId4VciGetDynamicIssuanceSessionOptionsBase {
  agentContext: AgentContext

  /**
   * The issuer record for which the dynamic issuance is requested.
   */
  issuer: OpenId4VcIssuerRecord

  /**
   * The client id of the wallet making the request, if available.
   */
  clientId?: string

  /**
   * The scopes which were requested and are also present in the credential configurations
   * supported by the issuer. It matches with the scope values in the
   * `requestedCredentialConfigurations` parameter.
   */
  requestedScopes: string[]

  /**
   * The credential configurations for which issuance has been requested based on the **scope**
   * values. It doesn't mean the wallet will request all credentials to be issued.
   */
  requestedCredentialConfigurations: OpenId4VciCredentialConfigurationsSupportedWithFormats
}

/**
 * Callback input for a dynamic issuance request received by the **internal authorization server**
 * (a Pushed Authorization Request or Authorization Challenge request without an `issuer_state`).
 *
 * The `origin` indicates which endpoint received the request:
 *
 * - `pushedAuthorizationRequest` - the pushed authorization request endpoint, which only supports
 *   the `chained` flow.
 * - `authorizationChallengeRequest` - the authorization challenge endpoint, which supports both the
 *   `chained` and `presentation` flows.
 */
export interface OpenId4VciGetDynamicIssuanceSessionAuthorizationOptions
  extends OpenId4VciGetDynamicIssuanceSessionOptionsBase {
  origin: 'pushedAuthorizationRequest' | 'authorizationChallengeRequest'

  /**
   * The authorization flows that are supported at the endpoint that received the request. The
   * returned `authorizationFlow` **must** be one of these, otherwise the request will be rejected.
   */
  supportedAuthorizationFlows: Array<Extract<OpenId4VciDynamicIssuanceAuthorizationFlow, 'chained' | 'presentation'>>

  /**
   * The parsed wallet (client) attestation, if provided in the request. Not yet verified.
   */
  walletAttestation?: OpenId4VciDynamicIssuanceWalletAttestation

  /**
   * The parsed DPoP information, if provided in the request. Not yet verified.
   */
  dpop?: OpenId4VciDynamicIssuanceDpop

  /**
   * The raw request that was received, so the application can extract any additional details it
   * needs (e.g. headers).
   */
  request: RequestLike

  accessTokenPayload?: never
}

/**
 * Callback input for a dynamic issuance request received by the **credential endpoint**, where an
 * access token issued by an external authorization server is present that is not bound to a
 * credential offer.
 *
 * The only supported authorization flow is `external`.
 */
export interface OpenId4VciGetDynamicIssuanceSessionCredentialOptions
  extends OpenId4VciGetDynamicIssuanceSessionOptionsBase {
  origin: 'credentialRequest'

  /**
   * The authorization flows that are supported at the endpoint that received the request. The
   * returned `authorizationFlow` **must** be one of these, otherwise the request will be rejected.
   */
  supportedAuthorizationFlows: Array<Extract<OpenId4VciDynamicIssuanceAuthorizationFlow, 'external'>>

  /**
   * The verified access token payload.
   */
  accessTokenPayload: AccessTokenProfileJwtPayload | TokenIntrospectionResponse

  walletAttestation?: never
  dpop?: never
  request?: never
}

export type OpenId4VciGetDynamicIssuanceSessionOptions =
  | OpenId4VciGetDynamicIssuanceSessionAuthorizationOptions
  | OpenId4VciGetDynamicIssuanceSessionCredentialOptions

/**
 * Callback that is called when a dynamic (wallet-initiated) issuance request is received that is not
 * bound to a credential offer. This happens when:
 *
 * - a Pushed Authorization Request or Authorization Challenge request is received by the internal
 *   authorization server without an `issuer_state` (the `chained` and `presentation` flows), or
 * - the credential endpoint receives an access token that is not bound to a credential offer (no
 *   `issuer_state` or `pre-authorized_code`), issued by an external authorization server (the
 *   `external` flow).
 *
 * This callback is the single decision point for dynamic issuance: returning session options allows
 * the issuance, while throwing an {@link Oauth2ServerErrorResponseError} or returning
 * `undefined`/`null` denies it. A credential configuration can therefore only be issued through a
 * dynamic flow if this callback returns options for it.
 *
 * The input is typed based on the endpoint that received the request (discriminated by `origin`):
 *
 * - `pushedAuthorizationRequest` / `authorizationChallengeRequest` - the internal authorization
 *   server. The parsed (not yet verified) wallet attestation, DPoP and raw request are available.
 * - `credentialRequest` - the credential endpoint. The verified access token payload is available.
 *
 * The returned `authorizationFlow` **must** be one of the `supportedAuthorizationFlows` for the
 * endpoint that received the request, otherwise the request will be rejected. The available return
 * options are typed based on the chosen `authorizationFlow`.
 */
export type OpenId4VciGetDynamicIssuanceSession = (
  options: OpenId4VciGetDynamicIssuanceSessionOptions
) => CanBePromise<OpenId4VciDynamicIssuanceSessionOptions | undefined>

export type OpenId4VciGetChainedAuthorizationRequestParameters = (options: {
  agentContext: AgentContext

  /**
   * The issuance session that is authorized through the chained authorization server. Changes to this record are not
   * stored.
   */
  issuanceSession: OpenId4VcIssuanceSessionRecord

  /**
   * The credential configurations for which authorization has been requested based on the **scope**
   * values. It doesn't mean the wallet will request all credentials to be issued.
   */
  requestedCredentialConfigurations: OpenId4VciCredentialConfigurationsSupportedWithFormats

  /**
   * The configuration of the chained authorization server that is being used with this request.
   */
  chainedAuthorizationServerConfig: OpenId4VciChainedAuthorizationServerConfig
}) => Promise<{
  /**
   * The scopes to request to the chained authorization server. If no scopes are required,
   * an empty array should be returned.
   */
  scopes: string[]

  /**
   * Allowed wallet redirect URIs for this issuance session. If not provided,
   * all redirect Uris are accepted.
   */
  redirectUris?: string[]

  /**
   * Additional properties that will be sent as payload in the authorization request to
   * the chained authorization server.
   *
   * Please note that this additionalPayload will override any existing properties
   * with the same name in the authorization request. Please use it carefully.
   */
  additionalPayload?: Record<string, string>

  /**
   * Whether to use DPoP towards the chained authorization server for this issuance session. If not
   * provided, `dpop.policy` from the chained authorization server config is used.
   */
  dpopPolicy?: OpenId4VciChainedAuthorizationServerDpopPolicy
}>

export interface OpenId4VciCredentialRequestToCredentialMapperOptions {
  agentContext: AgentContext

  /**
   * Authorization associated with the credential request
   */
  authorization: OpenId4VciCredentialRequestAuthorization

  /**
   * If an openid4vp verification was done as part of the authorization flow this parameter will be defined.
   *
   * The contents can be used to populate credential data
   */
  verification?: {
    session: OpenId4VcVerificationSessionRecord
  } & (
    | {
        presentationExchange: OpenId4VpVerifiedAuthorizationResponsePresentationExchange
        dcql?: never
      }
    | {
        dcql: OpenId4VpVerifiedAuthorizationResponseDcql
        presentationExchange?: never
      }
  )

  /**
   * The issuance session associated with the credential request. You can extract the
   * issuance metadata from this record if passed in the offer creation method. Changes to this record are not stored.
   */
  issuanceSession: OpenId4VcIssuanceSessionRecord

  /**
   * The credential request received from the wallet
   */
  credentialRequest: OpenId4VciCredentialRequest

  /**
   * Contains format specific credential request data. This will only be
   * defined if a credential was requested using the `format` syntax
   */
  credentialRequestFormat?: OpenId4VciCredentialRequestFormatSpecific

  /**
   * The offer associated with the credential request
   */
  credentialOffer: OpenId4VciCredentialOfferPayload

  /**
   * Verified key binding material entries that should be included in the credential(s)
   * A separate credential should be returned for each holder binding entry.
   *
   * All keys and dids have a verified proof, or in the case a key attestation is provided
   * are attested by a key attestation. Ensure the issuer of the key attestation is trusted.
   */
  holderBinding: VerifiedOpenId4VcCredentialHolderBinding

  /**
   * The credential configurations supported entry from the issuer metadata
   * that was offered and matches the incoming request.
   *
   * If multiple offered configuration match the request (which is possible pre-draft 15)
   * the first configuration that has not been issued yet will be passed.
   */
  credentialConfiguration: OpenId4VciCredentialConfigurationSupportedWithFormats

  /**
   * The ids of the credential configuration that was offered and matches the request.
   */
  credentialConfigurationId: string
}

export type OpenId4VciCredentialRequestToCredentialMapper = (
  options: OpenId4VciCredentialRequestToCredentialMapperOptions
) => CanBePromise<OpenId4VciSignCredentials | OpenId4VciDeferredCredentials>

export interface OpenId4VciDeferredCredentialRequestToCredentialMapperOptions {
  agentContext: AgentContext

  /**
   * Authorization associated with the credential request
   */
  authorization: OpenId4VciCredentialRequestAuthorization

  /**
   * The issuance session associated with the credential request. You can extract the
   * issuance metadata from this record if passed in the offer creation method. Changes to this record are not stored.
   */
  issuanceSession: OpenId4VcIssuanceSessionRecord

  /**
   * The transaction associated with this request.
   */
  transaction: OpenId4VcIssuanceSessionRecordTransaction

  /**
   * The deferred credential request received from the wallet
   */
  deferredCredentialRequest: OpenId4VciDeferredCredentialRequest
}

export type OpenId4VciDeferredCredentialRequestToCredentialMapper = (
  options: OpenId4VciDeferredCredentialRequestToCredentialMapperOptions
) => CanBePromise<OpenId4VciSignCredentials | OpenId4VciDeferredCredentials>

export type OpenId4VciSignCredentials =
  | OpenId4VciSignSdJwtCredentials
  | OpenId4VciSignW3cCredentials
  | OpenId4VciSignW3cV2Credentials
  | OpenId4VciSignMdocCredentials

export interface OpenId4VciSignSdJwtCredentials {
  type: 'credentials'
  format: ClaimFormat.SdJwtDc | `${ClaimFormat.SdJwtDc}`
  credentials: SdJwtVcSignOptions[]
}

export interface OpenId4VciSignMdocCredentials {
  type: 'credentials'
  format: ClaimFormat.MsoMdoc | `${ClaimFormat.MsoMdoc}`
  credentials: MdocSignOptions[]
}

export interface OpenId4VciSignW3cCredentials {
  type: 'credentials'
  format: ClaimFormat.JwtVc | `${ClaimFormat.JwtVc}` | ClaimFormat.LdpVc | `${ClaimFormat.LdpVc}`
  credentials: Array<{
    verificationMethod: string
    credential: W3cCredential
  }>
}

export interface OpenId4VciSignW3cV2Credentials {
  type: 'credentials'
  format: ClaimFormat.SdJwtW3cVc | `${ClaimFormat.SdJwtW3cVc}`
  credentials: Omit<W3cV2SignCredentialOptions<ClaimFormat.SdJwtW3cVc>, 'format'>[]
}

export type OpenId4VciDeferredCredentials = {
  type: 'deferral'
  transactionId: string

  /**
   * The interval in seconds that the wallet should wait before trying to check the status of the issuance again.
   */
  interval: number
}

export interface OpenId4VciBatchCredentialIssuanceOptions {
  /**
   * The maximum batch size
   */
  batchSize: number
}

export interface OpenId4VciCredentialResponseEncryptionOptions {
  required?: boolean

  algValuesSupported?: [
    (typeof supportedResponseEncryptionKeyAgreementAlgorithms)[number],
    ...(typeof supportedResponseEncryptionKeyAgreementAlgorithms)[number][],
  ]

  encValuesSupported?: [
    (typeof supportedResponseEncryptionContentAlgorithms)[number],
    ...(typeof supportedResponseEncryptionContentAlgorithms)[number][],
  ]
}

export interface OpenId4VciCredentialRequestEncryptionOptions {
  required?: boolean

  /**
   * The keys to advertise, each from `PublicJwk.fromKmsKey`. The metadata publishes the JWK thumbprint as `kid`.
   */
  keys: [Kms.PublicJwk, ...Kms.PublicJwk[]]

  /**
   * Keys that are no longer advertised but still decrypt credential requests, so issuance sessions that
   * started before a key was rotated out can still finish.
   */
  previousKeys?: Kms.PublicJwk[]
}

export type OpenId4VciAccessTokenSigner =
  | Kms.PublicJwk
  | Kms.KmsKeyReference
  | {
      createKey: Kms.WithCreateKeyBackend<
        Kms.KmsCreateKeyOptions<
          Kms.KmsCreateKeyTypeEc | (Kms.KmsCreateKeyTypeOkp & { crv: 'Ed25519' }) | Kms.KmsCreateKeyTypeRsa
        >
      >
    }

export type OpenId4VciCreateIssuerOptions = {
  /**
   * Id of the issuer, not the id of the issuer record. Will be exposed publicly
   */
  issuerId?: string

  /**
   * The key that signs access tokens: a key in the KMS, or `createKey` options to create one.
   *
   * @default `{ createKey: { type: { kty: 'OKP', crv: 'Ed25519' } } }`
   */
  accessTokenSigner?: OpenId4VciAccessTokenSigner

  display?: OpenId4VciCredentialIssuerMetadataDisplay[]

  /**
   * Issuer attestations published as `issuer_info` in the credential issuer metadata.
   */
  issuerInfo?: OpenId4VciIssuerInfo
  authorizationServerConfigs?: OpenId4VciAuthorizationServerConfig[]

  /**
   * The DPoP signing algorithms supported by this issuer.
   * If not provided, `dpopSigningAlgValuesSupported` from the issuer module config is used, or else all
   * signature algorithms supported by the agent's KMS.
   */
  dpopSigningAlgValuesSupported?: [Kms.KnownJwaSignatureAlgorithm, ...Kms.KnownJwaSignatureAlgorithm[]]
  clientAttestationSigningAlgValuesSupported?: [Kms.KnownJwaSignatureAlgorithm, ...Kms.KnownJwaSignatureAlgorithm[]]
  clientAttestationPopSigningAlgValuesSupported?: [Kms.KnownJwaSignatureAlgorithm, ...Kms.KnownJwaSignatureAlgorithm[]]

  credentialConfigurationsSupported: OpenId4VciCredentialConfigurationsSupportedWithFormats

  /**
   * Indicate support for batch issuance of credentials
   */
  batchCredentialIssuance?: OpenId4VciBatchCredentialIssuanceOptions

  credentialResponseEncryption?: OpenId4VciCredentialResponseEncryptionOptions

  credentialRequestEncryption?: OpenId4VciCredentialRequestEncryptionOptions

  /**
   * When provided, allows wallets to fetch signed metadata.
   *
   * Currently the metadata is signed when the issuer metadata is created or updated, but
   * it won't be updated for each wallet that resolves the metadata. This also mean that no exp
   * is added to the signed metadata.
   *
   * A `jwk` signer is not supported, as wallets can't establish trust in it.
   */
  metadataSigner?: OpenId4VcJwtIssuerDid | OpenId4VcJwtIssuerX5c
}

export interface OpenId4VcUpdateIssuerOptions {
  /**
   * Configures signing of the issuer metadata, allowing wallets to fetch signed metadata.
   *
   * - When omitted, the previously configured signer (if any) is kept. The signed metadata is
   *   always re-signed, so it stays in sync with the updated issuer metadata.
   * - When `null`, a previously configured signer is removed and the metadata is no longer signed.
   * - When a signer is provided, signed metadata is enabled, or the previously configured signer
   *   is replaced.
   *
   * See {@link OpenId4VciCreateIssuerOptions.metadataSigner} for the signing behaviour.
   */
  metadataSigner?: OpenId4VcJwtIssuerDid | OpenId4VcJwtIssuerX5c | null
}

export type OpenId4VcUpdateIssuerRecordOptions = Pick<
  OpenId4VcIssuerRecordProps,
  | 'issuerId'
  | 'display'
  | 'issuerInfo'
  | 'dpopSigningAlgValuesSupported'
  | 'clientAttestationSigningAlgValuesSupported'
  | 'clientAttestationPopSigningAlgValuesSupported'
  | 'credentialConfigurationsSupported'
  | 'batchCredentialIssuance'
  | 'credentialResponseEncryption'
  | 'authorizationServerConfigs'
> &
  Pick<OpenId4VciCreateIssuerOptions, 'credentialRequestEncryption'> &
  OpenId4VcUpdateIssuerOptions
