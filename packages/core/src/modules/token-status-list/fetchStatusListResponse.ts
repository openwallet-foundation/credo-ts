import type { AgentContext } from '../../agent'
import { CredoError } from '../../error'
import { TokenStatusListModuleConfig } from './TokenStatusListModuleConfig'

/**
 * Fetch a status list or identifier list within `maxStatusListBytes`.
 *
 * A failed request is rethrown with the uri and the underlying reason in the message, as the libraries that call this
 * keep only the message: Node's fetch fails with just `fetch failed` and puts the reason in `cause`.
 */
export async function fetchStatusListResponse(
  agentContext: AgentContext,
  uri: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  try {
    return await agentContext.config.fetch(uri, {
      ...init,
      maxResponseBytes: agentContext.resolve(TokenStatusListModuleConfig).maxStatusListBytes,
    })
  } catch (error) {
    const url = uri instanceof Request ? uri.url : uri.toString()
    throw new CredoError(`Failed to fetch status list from '${url}': ${describeFetchError(error)}`, {
      cause: error instanceof Error ? error : undefined,
    })
  }
}

function describeFetchError(error: unknown) {
  if (!(error instanceof Error)) return String(error)
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message
}
