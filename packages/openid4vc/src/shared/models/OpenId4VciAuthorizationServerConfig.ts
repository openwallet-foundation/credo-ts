import type { Kms, Optional } from '@credo-ts/core'

/**
 * Credo supports two types of authorization servers, indicated by the `type` field:
 *
 * - `direct` - The authorization server will be listed as part of the
 *  `authorization_servers` in the OpenID4VCI issuer metadata and clients/wallets
 *  will directly interact with the authorization server. Your authorization server
 *  must be aware of wallet-specific features, such as `issuer_state`, and, optionally,
 *  wallet attestations, DPoP, PAR, etc.
 *
 * - `chained` - The authorization server will **not** be listed as part of the
 * `authorization_servers` in the OpenID4VCI issuer metadata and clients/wallets
 *  will not directly interact with the authorization server. This allows all
 * Credo's features, such as wallet attestations, DPoP & PAR, to be used while
 * still leveraging the authentication of the external authorization server.
 */
export type OpenId4VciAuthorizationServerConfig =
  | OpenId4VciDirectAuthorizationServerConfig
  | OpenId4VciChainedAuthorizationServerConfig

/**
 * An authorization server config of an issuer record that can come from the request context cache, which
 * holds no client secrets.
 */
export type OpenId4VciAuthorizationServerConfigWithOptionalClientSecret<
  Config extends OpenId4VciAuthorizationServerConfig = OpenId4VciAuthorizationServerConfig,
> = Config extends unknown
  ? {
      [Key in keyof Config]: Key extends 'clientAuthentication'
        ? (Omit<NonNullable<Config[Key]>, 'clientSecret'> & { clientSecret?: string }) | Extract<Config[Key], undefined>
        : Config[Key]
    }
  : never

/**
 * Perform authentication based on a client secret. It will dynamically use
 * `client_secret_post` or `client_secret_basic` based on the method supported
 * by the authorization server.
 */
export interface OpenId4VciAuthorizationServerClientAuthenticationClientSecret {
  /**
   * @note if no type is defined, the default is `clientSecret` due to older versions
   * of Credo not having a type
   */
  type: 'clientSecret'

  clientId: string
  clientSecret: string
}

export interface OpenId4VciDirectAuthorizationServerConfig {
  type: 'direct'

  /**
   * The `issuer` url of your OAuth server. This URL must expose well-known OAuth2 metadata
   */
  issuer: string

  /**
   * Optional client authentication for token introspection
   *
   * @note `type` is optional for client secret authentication, in this case `clientSecret` is implied
   * due to older versions of Credo not having a `type`.
   */
  clientAuthentication?: Optional<OpenId4VciAuthorizationServerClientAuthenticationClientSecret, 'type'>
}

/**
 * Whether to use DPoP towards a chained authorization server:
 * - `required`: use DPoP, the authorization request fails if the server does not advertise support
 * - `preferred`: use DPoP if the server advertises support
 * - `disallowed`: do not use DPoP, also when the server advertises support. Issuance sessions
 *   that already use DPoP keep using it.
 *
 * When DPoP is used and Credo cannot create a compatible proof, it errors rather than falling back.
 */
export type OpenId4VciChainedAuthorizationServerDpopPolicy = 'required' | 'preferred' | 'disallowed'

export interface OpenId4VciChainedAuthorizationServerConfig {
  type: 'chained'

  /**
   * The `issuer` url of your OAuth server. This URL must expose well-known OAuth2 metadata
   */
  issuer: string

  /**
   * Client authentication for interacting with the external authorization server.
   *
   * This will be used for exchanging the authorization code for an access token
   */
  clientAuthentication: OpenId4VciAuthorizationServerClientAuthenticationClientSecret

  dpop?: {
    /**
     * Whether to use DPoP towards this authorization server. Can be overridden per issuance session
     * with `dpopPolicy` from the `getChainedAuthorizationRequestParameters` callback.
     *
     * @default 'preferred'
     */
    policy?: OpenId4VciChainedAuthorizationServerDpopPolicy

    /**
     * Existing KMS key id to use for new DPoP sessions. Existing issuance sessions retain their
     * persisted key id, allowing the configured key to be rotated without breaking active sessions.
     * Keep old configured keys available until no active sessions need them.
     */
    keyId?: string

    /**
     * The KMS backend that holds `keyId`, so the key isn't looked up in each backend.
     */
    kmsBackend?: string

    /**
     * Restrict the DPoP signing algorithms Credo uses towards this authorization server. Does not affect
     * `dpopSigningAlgValuesSupported`, which sets the algorithms accepted from wallets.
     */
    signingAlgValuesSupported?: Kms.KnownJwaSignatureAlgorithm[]
  }

  /**
   * Mapping between credential scopes and authorization server scopes.
   *
   * If a scope is missing, an error will be thrown when making a credential offer.
   * If no additional scope is needed, use an empty array.
   *
   * Required if the callback `getChainedAuthorizationRequestParameters` is not provided.
   */
  scopesMapping?: Record<string, string[]>

  /**
   * Allowed wallet redirect URIs for this chained authorization server. If not provided,
   * all redirect URIs are accepted.
   *
   * If the callback `getChainedAuthorizationRequestParameters` is provided,
   * this property is ignored and the redirect URIs must be returned by the callback.
   */
  redirectUris?: string[]
}
