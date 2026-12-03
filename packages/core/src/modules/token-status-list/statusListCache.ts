import type { AgentContext } from '../../agent'
import { JsonEncoder, nowInSeconds } from '../../utils'
import { CacheModuleConfig } from '../cache'
import { TokenStatusListModuleConfig } from './TokenStatusListModuleConfig'
import type { TokenStatusListFormat } from './TokenStatusListOptions'

/**
 * A status list token as served at its uri. A CWT is cached as base64url, as cache values must survive JSON
 * serialization.
 */
export type CachedStatusList = { format: TokenStatusListFormat; token: string }

/**
 * The formats a verification accepts for a status list: a JWT for an SD-JWT VC, a CWT or a JWT for an mdoc. A uri can
 * serve a different token for each `Accept` header, so a list is cached per accepted formats.
 */
export type StatusListAcceptedFormats = 'jwt' | 'cwt,jwt'

function statusListCacheKey(acceptedFormats: StatusListAcceptedFormats, uri: string) {
  return `token-status-list:v1:${acceptedFormats}:${uri}`
}

/**
 * Return a cached list, or `null` if not cached.
 *
 * Status and identifier lists are public data, so they are cached in the global scope.
 */
export async function getCachedList(agentContext: AgentContext, key: string): Promise<unknown> {
  if (agentContext.resolve(TokenStatusListModuleConfig).statusListCacheExpirySeconds <= 0) return null

  const cache = agentContext.resolve(CacheModuleConfig).cache
  return cache.get<unknown>(agentContext, key, { scope: 'global' })
}

/**
 * Cache a list for its `ttl`, or `statusListWithoutTtlCacheExpirySeconds` without one, never past its `exp`
 * (in seconds), and limited by `statusListCacheExpirySeconds`.
 *
 * Callers must only cache a list after its signature is verified, at the time it was fetched.
 */
export async function setCachedList(
  agentContext: AgentContext,
  key: string,
  value: unknown,
  { exp, ttl }: { exp?: unknown; ttl?: unknown }
): Promise<void> {
  const config = agentContext.resolve(TokenStatusListModuleConfig)
  if (config.statusListCacheExpirySeconds <= 0) return

  const timeToLive = typeof ttl === 'number' && ttl > 0 ? ttl : config.statusListWithoutTtlCacheExpirySeconds
  const secondsUntilExpiry = typeof exp === 'number' ? exp - nowInSeconds() : Infinity

  const expiresInSeconds = Math.floor(Math.min(timeToLive, secondsUntilExpiry, config.statusListCacheExpirySeconds))
  if (expiresInSeconds <= 0) return

  const cache = agentContext.resolve(CacheModuleConfig).cache
  await cache.set(agentContext, key, value, expiresInSeconds, { scope: 'global' })
}

/**
 * Return the cached status list for a uri, or `null` if not cached.
 */
export async function getCachedStatusList(
  agentContext: AgentContext,
  acceptedFormats: StatusListAcceptedFormats,
  uri: string
): Promise<CachedStatusList | null> {
  const cached = (await getCachedList(
    agentContext,
    statusListCacheKey(acceptedFormats, uri)
  )) as Partial<CachedStatusList> | null
  if (typeof cached?.token !== 'string' || (cached.format !== 'jwt' && cached.format !== 'cwt')) return null

  return { format: cached.format, token: cached.token }
}

/**
 * Cache a status list, see {@link setCachedList}.
 */
export async function setCachedStatusList(
  agentContext: AgentContext,
  acceptedFormats: StatusListAcceptedFormats,
  uri: string,
  statusList: CachedStatusList,
  claims: { exp?: unknown; ttl?: unknown }
): Promise<void> {
  await setCachedList(agentContext, statusListCacheKey(acceptedFormats, uri), statusList, claims)
}

/**
 * Cache a status list JWT, see {@link setCachedList}.
 */
export async function setCachedStatusListJwt(
  agentContext: AgentContext,
  acceptedFormats: StatusListAcceptedFormats,
  uri: string,
  jwt: string
): Promise<void> {
  // Once a release of @sd-jwt/sd-jwt-vc has identity-common-ts#462, cache from the `statusValidator`, which gets the decoded payload.
  let payload: { exp?: unknown; ttl?: unknown }
  try {
    payload = JsonEncoder.fromBase64Url(jwt.split('.')[1])
  } catch {
    return
  }

  await setCachedStatusList(agentContext, acceptedFormats, uri, { format: 'jwt', token: jwt }, payload)
}

/**
 * Remove the cached status lists for a uri, for each of the accepted formats.
 */
export async function removeCachedStatusList(agentContext: AgentContext, uri: string): Promise<void> {
  const cache = agentContext.resolve(CacheModuleConfig).cache
  const allAcceptedFormats: StatusListAcceptedFormats[] = ['jwt', 'cwt,jwt']
  await cache.remove(
    agentContext,
    allAcceptedFormats.map((acceptedFormats) => statusListCacheKey(acceptedFormats, uri)),
    { scope: 'global' }
  )
}
