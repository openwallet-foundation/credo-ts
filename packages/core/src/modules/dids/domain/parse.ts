import { parse } from 'did-resolver'
import { CredoError } from '../../../error'
import type { ParsedDid } from '../types'

export function parseDid(did: string): ParsedDid {
  const parsed = tryParseDid(did)

  if (!parsed) {
    throw new CredoError(`Error parsing did '${did}'`)
  }

  return parsed
}

export function tryParseDid(did: string): ParsedDid | null {
  return parse(did)
}

/**
 * Returns the names of the parameters in a query, which did-resolver returns as one string, decoded as did methods do
 * (RFC 3986, so '+' stays '+'). Throws for percent-encoding that is not UTF-8.
 */
export function getDidUrlQueryParameterNames(query: string) {
  return query.split('&').map((parameter) => decodeURIComponent(parameter.split('=')[0]))
}

/**
 * Resolves a reference in a did document, such as '#key', '?key=1' or 'keys/1', against its did. did-resolver only
 * parses absolute did urls and `URL` cannot use a did as base, so this applies RFC 3986 section 5 with the method name
 * and method specific id as authority and an empty base path. https://www.w3.org/TR/did-1.0/#relative-did-urls
 */
export function resolveDidUrlReference(did: string, reference: string) {
  // Has a scheme, or names another authority
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith('//')) return reference

  const suffixStart = reference.search(/[?#]/)
  const path = suffixStart === -1 ? reference : reference.slice(0, suffixStart)
  if (!path) return `${did}${reference}`

  const absolutePath = path.startsWith('/') ? path : `/${path}`
  return `${did}${removeDotSegments(absolutePath)}${reference.slice(path.length)}`
}

/** RFC 3986 section 5.2.4, so './keys/1' and 'x/../keys/1' resolve like 'keys/1'. The path must start with '/'. */
function removeDotSegments(path: string) {
  const segments = path.slice(1).split('/')
  const output: string[] = []

  for (const [index, segment] of segments.entries()) {
    if (segment !== '.' && segment !== '..') {
      output.push(segment)
      continue
    }
    if (segment === '..') output.pop()
    // A trailing dot segment leaves a trailing slash
    if (index === segments.length - 1) output.push('')
  }

  return `/${output.join('/')}`
}
