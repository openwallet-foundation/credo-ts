import { type IssuerAuth, type IssuerAuthVerificationResult, type MdocFetchContext, MediaTypes } from '@owf/mdoc'
import { MediaTypes as TokenStatusListMediaTypes } from '@owf/token-status-list'
import type { AgentContext } from '../../agent'
import { dateToSeconds, TypedArrayEncoder } from '../../utils'
import { CacheModuleConfig } from '../cache'
import {
  getCachedList,
  getCachedStatusList,
  setCachedList,
  setCachedStatusList,
  setCachedStatusListJwt,
} from '../token-status-list/statusListCache'

/** Status and identifier lists fetched during one verification, by fetch context type and uri. */
export type FetchedMdocStatusLists = Map<string, Uint8Array>

/**
 * Fetch a status or identifier list of an mdoc, from the cache when possible. A fetched list is added to
 * `fetched`, to cache it once verified with {@link cacheVerifiedMdocStatusLists}.
 */
export async function fetchMdocStatusList(
  agentContext: AgentContext,
  uri: string,
  context: MdocFetchContext,
  fetch: () => Promise<Response>,
  fetched?: FetchedMdocStatusLists
): Promise<Response> {
  const cached = await getCachedMdocStatusList(agentContext, context, uri)
  if (cached) return new Response(cached.body, { headers: { 'Content-Type': cached.contentType } })

  const response = await fetch()
  if (!fetched || !response.ok) return response

  const body = new Uint8Array(await response.arrayBuffer())
  fetched.set(`${context.type}:${uri}`, body)
  return new Response(body, { status: response.status, headers: response.headers })
}

function identifierListCacheKey(uri: string) {
  return `mdoc:identifier-list:v1:${uri}`
}

async function getCachedMdocStatusList(agentContext: AgentContext, { type }: MdocFetchContext, uri: string) {
  if (type === 'identifierList') {
    const cwt = await getCachedList(agentContext, identifierListCacheKey(uri))
    return typeof cwt === 'string'
      ? { body: TypedArrayEncoder.fromBase64Url(cwt), contentType: MediaTypes.IdentifierListCwt }
      : null
  }

  const statusList = await getCachedStatusList(agentContext, 'cwt,jwt', uri)
  if (!statusList) return null
  return statusList.format === 'cwt'
    ? { body: TypedArrayEncoder.fromBase64Url(statusList.token), contentType: TokenStatusListMediaTypes.StatusListCwt }
    : { body: statusList.token, contentType: TokenStatusListMediaTypes.StatusListJwt }
}

/**
 * Cache the lists in `fetched` that the verification of an mdoc verified. Only call this once the mdoc
 * passed all checks, including the ones Credo makes on top of the library.
 */
export async function cacheVerifiedMdocStatusLists(
  agentContext: AgentContext,
  fetched: FetchedMdocStatusLists,
  issuerAuth: IssuerAuth,
  {
    statusList,
    trustedStatusListChain,
    identifierList,
  }: Pick<IssuerAuthVerificationResult, 'statusList' | 'trustedStatusListChain' | 'identifierList'>
) {
  const status = issuerAuth.mobileSecurityObject.status

  const statusListUri = status?.statusList?.uri
  const statusListToken = fetched.get(`statusList:${statusListUri}`)
  if (statusListUri && statusListToken) {
    if (statusList) {
      await setCachedStatusList(
        agentContext,
        'cwt,jwt',
        statusListUri,
        { format: 'cwt', token: TypedArrayEncoder.toBase64Url(statusListToken) },
        cwtClaims(statusList.payload)
      )
    } else if (trustedStatusListChain) {
      // The library returns only the signer chain of a status list served as a JWT, which Credo always validates.
      // Once a release of @owf/mdoc returns `statusListJwt` (identity-common-ts@TimoGlastra/mdoc-status-list-jwt), use that.
      await setCachedStatusListJwt(
        agentContext,
        'cwt,jwt',
        statusListUri,
        TypedArrayEncoder.toUtf8String(statusListToken)
      )
    }
  }

  const identifierListUri = status?.identifierList?.uri
  const identifierListToken = fetched.get(`identifierList:${identifierListUri}`)
  if (identifierListUri && identifierListToken && identifierList) {
    await setCachedList(
      agentContext,
      identifierListCacheKey(identifierListUri),
      TypedArrayEncoder.toBase64Url(identifierListToken),
      cwtClaims(identifierList.payload)
    )
  }
}

/**
 * Remove the cached identifier list for a uri.
 */
export async function removeCachedIdentifierList(agentContext: AgentContext, uri: string): Promise<void> {
  const cache = agentContext.resolve(CacheModuleConfig).cache
  await cache.remove(agentContext, identifierListCacheKey(uri), { scope: 'global' })
}

function cwtClaims(payload: { expirationTime?: Date; timeToLive?: number }) {
  return { exp: payload.expirationTime ? dateToSeconds(payload.expirationTime) : undefined, ttl: payload.timeToLive }
}
