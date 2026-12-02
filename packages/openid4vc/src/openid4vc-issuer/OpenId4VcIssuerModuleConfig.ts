import type { Kms } from '@credo-ts/core'
import type { Express } from 'express'
import type {
  OpenId4VcDpopRequirement,
  OpenId4VciCredentialRequestToCredentialMapper,
  OpenId4VciDeferredCredentialRequestToCredentialMapper,
  OpenId4VciGetChainedAuthorizationRequestParameters,
  OpenId4VciGetDynamicIssuanceSession,
  OpenId4VciGetVerificationSession,
} from './OpenId4VcIssuerServiceOptions'

const DEFAULT_C_NONCE_EXPIRES_IN = 1 * 60 // 1 minute
const DEFAULT_AUTHORIZATION_CODE_EXPIRES_IN = 1 * 60 // 1 minute
const DEFAULT_TOKEN_EXPIRES_IN = 3 * 60 // 3 minutes
const DEFAULT_REFRESH_TOKEN_EXPIRES_IN = 90 * 24 * 60 * 60 // 90 days
const DEFAULT_DEFERRAL_INTERVAL_GRACE_PERIOD = 7 * 24 * 60 * 60 // 7 days
const DEFAULT_STATEFUL_CREDENTIAL_OFFER_EXPIRES_IN = 3 * 60 // 3 minutes
const DEFAULT_REQUEST_URI_EXPIRES_IN = 1 * 60 // 1 minute
const DEFAULT_TX_CODE_MAX_ATTEMPTS = 5

export interface InternalOpenId4VcIssuerModuleConfigOptions {
  /**
   * Base url at which the issuer endpoints will be hosted. All endpoints will be exposed with
   * this path as prefix.
   */
  baseUrl: string

  /**
   * Express app on which the openid4vci endpoints will be registered.
   */
  app: Express

  /**
   * The time after which a cNonce will expire.
   *
   * @default 60 (1 minute)
   */
  cNonceExpiresInSeconds?: number

  /**
   * The time after which a stateful credential offer not bound to a subject expires. Once the offer has been bound
   * to a subject the access token expiration takes effect. This is to prevent long-lived `pre-authorized_code` and
   * `issuer_state` values.
   *
   * @default 180 (3 minutes)
   */
  statefulCredentialOfferExpirationInSeconds?: number

  /**
   * For how long should the issuance session be kept alive after the deferral interval
   * has passed. This is to allow for allow some time for the holder to recheck whether
   * the credential is ready or not.
   *
   * @default 604800 (7 days)
   */
  deferralIntervalGracePeriodInSeconds?: number

  /**
   * The time after which an authorization code will expire.
   *
   * @default 60 (1 minute)
   */
  authorizationCodeExpiresInSeconds?: number

  /**
   * The time after which an access token will expire.
   *
   * @default 180 (3 minutes)
   */
  accessTokenExpiresInSeconds?: number

  /**
   * The time after which a refresh token will expire.
   *
   * @default 7776000 (90 days)
   */
  refreshTokenExpiresInSeconds?: number

  /**
   * Whether refresh tokens are generated for all issuance sessions. Refresh tokens are bound to the DPoP key of
   * the wallet, so this can't be enabled when DPoP isn't required (`dpopRequired`, or `requireDpop` for the
   * session). Creating an issuance session with that combination throws an error.
   *
   * This value can be overridden per issuance session when creating a credential offer (`generateRefreshTokens`)
   * or in the `getDynamicIssuanceSession` callback (`generateRefreshTokens`).
   *
   * @default false
   */
  generateRefreshTokens?: boolean

  /**
   * Whether the issuer has a notification endpoint, where wallets report whether they accepted or deleted the
   * issued credentials. Disable it if you e.g. delete issuance sessions once issuance is done, as notifications for a
   * deleted session fail. When disabled, credential responses don't include a `notification_id`.
   *
   * @default true
   */
  enableNotificationEndpoint?: boolean

  /**
   * The time after which a pushed authorization request URI will expire.
   *
   * @default 60 (1 minute)
   */
  requestUriExpiresInSeconds?: number

  /**
   * Controls when DPoP is required for all issuance sessions.
   *
   * - `true` requires DPoP in authorization requests and at the token endpoint.
   * - `false` does not require DPoP. A supplied proof is still validated and binds later requests to its key.
   * - `'atTokenEndpoint'` permits authorization requests without DPoP, but requires it at the token endpoint.
   *
   * This value can be overridden per issuance session when creating a credential offer (`authorization.requireDpop`)
   * or in the `getDynamicIssuanceSession` callback (`requireDpop`).
   *
   * @default 'atTokenEndpoint'
   */
  dpopRequired?: OpenId4VcDpopRequirement

  /**
   * The DPoP signing algorithms supported by all issuers. Can be overridden per issuer with
   * `dpopSigningAlgValuesSupported` on the issuer record.
   *
   * If not provided, all signature algorithms supported by the agent's KMS are used.
   */
  dpopSigningAlgValuesSupported?: [Kms.KnownJwaSignatureAlgorithm, ...Kms.KnownJwaSignatureAlgorithm[]]

  /**
   * Whether PKCE is required for authorization requests (pushed authorization requests and authorization
   * challenge requests). When enabled, authorization requests without a `code_challenge` are rejected. When
   * a client provides a `code_challenge` it is always verified at the token endpoint, regardless of this option.
   *
   * This value can be overridden per issuance session when creating a credential offer (`authorization.requirePkce`)
   * or in the `getDynamicIssuanceSession` callback (`requirePkce`).
   *
   * Only the `S256` code challenge method is supported.
   *
   * @default true
   */
  pkceRequired?: boolean

  /**
   * Invalid `tx_code` attempts before the issuance session moves to `Error`, enforced across concurrent
   * requests only with storage that supports locking (e.g. Postgres).
   *
   * @default 5
   */
  txCodeMaxAttempts?: number

  /**
   * Whether wallet attestations are required for all issuance sessions. If wallet attestations are not required
   * but used by a client in the first request to credo, wallet attestations will be required going forward.
   *
   * This value can be overridden per issuance session when creating a credential offer
   * (`authorization.requireWalletAttestation`) or in the `getDynamicIssuanceSession` callback
   * (`requireWalletAttestation`).
   *
   * @default false
   */
  walletAttestationsRequired?: boolean

  /**
   * Whether to ignore wallet attestations that a client provides when they are not required for the issuance
   * session. By default a provided wallet attestation is always verified, and the request is rejected if it
   * is invalid. When enabled, a wallet attestation that is not required is not verified, and it won't
   * become required for the rest of the issuance session.
   *
   * @default false
   */
  ignoreWalletAttestationsWhenNotRequired?: boolean

  /**
   * Whether a Client Attestation PoP `challenge` is required when a client authenticates using a client
   * attestation, as defined in draft 09 of OAuth 2.0 Attestation-Based Client Authentication.
   *
   * When enabled, the authorization server metadata advertises a `challenge_endpoint`, and client
   * attestation pop JWTs must include a valid `challenge` obtained from that endpoint (per §6.1, offering
   * a challenge endpoint makes the challenge mandatory). When disabled the challenge endpoint is not
   * advertised and no challenge is enforced.
   *
   * @default false
   */
  clientAttestationPopChallengeRequired?: boolean

  /**
   * Whether to allow dynamic issuance sessions based on a credential request.
   *
   * This only works with **external authorization servers** which issue access tokens without
   * a `pre-authorized_code` or `issuer_state` parameter.
   *
   * For full control including support for presentation during issuance and chained authorization
   * it is recommended to use the `getDynamicIssuanceSession` callback instead.
   *
   * @default false
   *
   * @deprecated
   */
  allowDynamicIssuanceSessions?: boolean

  /**
   * A function mapping a credential request to the credential to be issued.
   *
   * When multiple credentials are returned it is recommended to use different or approximate issuance and expiration
   * times to prevent correlation based on the specific time
   *
   * It can also run for a request that is rejected afterwards, such as one of two concurrent requests for the same
   * credential, so its side effects can happen for a credential that isn't issued.
   */
  credentialRequestToCredentialMapper: OpenId4VciCredentialRequestToCredentialMapper

  /**
   * A function mapping a deferred credential request to the credential to be issued.
   *
   * When multiple credentials are returned it is recommended to use different or approximate issuance and expiration
   * times to prevent correlation based on the specific time
   *
   * It can also run for a request that is rejected afterwards, such as one of two concurrent requests for the same
   * transaction, so its side effects can happen for a credential that isn't issued.
   */
  deferredCredentialRequestToCredentialMapper?: OpenId4VciDeferredCredentialRequestToCredentialMapper

  /**
   * @deprecated use `getVerificationSession` instead.
   */
  getVerificationSessionForIssuanceSessionAuthorization?: OpenId4VciGetVerificationSession

  /**
   * Callback to get a verification session that needs to be fulfilled for the authorization of
   * of a credential issuance session. Once the verification session has been completed the user can
   * retrieve an authorization code and access token and retrieve the credential(s).
   *
   * Required if presentation during issuance flow is used
   */
  getVerificationSession?: OpenId4VciGetVerificationSession

  /**
   * Callback to get additional details for the chained authorization server flow.
   * This will be called when a credential offer request is configured to use a chained
   * authorization server, but the scopesMapping configuration is not defined.
   *
   * Required if chained authorization server flow is used without a static scopes mapping configuration.
   */
  getChainedAuthorizationRequestParameters?: OpenId4VciGetChainedAuthorizationRequestParameters

  /**
   * Callback to get the issuance session options for a dynamic (wallet-initiated) issuance request
   * that is not bound to a credential offer. This will be called when:
   *
   * - a Pushed Authorization Request or Authorization Challenge request is received by the internal
   *   authorization server without an `issuer_state` (the `chained` and `presentation` flows), or
   * - the credential endpoint receives an access token issued by an external authorization server
   *   that is not bound to a credential offer (the `external` flow).
   *
   * This callback is the single decision point for dynamic issuance and acts as the
   * application-level abuse-prevention gate: returning session options allows the issuance, while
   * throwing an `Oauth2ServerErrorResponseError` or returning `undefined`/`null` denies it.
   *
   * Required to support dynamic issuance for the chained authorization server, presentation during
   * issuance, or external authorization server flow.
   */
  getDynamicIssuanceSession?: OpenId4VciGetDynamicIssuanceSession

  /**
   * Custom the paths used for endpoints
   */
  endpoints?: {
    /**
     * @default /nonce
     */
    nonce?: string

    /**
     * @default /challenge
     */
    authorizationChallenge?: string

    /**
     * @default /client-attestation-challenge
     */
    clientAttestationChallenge?: string

    /**
     * @default /offers
     */
    credentialOffer?: string

    /**
     * @default /credential
     */
    credential?: string

    /**
     * @default /deferred-credential
     */
    deferredCredential?: string

    /**
     * @default /notification
     */
    notification?: string

    /**
     * @default /token
     */
    accessToken?: string

    /**
     * @default /par
     */
    pushedAuthorizationRequest?: string

    /**
     * @default /authorize
     */
    authorization?: string

    /**
     * @default /redirect
     */
    redirect?: string

    /**
     * @default /jwks
     */
    jwks: string
  }
}

export class OpenId4VcIssuerModuleConfig {
  private options: InternalOpenId4VcIssuerModuleConfigOptions

  /**
   * Callback to get a verification session that needs to be fulfilled for the authorization of
   * of a credential issuance session. Once the verification session has been completed the user can
   * retrieve an authorization code and access token and retrieve the credential(s).
   *
   * Required if presentation during issuance flow is used
   */
  public getVerificationSession?: OpenId4VciGetVerificationSession

  /**
   * Callback to get additional details for the chained authorization server flow.
   * This will be called when a credential offer request is configured to use a chained
   * authorization server. If not defined, `scopesMapping` and `redirectUris` from
   * the authorization server configuration will be used.
   *
   * Required if chained authorization server flow is used without a static scopes mapping configuration.
   */
  public getChainedAuthorizationRequestParameters?: OpenId4VciGetChainedAuthorizationRequestParameters

  /**
   * Callback to get the issuance session options for a dynamic (wallet-initiated) issuance request.
   * This is the single decision point and abuse-prevention gate for dynamic issuance.
   *
   * Required to support dynamic issuance for the chained authorization server, presentation during
   * issuance, or external authorization server flow.
   */
  public getDynamicIssuanceSession?: OpenId4VciGetDynamicIssuanceSession

  public constructor(options: InternalOpenId4VcIssuerModuleConfigOptions) {
    this.options = options
    this.getVerificationSession =
      options.getVerificationSession ?? options.getVerificationSessionForIssuanceSessionAuthorization
    this.getChainedAuthorizationRequestParameters = options.getChainedAuthorizationRequestParameters
    this.getDynamicIssuanceSession = options.getDynamicIssuanceSession
  }

  public get app() {
    return this.options.app
  }

  public get baseUrl() {
    return this.options.baseUrl
  }

  /**
   * A function mapping a credential request to the credential to be issued.
   */
  public get credentialRequestToCredentialMapper() {
    return this.options.credentialRequestToCredentialMapper
  }

  /**
   * A function mapping a credential request to the credential to be issued.
   */
  public get deferredCredentialRequestToCredentialMapper() {
    return this.options.deferredCredentialRequestToCredentialMapper
  }

  /**
   * The time after which a cNone will expire.
   *
   * @default 60 (1 minute)
   */
  public get cNonceExpiresInSeconds(): number {
    return this.options.cNonceExpiresInSeconds ?? DEFAULT_C_NONCE_EXPIRES_IN
  }

  /**
   * The time after which a stateful credential offer not bound to a subject expires. Once the offer has been bound
   * to a subject the access token expiration takes effect. This is to prevent long-lived `pre-authorized_code` and
   * `issuer_state` values.
   *
   * @default 360 (5 minutes)
   */
  public get statefulCredentialOfferExpirationInSeconds(): number {
    return this.options.statefulCredentialOfferExpirationInSeconds ?? DEFAULT_STATEFUL_CREDENTIAL_OFFER_EXPIRES_IN
  }

  /**
   * For how long should the issuance session be kept alive after the deferral interval
   * has passed. This is to allow for allow some time for the holder to recheck whether
   * the credential is ready or not.
   *
   * @default 604800 (7 days)
   */
  public get deferralIntervalGracePeriodInSeconds(): number {
    return this.options.deferralIntervalGracePeriodInSeconds ?? DEFAULT_DEFERRAL_INTERVAL_GRACE_PERIOD
  }

  /**
   * The time after which a cNonce will expire.
   *
   * @default 60 (1 minute)
   */
  public get authorizationCodeExpiresInSeconds(): number {
    return this.options.authorizationCodeExpiresInSeconds ?? DEFAULT_AUTHORIZATION_CODE_EXPIRES_IN
  }

  /**
   * The time after which an access token will expire.
   *
   * @default 180 (3 minutes)
   */
  public get accessTokenExpiresInSeconds(): number {
    return this.options.accessTokenExpiresInSeconds ?? DEFAULT_TOKEN_EXPIRES_IN
  }

  /**
   * The time after which a refresh token will expire.
   *
   * @default 7776000 (90 days)
   */
  public get refreshTokenExpiresInSeconds(): number {
    return this.options.refreshTokenExpiresInSeconds ?? DEFAULT_REFRESH_TOKEN_EXPIRES_IN
  }

  /**
   * Whether refresh tokens are generated for all issuance sessions. Refresh tokens are bound to the DPoP key of
   * the wallet, so this can't be enabled when DPoP isn't required (`dpopRequired`, or `requireDpop` for the
   * session). Creating an issuance session with that combination throws an error.
   *
   * This value can be overridden per issuance session when creating a credential offer (`generateRefreshTokens`)
   * or in the `getDynamicIssuanceSession` callback (`generateRefreshTokens`).
   *
   * @default false
   */
  public get generateRefreshTokens(): boolean {
    return this.options.generateRefreshTokens ?? false
  }

  /**
   * Whether the issuer has a notification endpoint, where wallets report whether they accepted or deleted the
   * issued credentials. Disable it if you delete issuance sessions once issuance is done, as notifications for a
   * deleted session fail. When disabled, credential responses don't include a `notification_id`.
   *
   * @default true
   */
  public get enableNotificationEndpoint(): boolean {
    return this.options.enableNotificationEndpoint ?? true
  }

  /**
   * The time after which a pushed authorization request URI will expire.
   *
   * @default 60 (1 minute)
   */
  public get requestUriExpiresInSeconds(): number {
    return this.options.requestUriExpiresInSeconds ?? DEFAULT_REQUEST_URI_EXPIRES_IN
  }

  /**
   * Controls when DPoP is required for all issuance sessions.
   *
   * @default 'atTokenEndpoint'
   */
  public get dpopRequired(): OpenId4VcDpopRequirement {
    return this.options.dpopRequired ?? 'atTokenEndpoint'
  }

  /**
   * The DPoP signing algorithms supported by all issuers. Can be overridden per issuer with
   * `dpopSigningAlgValuesSupported` on the issuer record.
   *
   * If not provided, all signature algorithms supported by the agent's KMS are used.
   */
  public get dpopSigningAlgValuesSupported() {
    return this.options.dpopSigningAlgValuesSupported
  }

  /**
   * Whether PKCE is required for authorization requests. When a client provides
   * a `code_challenge` it is always verified, regardless of this option.
   *
   * @default true
   */
  public get pkceRequired(): boolean {
    return this.options.pkceRequired ?? true
  }

  /**
   * The number of invalid `tx_code` values a wallet can send for an issuance session.
   *
   * @default 5
   */
  public get txCodeMaxAttempts(): number {
    return this.options.txCodeMaxAttempts ?? DEFAULT_TX_CODE_MAX_ATTEMPTS
  }

  /**
   * Whether wallet attestations are required for all issuance sessions. If wallet attestations are not required
   * but used by a client in the first request to credo, wallet attestations will be required going forward.
   *
   * This value can be overridden per issuance session when creating a credential offer
   * (`authorization.requireWalletAttestation`) or in the `getDynamicIssuanceSession` callback
   * (`requireWalletAttestation`).
   *
   * @default false
   */
  public get walletAttestationsRequired(): boolean {
    return this.options.walletAttestationsRequired ?? false
  }

  /**
   * Whether to ignore wallet attestations that a client provides when they are not required for the issuance
   * session.
   *
   * @default false
   */
  public get ignoreWalletAttestationsWhenNotRequired(): boolean {
    return this.options.ignoreWalletAttestationsWhenNotRequired ?? false
  }

  /**
   * Whether a Client Attestation PoP `challenge` is required when a client authenticates using a client
   * attestation (draft 09 of OAuth 2.0 Attestation-Based Client Authentication).
   *
   * @default false
   */
  public get clientAttestationPopChallengeRequired(): boolean {
    return this.options.clientAttestationPopChallengeRequired ?? false
  }

  /**
   * Whether to allow dynamic issuance sessions based on a credential request.
   *
   * This requires an external authorization server which issues access tokens without
   * a `pre-authorized_code` or `issuer_state` parameter.
   *
   * Credo only supports stateful credential offer sessions (pre-auth or presentation during issuance)
   *
   * @default false
   *
   * @deprecated
   */
  public get allowDynamicIssuanceSessions(): boolean {
    return this.options.allowDynamicIssuanceSessions ?? false
  }

  /**
   * @default /nonce
   */
  public get nonceEndpointPath(): string {
    return this.options.endpoints?.nonce ?? '/nonce'
  }

  /**
   * @default /par
   */
  public get pushedAuthorizationRequestEndpoint(): string {
    return this.options.endpoints?.pushedAuthorizationRequest ?? '/par'
  }

  /**
   * @default /authorize
   */
  public get authorizationEndpoint(): string {
    return this.options.endpoints?.authorization ?? '/authorize'
  }

  /**
   * @default /redirect
   */
  public get redirectEndpoint(): string {
    return this.options.endpoints?.redirect ?? '/redirect'
  }

  /**
   * @default /challenge
   */
  public get authorizationChallengeEndpointPath(): string {
    return this.options.endpoints?.authorizationChallenge ?? '/challenge'
  }

  /**
   * @default /client-attestation-challenge
   */
  public get clientAttestationChallengeEndpointPath(): string {
    return this.options.endpoints?.clientAttestationChallenge ?? '/client-attestation-challenge'
  }

  /**
   * @default /offers
   */
  public get credentialOfferEndpointPath(): string {
    return this.options.endpoints?.credentialOffer ?? '/offers'
  }

  /**
   * @default /credential
   */
  public get credentialEndpointPath(): string {
    return this.options.endpoints?.credential ?? '/credential'
  }

  /**
   * @default /deferred-credential
   */
  public get deferredCredentialEndpointPath(): string {
    return this.options.endpoints?.deferredCredential ?? '/deferred-credential'
  }

  /**
   * @default /notification
   */
  public get notificationEndpointPath(): string {
    return this.options.endpoints?.notification ?? '/notification'
  }

  /**
   * @default /token
   */
  public get accessTokenEndpointPath(): string {
    return this.options.endpoints?.accessToken ?? '/token'
  }

  /**
   * @default /jwks
   */
  public get jwksEndpointPath(): string {
    return this.options.endpoints?.jwks ?? '/jwks'
  }

  /**
   * @deprecated use `getVerificationSession` instead.
   */
  public get getVerificationSessionForIssuanceSessionAuthorization() {
    return this.getVerificationSession
  }

  /**
   * @deprecated use `getVerificationSession` instead.
   */
  public set getVerificationSessionForIssuanceSessionAuthorization(value:
    | OpenId4VciGetVerificationSession
    | undefined,) {
    this.getVerificationSession = value
  }
}
