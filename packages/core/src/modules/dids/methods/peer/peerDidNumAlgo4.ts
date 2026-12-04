import { CredoError } from '../../../../error'
import {
  JsonEncoder,
  JsonTransformer,
  MultiBaseEncoder,
  MultiHashEncoder,
  TypedArrayEncoder,
  VarintEncoder,
} from '../../../../utils'
import { DidDocument } from '../../domain'
import { parseDid } from '../../domain/parse'
import { PeerDidResolutionError } from './PeerDidResolutionError'

const LONG_RE = /^did:peer:4(z[1-9a-km-zA-HJ-NP-Z]{46}):(z[1-9a-km-zA-HJ-NP-Z]{6,})$/
const SHORT_RE = /^did:peer:4(z[1-9a-km-zA-HJ-NP-Z]{46})$/
const JSON_MULTICODEC_VARINT = 0x0200

export const isShortFormDidPeer4 = (did: string) => SHORT_RE.test(did)
export const isLongFormDidPeer4 = (did: string) => LONG_RE.test(did)

const hashEncodedDocument = (encodedDocument: string) =>
  MultiBaseEncoder.encode(
    MultiHashEncoder.encode(TypedArrayEncoder.fromUtf8String(encodedDocument), 'sha-256'),
    'base58btc'
  )

/**
 * The short form of a did:peer:4 in either form, which identifies it. Any other did, or a did url, is returned as is.
 */
export function getShortFormDidPeer4(did: string): string {
  const match = did.match(LONG_RE)
  return match ? `did:peer:4${match[1]}` : did
}

/**
 * The long form of a resolved did:peer:4 document: its `id`, or for a short form the `alsoKnownAs` entry
 * that hashes to it. Undefined for any other document.
 */
export function getLongFormDidPeer4(didDocument: DidDocument): string | undefined {
  if (isLongFormDidPeer4(didDocument.id)) return didDocument.id
  if (!isShortFormDidPeer4(didDocument.id)) return undefined

  // An alias names the long form only when its encoded document hashes to the short form, not by its prefix alone
  return didDocument.alsoKnownAs?.find((alias) => {
    const match = alias.match(LONG_RE)
    return match !== null && `did:peer:4${match[1]}` === didDocument.id && match[1] === hashEncodedDocument(match[2])
  })
}

/** True when both dids are the same, also when one is the short and the other the long form of a did:peer:4. */
export function areEquivalentDidPeer4Forms(did: string, otherDid: string): boolean {
  return getShortFormDidPeer4(did) === getShortFormDidPeer4(otherDid)
}

// An IRI with a scheme is absolute, so it could name a resource of another DID
const ABSOLUTE_IRI_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const VERIFICATION_RELATIONSHIPS = [
  'authentication',
  'assertionMethod',
  'keyAgreement',
  'capabilityDelegation',
  'capabilityInvocation',
] as const

/**
 * Why an input document of a did:peer:4 is not valid, or undefined when it is. It has no `id` and only relative
 * identifiers, as its DID is not known when it is created, and its own `alsoKnownAs` is a list of strings.
 *
 * @see https://identity.foundation/peer-did-method-spec/#creating-a-did
 */
function getInputDocumentError(inputDocument: Record<string, unknown>): string | undefined {
  if (inputDocument.id !== undefined) return 'it must not have an id'

  const { alsoKnownAs } = inputDocument
  if (alsoKnownAs !== undefined && !(Array.isArray(alsoKnownAs) && alsoKnownAs.every((a) => typeof a === 'string'))) {
    return 'its alsoKnownAs must be a list of strings'
  }

  const items = [
    inputDocument.verificationMethod,
    inputDocument.service,
    ...VERIFICATION_RELATIONSHIPS.map((relationship) => inputDocument[relationship]),
  ].flatMap((value) => (Array.isArray(value) ? value : []))
  for (const item of items) {
    const id = item && typeof item === 'object' ? (item as Record<string, unknown>).id : undefined
    if (typeof id === 'string' && ABSOLUTE_IRI_RE.test(id)) {
      return `it must only have relative identifiers, but has '${id}'`
    }
  }
}

/** Decode the input document of a long form did:peer:4 */
function decodeInputDocument(did: string, encodedDocument: string): Record<string, unknown> {
  let inputDocument: unknown
  try {
    const { data } = MultiBaseEncoder.decode(encodedDocument)
    const [multiCodecValue, multiCodecByteLength] = VarintEncoder.decode(data)
    if (multiCodecValue !== JSON_MULTICODEC_VARINT) {
      throw new CredoError('Not a JSON multicodec data')
    }
    inputDocument = JsonEncoder.fromUint8Array(data.subarray(multiCodecByteLength))
  } catch (error) {
    throw new PeerDidResolutionError(`Encoded document of did ${did} is not JSON: ${error}`, 'invalidDidDocument', {
      cause: error instanceof Error ? error : undefined,
    })
  }

  if (!inputDocument || typeof inputDocument !== 'object' || Array.isArray(inputDocument)) {
    throw new PeerDidResolutionError(`Encoded document of did ${did} is not a JSON object`, 'invalidDidDocument')
  }
  const inputDocumentJson = inputDocument as Record<string, unknown>
  const error = getInputDocumentError(inputDocumentJson)
  if (error) {
    throw new PeerDidResolutionError(`Input document of did ${did} is not valid: ${error}`, 'invalidDidDocument')
  }

  return inputDocumentJson
}

/**
 * Decode the document of the long form did:peer:4 in `didUrl` and contextualize it for `resolvedDid`, which is either
 * form of the same DID and defaults to the long form.
 *
 * @see https://identity.foundation/peer-did-method-spec/#resolving-a-didpeer4
 */
export function didToNumAlgo4DidDocument(didUrl: string, resolvedDid?: string) {
  const parsed = parseDid(didUrl)

  const match = parsed.did.match(LONG_RE)
  if (!match) {
    throw new PeerDidResolutionError(`Invalid long form algo 4 did:peer: ${parsed.did}`, 'invalidDid')
  }
  const [, hash, encodedDocument] = match
  if (hash !== hashEncodedDocument(encodedDocument)) {
    throw new PeerDidResolutionError(`Hash is invalid for did: ${parsed.did}`, 'invalidDid')
  }

  const longFormDid = parsed.did
  const shortFormDid = `did:peer:4${hash}`
  const contextDid = resolvedDid ? parseDid(resolvedDid).did : longFormDid
  if (contextDid !== longFormDid && contextDid !== shortFormDid) {
    throw new CredoError(`Did ${contextDid} is not a form of did:peer:4 ${longFormDid}`)
  }

  const didDocumentJson = decodeInputDocument(longFormDid, encodedDocument)

  didDocumentJson.id = contextDid
  // Contextualizing adds the other form to the aliases of the input document
  const otherFormDid = contextDid === longFormDid ? shortFormDid : longFormDid
  didDocumentJson.alsoKnownAs = [...new Set([...((didDocumentJson.alsoKnownAs as string[]) ?? []), otherFormDid])]

  // Populate all verification methods without controller
  const addControllerIfNotPresent = (item: unknown) => {
    if (Array.isArray(item)) {
      item.forEach(addControllerIfNotPresent)
      return
    }

    if (item && typeof item === 'object' && (item as Record<string, unknown>).controller === undefined) {
      ;(item as Record<string, unknown>).controller = contextDid
    }
  }

  addControllerIfNotPresent(didDocumentJson.verificationMethod)
  for (const relationship of VERIFICATION_RELATIONSHIPS) {
    addControllerIfNotPresent(didDocumentJson[relationship])
  }

  try {
    return JsonTransformer.fromJSON(didDocumentJson, DidDocument)
  } catch (error) {
    throw new PeerDidResolutionError(
      `Input document of did ${longFormDid} is not a valid did document: ${error}`,
      'invalidDidDocument',
      { cause: error instanceof Error ? error : undefined }
    )
  }
}

/**
 * Create the short and long form of a new did:peer:4 from its input document.
 *
 * Only for creating a DID: the long form encodes the document as serialized here, so a resolved document that is
 * encoded again can give another DID. Use {@link getLongFormDidPeer4} to get the long form of a resolved document.
 */
export function didDocumentToNumAlgo4Did(didDocument: DidDocument) {
  const didDocumentJson = didDocument.toJSON()

  // Build input document based on did document, without any
  // reference to controller
  const deleteControllerIfPresent = (item: unknown) => {
    if (Array.isArray(item)) {
      for (const method of item) {
        if (method.controller === '#id' || method.controller === didDocument.id) method.controller = undefined
      }
    }
  }
  didDocumentJson.id = undefined
  // Resolution adds the forms of the DID, so only the aliases of the creator are encoded
  const aliases = (didDocumentJson.alsoKnownAs as string[] | undefined)?.filter(
    (alias) => !areEquivalentDidPeer4Forms(alias, didDocument.id)
  )
  didDocumentJson.alsoKnownAs = aliases?.length ? aliases : undefined
  deleteControllerIfPresent(didDocumentJson.verificationMethod)
  deleteControllerIfPresent(didDocumentJson.authentication)
  deleteControllerIfPresent(didDocumentJson.assertionMethod)
  deleteControllerIfPresent(didDocumentJson.keyAgreement)
  deleteControllerIfPresent(didDocumentJson.capabilityDelegation)
  deleteControllerIfPresent(didDocumentJson.capabilityInvocation)

  // Fail here rather than create a did that does not resolve
  const error = getInputDocumentError(didDocumentJson)
  if (error) {
    throw new CredoError(`Input document of a new did:peer:4 is not valid: ${error}`)
  }

  // Construct encoded document by prefixing did document with multicodec prefix for JSON
  const buffer = TypedArrayEncoder.concat([
    VarintEncoder.encode(JSON_MULTICODEC_VARINT),
    TypedArrayEncoder.fromUtf8String(JSON.stringify(didDocumentJson)),
  ])

  const encodedDocument = MultiBaseEncoder.encode(buffer, 'base58btc')

  const shortFormDid = `did:peer:4${hashEncodedDocument(encodedDocument)}`
  const longFormDid = `${shortFormDid}:${encodedDocument}`

  return { shortFormDid, longFormDid }
}
