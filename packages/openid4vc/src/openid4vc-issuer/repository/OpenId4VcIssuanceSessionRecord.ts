import type { RecordTags, TagsBase } from '@credo-ts/core'
import {
  BaseRecord,
  CredoError,
  createRecordEncodingSchema,
  isJsonObject,
  Kms,
  utils,
  zIsoDate,
  zTypedObject,
  zWithUpgrade,
} from '@credo-ts/core'
import { type AccessTokenResponse, type AuthorizationServerMetadata, PkceCodeChallengeMethod } from '@openid4vc/oauth2'
import { z } from 'zod'
import type {
  OpenId4VciCredentialOfferPayload,
  OpenId4VciNotificationEvent,
  VerifiedOpenId4VcCredentialHolderBinding,
} from '../../shared'
import { OpenId4VcIssuanceSessionState } from '../OpenId4VcIssuanceSessionState'
import type { OpenId4VcDpopRequirement, OpenId4VciVersion } from '../OpenId4VcIssuerServiceOptions'

export type OpenId4VcIssuanceSessionRecordTags = RecordTags<OpenId4VcIssuanceSessionRecord>

export interface OpenId4VcIssuanceSessionDpop {
  /**
   * Controls when DPoP is required for the issuance session.
   */
  required: OpenId4VcDpopRequirement
  /**
   * JWK thumbprint of the dpop key. This is mostly used when a dpop key is bound
   * to the issuance session before the access token is created (which contains the dpop key)
   */
  dpopJkt?: string
}

export interface OpenId4VcIssuanceSessionWalletAttestation {
  /**
   * Whether presentation of a wallet attestation is required.
   * Can be set to false to override the global config
   */
  required: boolean

  /**
   * JWK thumbprint of the client instance key (the `cnf` key of the wallet attestation) bound to
   * this issuance session. Set by the first request with a wallet attestation, after which all
   * requests of the session, including refresh token requests, must use a wallet attestation
   * for the same key. The `sub` of the wallet attestation is stored as `clientId` on the session, and
   * must match in later requests as well.
   */
  confirmationJwkThumbprint?: string
}

export interface OpenId4VcIssuanceSessionAuthorization {
  code?: string

  /**
   * @todo: I saw in google's library that for codes they encrypt an id with expiration time.
   * You know the code was created by you because you can decrypt it, and you don't have to store
   * additional metadata on your server. It's similar to the signed / encrypted nonce
   */
  codeExpiresAt?: Date

  /**
   * String value created by the Credential Issuer and opaque to the Wallet that
   * is used to bind the subsequent Authorization Request with the Credential Issuer to a context set up during previous steps.
   */
  issuerState?: string

  /**
   * Scopes that are granted when the authorization is complete.
   */
  scopes?: string[]

  /**
   * Subject the issuance session is bound to. For internal authorization this will be defined
   * from the moment the token is issued. For external authorization this will be defined after
   * the first time the credential endpoint has been called.
   */
  subject?: string
}

export interface OpenId4VcIssuanceSessionPresentation {
  /**
   * Whether presentation during issuance is required. Mutually exclusive with `chainedIdentity`.
   */
  required: true

  /**
   * Auth session for the presentation during issuance flow
   */
  authSession?: string

  /**
   * The id of the `OpenId4VcVerificationSessionRecord` record this issuance session is linked to
   */
  openId4VcVerificationSessionId?: string
}

export interface OpenId4VcIssuanceSessionPkce {
  /**
   * Whether PKCE is required for the authorization code flow of this issuance session.
   * If not defined, the global `pkceRequired` config value is used.
   */
  required?: boolean

  /**
   * The code challenge method and code challenge provided by the wallet in the authorization request. If
   * defined, the `code_verifier` MUST be provided and match when exchanging the authorization code.
   */
  codeChallengeMethod?: PkceCodeChallengeMethod
  codeChallenge?: string
}

export interface OpenId4VcIssuanceSessionChainedIdentity {
  /**
   * The identifier of the external identity provider's authorization server.
   * Mutually exclusive with `presentation`.
   */
  externalAuthorizationServerUrl: string

  /**
   * The <reference-value> from the `request_uri` parameter returned to the client
   * in the form of `urn:ietf:params:oauth:request_uri:<reference-value>`.
   */
  requestUriReferenceValue?: string

  /**
   * The expiry time of the request URI.
   *
   * @todo: I saw in google's library that for codes they encrypt an id with expiration time.
   * You know the code was created by you because you can decrypt it, and you don't have to store
   * additional metadata on your server. It's similar to the signed / encrypted nonce
   */
  requestUriExpiresAt?: Date

  /**
   * The state value that was received in the pushed authorization request.
   */
  state?: string

  /**
   * The redirect uri to redirect to after the authorization code has been granted.
   */
  redirectUri?: string

  /**
   * The PKCE code verifier used in the authorization request to the external identity provider.
   */
  pkceCodeVerifier?: string

  /**
   * The chained identity authorization request url, used to authorize to the external identity provider.
   */
  externalAuthorizationRequestUrl?: string

  /**
   * The state value used in the authorization request to the external identity provider.
   */
  externalState?: string

  /**
   * The metadata of the external identity provider's authorization server.
   */
  externalAuthorizationServerMetadata?: AuthorizationServerMetadata

  /**
   * The DPoP key and nonce Credo uses towards the external identity provider's authorization server.
   * Not related to the wallet's DPoP binding in the top-level `dpop` of the issuance session.
   */
  externalDpop?: OpenId4VcIssuanceSessionChainedIdentityDpop

  /**
   * The access token response received from the external identity provider.
   *
   * If the scope 'openid' is requested, we automatically verify if the
   * ID Token JWT is valid.
   */
  externalAccessTokenResponse?: AccessTokenResponse
}

export interface OpenId4VcIssuanceSessionChainedIdentityDpop {
  keyId: string
  /**
   * The public key of `keyId`, so it isn't read for every DPoP proof. Not set on sessions created before it was added.
   */
  publicJwk?: Kms.KmsJwkPublicAsymmetric
  /**
   * The kms backend that holds `keyId`.
   */
  kmsBackend?: string
  alg: Kms.KnownJwaSignatureAlgorithm
  nonce?: string
  /**
   * True only when this issuance session caused the key to be generated.
   */
  keyGeneratedForSession?: boolean
}

export type DefaultOpenId4VcIssuanceSessionRecordTags = {
  issuerId: string
  cNonce?: string
  state: OpenId4VcIssuanceSessionState
  credentialOfferUri?: string
  credentialOfferId?: string

  // pre-auth flow
  preAuthorizedCode?: string

  // auth flow
  authorizationCode?: string
  issuerState?: string

  authorizationSubject?: string

  notificationIds?: string[]

  // presentation during issuance
  presentationAuthSession?: string

  // identity chaining
  chainedIdentityRequestUriReferenceValue?: string
  chainedIdentityState?: string
}

export interface OpenId4VcIssuanceSessionRecordTransaction {
  transactionId: string

  // The expected number of credentials that will be issued in this transaction
  numberOfCredentials: number

  // The credential configuration that is used for this transaction.
  credentialConfigurationId: string

  /**
   * The holder binding that should be used for the credentials in this
   * transaction.
   *
   * @since 0.6.3
   */
  holderBinding?: VerifiedOpenId4VcCredentialHolderBinding

  /**
   * The time until which this transaction is deferred. This is based on
   * the previously returned interval.
   *
   * @since 0.6.3
   */
  deferredUntil?: Date
}

export interface OpenId4VcIssuanceSessionNotification {
  /**
   * The `notification_id` returned in the credential response
   */
  notificationId: string

  /**
   * The credential configuration of the credentials issued in the credential response
   */
  credentialConfigurationId: string

  /**
   * The first event the wallet sent to the notification endpoint for this notification id. Later events are ignored.
   */
  event?: OpenId4VciNotificationEvent
  eventDescription?: string
}

export interface OpenId4VcIssuanceSessionRecordProps {
  createdAt: Date
  expiresAt: Date

  id?: string
  tags?: TagsBase

  state: OpenId4VcIssuanceSessionState
  issuerId: string

  /**
   * Client id will mostly be used when doing auth flow
   */
  clientId?: string

  walletAttestation?: OpenId4VcIssuanceSessionWalletAttestation
  dpop?: OpenId4VcIssuanceSessionDpop

  // Pre auth flow
  preAuthorizedCode?: string
  userPin?: string
  failedTxCodeAttempts?: number

  // Auth flow (move to authorization?)
  pkce?: OpenId4VcIssuanceSessionPkce

  /**
   * When authorization code flow is used, this links the authorization
   */
  authorization?: OpenId4VcIssuanceSessionAuthorization

  /**
   * When presentation during issuance is required this should link the
   * `OpenId4VcVerificationSessionRecord` and state
   */
  presentation?: OpenId4VcIssuanceSessionPresentation

  // Transaction data for deferred credential issuances
  transactions?: OpenId4VcIssuanceSessionRecordTransaction[]

  notifications?: OpenId4VcIssuanceSessionNotification[]

  /**
   * Identity chaining enables doing another OAuth2 authentication flow as part
   * of the OpenID4VCI authorization flow. This allows leveraging the advanced OAuth2
   * functionality from Credo (e.g. Wallet Attestations, DPoP, PAR) while still allowing
   * integration with existing IDPs.
   */
  chainedIdentity?: OpenId4VcIssuanceSessionChainedIdentity

  credentialOfferUri?: string
  credentialOfferId: string

  credentialOfferPayload: OpenId4VciCredentialOfferPayload

  issuanceMetadata?: Record<string, unknown>
  errorMessage?: string

  generateRefreshTokens?: boolean

  /**
   * The version of openid4ci used for the request
   */
  openId4VciVersion: OpenId4VciVersion
}

/**
 * The drizzle storage stored `PublicJwk` instances as is, which serializes to `{ jwk: { jwk: { kty, ... } } }`.
 * Returns the JWK for this format, so these records can be loaded.
 */
function unwrapSerializedPublicJwk(jwk: unknown): unknown {
  if (isJsonObject(jwk) && isJsonObject(jwk.jwk) && isJsonObject(jwk.jwk.jwk)) return jwk.jwk.jwk

  return jwk
}

const zPublicJwk = z.codec(
  z.unknown(),
  z.custom<Kms.PublicJwk>((value) => value instanceof Kms.PublicJwk, 'Must be an instance of PublicJwk'),
  {
    decode: (jwk, payload) => {
      try {
        return Kms.PublicJwk.fromUnknown(unwrapSerializedPublicJwk(jwk))
      } catch (error) {
        payload.issues.push({
          code: 'custom',
          message: error instanceof Error ? error.message : String(error),
          input: jwk,
        })
        return z.NEVER
      }
    },
    encode: (publicJwk) => publicJwk.toJson(),
  }
)

const openId4VcIssuanceSessionRecordEncodingSchema = createRecordEncodingSchema({
  expiresAt: zIsoDate.nullish(),
  issuerId: z.string().nullish(),
  state: zWithUpgrade(z.string(), (value) =>
    // CredentialIssued is an old state that is no longer used. It should be mapped to Error.
    value === 'CredentialIssued' ? OpenId4VcIssuanceSessionState.Error : value
  ).nullish(),
  issuedCredentials: z.array(z.string()).nullish(),
  transactions: z
    .array(
      z.looseObject({
        deferredUntil: zIsoDate.nullish(),
        holderBinding: z
          .looseObject({
            keys: z.array(z.looseObject({ jwk: zPublicJwk })).nullish(),
          })
          .nullish(),
      })
    )
    .nullish(),
  notifications: z.array(zTypedObject<OpenId4VcIssuanceSessionNotification>()).nullish(),
  preAuthorizedCode: z.string().nullish(),
  userPin: z.string().nullish(),
  failedTxCodeAttempts: z.number().nullish(),
  clientId: z.string().nullish(),
  pkce: zTypedObject<OpenId4VcIssuanceSessionPkce>().nullish(),
  walletAttestation: zTypedObject<OpenId4VcIssuanceSessionWalletAttestation>().nullish(),
  dpop: zTypedObject<OpenId4VcIssuanceSessionDpop>().nullish(),
  authorization: z.looseObject({ codeExpiresAt: zIsoDate.nullish() }).nullish(),
  presentation: zTypedObject<OpenId4VcIssuanceSessionPresentation>().nullish(),
  chainedIdentity: z.looseObject({ requestUriExpiresAt: zIsoDate.nullish() }).nullish(),
  issuanceMetadata: zTypedObject<Record<string, unknown>>().nullish(),
  credentialOfferPayload: zTypedObject<OpenId4VciCredentialOfferPayload>().nullish(),
  credentialOfferUri: z.string().nullish(),
  credentialOfferId: z.string().nullish(),
  generateRefreshTokens: z.boolean().nullish(),
  openId4VciVersion: z.string().nullish(),
  errorMessage: z.string().nullish(),
})

export class OpenId4VcIssuanceSessionRecord extends BaseRecord<DefaultOpenId4VcIssuanceSessionRecordTags> {
  public static get encodingSchema(): z.ZodType {
    return openId4VcIssuanceSessionRecordEncodingSchema
  }

  public static readonly type = 'OpenId4VcIssuanceSessionRecord'
  public readonly type = OpenId4VcIssuanceSessionRecord.type

  /**
   * Expiry time for the issuance session. This can change dynamically during
   * the session lifetime, based on the possible deferrals.
   *
   * @since 0.6
   */
  public expiresAt?: Date

  /**
   * The id of the issuer that this session is for.
   */
  public issuerId!: string

  /**
   * The state of the issuance session.
   */
  public state!: OpenId4VcIssuanceSessionState

  /**
   * The credentials that were issued during this session.
   */
  public issuedCredentials: string[] = []

  /**
   * The credential transactions for deferred credentials.
   */
  public transactions: OpenId4VcIssuanceSessionRecordTransaction[] = []

  /**
   * The notification ids returned in credential responses, and the events the wallet sent for them.
   *
   * @since 0.8
   */
  public notifications: OpenId4VcIssuanceSessionNotification[] = []

  /**
   * Pre authorized code used for the issuance session. Only used when a pre-authorized credential
   * offer is created.
   */
  public preAuthorizedCode?: string

  /**
   * Optional user pin that needs to be provided by the user in the access token request.
   * Called `tx_code` (transaction code) in newer drafts of OpenID4VCI.
   */
  public userPin?: string

  /**
   * The number of access token requests with an invalid `tx_code` for this issuance session.
   */
  public failedTxCodeAttempts?: number

  /**
   * Client id of the exchange
   */
  public clientId?: string

  /**
   * Proof Key Code Exchange
   */
  public pkce?: OpenId4VcIssuanceSessionPkce

  walletAttestation?: OpenId4VcIssuanceSessionWalletAttestation
  dpop?: OpenId4VcIssuanceSessionDpop

  /**
   * Authorization code flow specific metadata values
   */
  public authorization?: OpenId4VcIssuanceSessionAuthorization

  /**
   * Presentation during issuance specific metadata values
   */
  public presentation?: OpenId4VcIssuanceSessionPresentation

  /**
   * Chained identity specific metadata values
   */
  public chainedIdentity?: OpenId4VcIssuanceSessionChainedIdentity

  /**
   * User-defined metadata that will be provided to the credential request to credential mapper
   * to allow to retrieve the needed credential input data. Can be the credential data itself,
   * or some other data that is needed to retrieve the credential data.
   */
  public issuanceMetadata?: Record<string, unknown>

  /**
   * The credential offer that was used to create the issuance session.
   */
  public credentialOfferPayload!: OpenId4VciCredentialOfferPayload

  /**
   * URI of the credential offer. This is the url that cn can be used to retrieve
   * the credential offer
   */
  public credentialOfferUri?: string

  /**
   * The public id for the credential offer. This is used in the credential
   * offer uri.
   *
   * @since 0.6
   */
  public credentialOfferId?: string

  /**
   * Whether to generate refresh tokens for the issuance session.
   *
   * @since 0.6
   */
  public generateRefreshTokens?: boolean

  /**
   * The version of openid4ci used for the request
   *
   * @since 0.6
   */
  public openId4VciVersion?: OpenId4VciVersion

  /**
   * Optional error message of the error that occurred during the issuance session. Will be set when state is {@link OpenId4VcIssuanceSessionState.Error}
   */
  public errorMessage?: string

  public constructor(props: OpenId4VcIssuanceSessionRecordProps) {
    super()

    if (props) {
      this.id = props.id ?? utils.uuid()
      this.createdAt = props.createdAt
      this.expiresAt = props.expiresAt
      this._tags = props.tags ?? {}

      this.issuerId = props.issuerId
      this.clientId = props.clientId
      this.userPin = props.userPin
      this.failedTxCodeAttempts = props.failedTxCodeAttempts
      this.preAuthorizedCode = props.preAuthorizedCode
      this.pkce = props.pkce
      this.authorization = props.authorization
      this.presentation = props.presentation
      this.chainedIdentity = props.chainedIdentity
      this.credentialOfferUri = props.credentialOfferUri
      this.credentialOfferId = props.credentialOfferId
      this.credentialOfferPayload = props.credentialOfferPayload
      this.issuanceMetadata = props.issuanceMetadata
      this.dpop = props.dpop
      this.walletAttestation = props.walletAttestation
      this.state = props.state
      this.generateRefreshTokens = props.generateRefreshTokens
      this.errorMessage = props.errorMessage
      this.transactions = props.transactions ?? []
      this.notifications = props.notifications ?? []
      this.openId4VciVersion = props.openId4VciVersion
    }
  }

  public assertState(expectedStates: OpenId4VcIssuanceSessionState | OpenId4VcIssuanceSessionState[]) {
    if (!Array.isArray(expectedStates)) {
      expectedStates = [expectedStates]
    }

    if (!expectedStates.includes(this.state)) {
      throw new CredoError(
        `OpenId4VcIssuanceSessionRecord is in invalid state ${this.state}. Valid states are: ${expectedStates.join(
          ', '
        )}.`
      )
    }
  }

  public getTags() {
    return {
      ...this._tags,
      issuerId: this.issuerId,
      credentialOfferUri: this.credentialOfferUri,
      credentialOfferId: this.credentialOfferId,
      state: this.state,

      // Pre-auth flow
      preAuthorizedCode: this.preAuthorizedCode,

      // Auth flow
      issuerState: this.authorization?.issuerState,
      authorizationCode: this.authorization?.code,

      authorizationSubject: this.authorization?.subject,

      notificationIds: this.notifications.map((notification) => notification.notificationId),

      // Presentation during issuance
      presentationAuthSession: this.presentation?.authSession,

      // Chained identity
      chainedIdentityRequestUriReferenceValue: this.chainedIdentity?.requestUriReferenceValue,
      chainedIdentityState: this.chainedIdentity?.externalState,
    }
  }
}
