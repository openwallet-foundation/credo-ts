import type { AgentContext } from '../../agent'
import { CredoError } from '../../error'
import { TokenStatusListModuleConfig } from './TokenStatusListModuleConfig'

type StatusListDownload = { body: Uint8Array; status: number; statusText: string; headers: Headers }

// Running downloads by uri, `Accept` header and size limit, so concurrent verifications of a list share one download
const statusListDownloadsInFlight = new Map<string, Promise<StatusListDownload>>()

/**
 * Fetch a status list or identifier list within `maxStatusListBytes`. A request made while the same list is
 * downloading gets the result of that download.
 *
 * A failed request is rethrown with the uri and the underlying reason in the message, as the libraries that call this
 * keep only the message: Node's fetch fails with just `fetch failed` and puts the reason in `cause`.
 */
export async function fetchStatusListResponse(
  agentContext: AgentContext,
  uri: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const url = uri instanceof Request ? uri.url : uri.toString()
  const maxResponseBytes = agentContext.resolve(TokenStatusListModuleConfig).maxStatusListBytes

  try {
    const headers = new Headers(init?.headers ?? (uri instanceof Request ? uri.headers : undefined))
    const downloadKey = `${url}|${headers.get('Accept')}|${maxResponseBytes}`
    let download = statusListDownloadsInFlight.get(downloadKey)
    if (!download) {
      download = downloadStatusList(agentContext, uri, { ...init, maxResponseBytes }).finally(() =>
        statusListDownloadsInFlight.delete(downloadKey)
      )
      statusListDownloadsInFlight.set(downloadKey, download)
    }

    // Each caller gets its own response, as a body can only be read once
    const { body, ...responseInit } = await download
    return new Response(body.byteLength > 0 ? body : null, responseInit)
  } catch (error) {
    throw new CredoError(`Failed to fetch status list from '${url}': ${describeFetchError(error)}`, {
      cause: error instanceof Error ? error : undefined,
    })
  }
}

async function downloadStatusList(
  agentContext: AgentContext,
  uri: string | URL | Request,
  init: RequestInit & { maxResponseBytes?: number }
): Promise<StatusListDownload> {
  const response = await agentContext.config.fetch(uri, init)

  return {
    body: new Uint8Array(await response.arrayBuffer()),
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  }
}

function describeFetchError(error: unknown) {
  if (!(error instanceof Error)) return String(error)
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message
}
