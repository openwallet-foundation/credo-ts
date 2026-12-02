import type { Express } from 'express'
import type { OpenId4VpVerifiedAuthorizationResponseHandler } from './OpenId4VpVerifierServiceOptions'

export interface InternalOpenId4VcVerifierModuleConfigOptions {
  /**
   * Base url at which the verifier endpoints will be hosted. All endpoints will be exposed with
   * this path as prefix.
   */
  baseUrl: string

  /**
   * Express app on which the openid4vp endpoints will be registered.
   */
  app: Express

  /**
   * The number of seconds after which a created authorization request will expire.
   *
   * This is used for the `exp` field of a signed authorization request.
   *
   * @default 300
   */
  authorizationRequestExpirationInSeconds?: number

  /**
   * Called with the verified authorization response, after verification and before the session is
   * updated and the wallet gets its response. When it throws, the session moves to `Error` and the
   * wallet gets an error response. It can also be called for a response that then loses to a concurrent response for
   * the same session.
   *
   * It holds the wallet's request, and no timeout is applied.
   */
  verifiedAuthorizationResponseHandler?: OpenId4VpVerifiedAuthorizationResponseHandler

  endpoints?: {
    /**
     * @default /authorize
     */
    authorization?: string

    /**
     * @default /authorization-requests
     */
    authorizationRequest?: string
  }
}

export class OpenId4VcVerifierModuleConfig {
  private options: InternalOpenId4VcVerifierModuleConfigOptions

  public constructor(options: InternalOpenId4VcVerifierModuleConfigOptions) {
    this.options = options
  }

  public get baseUrl() {
    return this.options.baseUrl
  }

  public get app() {
    return this.options.app
  }

  public get verifiedAuthorizationResponseHandler() {
    return this.options.verifiedAuthorizationResponseHandler
  }

  /**
   * @default /authorize
   */
  public get authorizationRequestEndpoint(): string {
    return this.options.endpoints?.authorizationRequest ?? '/authorization-requests'
  }

  /**
   * @default /authorize
   */
  public get authorizationEndpoint(): string {
    return this.options.endpoints?.authorization ?? '/authorize'
  }

  /**
   * Time in seconds after which an authorization request will expire
   *
   * @default 300
   */
  public get authorizationRequestExpiresInSeconds() {
    return this.options.authorizationRequestExpirationInSeconds ?? 300
  }
}
