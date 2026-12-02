import type {
  GetTrustedIssuersForVerification,
  TrustedIssuer,
  VerificationSigner,
} from './agent/TrustedIssuersForVerification'
import type { Logger } from './logger'
import { Ed25519PublicJwk, PublicJwk } from './modules/kms'
import type { FetchLimits } from './utils/fetch'

export interface InitConfig {
  logger?: Logger
  autoUpdateStorageOnStartup?: boolean

  /**
   * Allow insecure http urls in places where this is usually required.
   * Unsecure http urls may still be allowed in places where this is not checked (e.g. didcomm)
   *
   * For some flows this config option is set globally, which means that different agent configurations
   * will fight for the configuration. It is meant as a local development option.
   *
   * Use with caution
   *
   * @default false
   */
  allowInsecureHttpUrls?: boolean

  /**
   * The allowed clock skew in seconds for validity checks of credentials and other signed objects, such as status
   * lists. Mobile devices especially can run slightly behind actual time, causing validity checks to fail at a
   * milliseconds / seconds boundary.
   *
   * This currently applies to:
   * - OAuth client attestations and DPoP proofs in the OpenID4VC issuer module
   * - SD-JWT VC, including status verification
   * - W3C VCDM 1.1 and 2.0 with JWT/SD-JWT
   * - W3C VCDM 1.1 JSON-LD
   * - W3C VCDM 2.0 Data Integrity Proofs, including the proof `created` / `expires` values
   * - mDOC device responses, including CWT status and identifier list checks
   *
   * It does not cover:
   * - AnonCreds, as AnonCreds credentials have no validity period and non-revocation intervals are checked against
   *   the timestamps of the revocation status lists rather than the current time
   *
   * @default 30
   */
  validitySkewSeconds?: number

  /**
   * Limits for the HTTP requests made through `agentDependencies.fetch`, so a remote server can't exhaust memory
   * with a large response or keep a request open. Some modules can override these for their own requests.
   *
   * The download stops at the limit when the fetch in the agent dependencies exposes the response body as a stream.
   * With a fetch that doesn't, such as React Native's built-in fetch, the whole response is downloaded first and the
   * limit is checked afterwards. Use a fetch that supports streaming, such as `expo/fetch`, to protect memory.
   *
   * @default { maxResponseBytes: 10485760, timeoutMs: 30000 }
   */
  fetchLimits?: FetchLimits

  /**
   * Issuers that are trusted for every verification, used when `getTrustedIssuersForVerification` is not set or
   * returns `undefined`. Only the entries with the method of the signer (did, jwk or x509) are used.
   *
   * Nothing is trusted by default: a signer is rejected when no trusted issuers are configured for its method.
   */
  trustedIssuers?: TrustedIssuer[]

  /**
   * Optional callback to dynamically resolve trusted issuers for a verification context.
   *
   * This is the primary trust anchor resolution hook. It is called before the `trustedIssuers`.
   *
   * Nothing is trusted by default: did, jwk and x509 signers are rejected when no trusted issuers are
   * resolved.
   *
   * Return `{ trustedIssuers: [] }` to hard-reject (trust nothing, skip remaining fallbacks).
   * Return `undefined` to fall back to `trustedIssuers`.
   *
   * Extension packages (e.g. `@credo-ts/openid4vc`) export additional verification types that can
   * be composed into the `AdditionalVerificationTypes` generic parameter to get full type coverage
   * on `verification`, e.g.:
   *
   * ```ts
   * getTrustedIssuersForVerification: async (
   *   agentContext,
   *   context: TrustedIssuersForVerificationContext<VerificationSigner, OpenId4VcVerificationTypes>
   * ) => { ... }
   * ```
   */
  // biome-ignore lint/suspicious/noExplicitAny: the additional verification types are open for extension by other packages
  getTrustedIssuersForVerification?: GetTrustedIssuersForVerification<VerificationSigner, any>
}

export type JsonValue = string | number | boolean | null | JsonObject | JsonArray
export type JsonArray = Array<JsonValue>
export interface JsonObject {
  [property: string]: JsonValue
}

/**
 * Flatten an array of arrays
 * @example
 * ```
 * type Flattened = FlatArray<[[1], [2]]>
 *
 * // is the same as
 * type Flattened = 1 | 2
 * ```
 */
export type FlatArray<Arr> = Arr extends ReadonlyArray<infer InnerArr> ? FlatArray<InnerArr> : Arr

/**
 * Create an exclusive or, setting the other params to 'never' which helps with
 * type narrowing
 *
 * @example
 * ```
 * type Options = XOR<{ name: string }, { dateOfBirth: Date }>
 *
 * type Options =
 *  | { name: string; dateOfBirth?: never }
 *  | { name?: never; dateOfBirth: Date }
 * ```
 */
export type XOR<T, U> =
  | (T & { [P in keyof Omit<U, keyof T>]?: never })
  | (U & { [P in keyof Omit<T, keyof U>]?: never })

/**
 * Get the awaited (resolved promise) type of Promise type.
 */
export type Awaited<T> = T extends Promise<infer U> ? U : never

/**
 * Type util that returns `true` or `false` based on whether the input type `T` is of type `any`
 */
export type IsAny<T> = unknown extends T ? ([keyof T] extends [never] ? false : true) : false

export interface ResolvedDidCommService {
  id: string
  serviceEndpoint: string
  recipientKeys: PublicJwk<Ed25519PublicJwk>[]
  routingKeys: PublicJwk<Ed25519PublicJwk>[]
}

export const isJsonObject = (value: unknown): value is JsonObject => {
  return value !== undefined && typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type SingleOrArray<T> = T | T[]
export type Optional<T, K extends keyof T> = Pick<Partial<T>, K> & Omit<T, K>
export type CanBePromise<T> = T | Promise<T>

export type NonEmptyArray<T> = [T, ...T[]]
export function mapNonEmptyArray<U, M extends (item: U, index: number) => unknown>(
  array: NonEmptyArray<U>,
  mapFunction: M
): NonEmptyArray<ReturnType<M>> {
  return array.map(mapFunction) as NonEmptyArray<ReturnType<M>>
}
export function isNonEmptyArray<U>(array: U[]): array is NonEmptyArray<U> {
  return array.length > 0
}
