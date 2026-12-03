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

export function getAlternativeDidsForNumAlgo4Did(did: string) {
  const match = did.match(LONG_RE)
  if (!match) return
  const [, hash] = match
  return [`did:peer:4${hash}`]
}

/** Short form for a did:peer:4 DID (long or short), or undefined if not num-algo 4. */
export function getDidPeer4ShortFormForEquivalence(did: string): string | undefined {
  if (isShortFormDidPeer4(did)) return did
  if (isLongFormDidPeer4(did)) return getAlternativeDidsForNumAlgo4Did(did)?.[0]
  return undefined
}

/** True when both strings are the same did:peer:4 identity (short vs long encodings). */
export function areEquivalentDidPeer4Forms(a: string, b: string): boolean {
  if (a === b) return true
  const shortA = getDidPeer4ShortFormForEquivalence(a)
  const shortB = getDidPeer4ShortFormForEquivalence(b)
  return Boolean(shortA && shortB && shortA === shortB)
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
 * Decode the input document of a long form did:peer:4. It has no `id` and only relative identifiers, as its DID
 * is not known when it is created.
 *
 * @see https://identity.foundation/peer-did-method-spec/#creating-a-did
 */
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
  if (inputDocumentJson.id !== undefined) {
    throw new PeerDidResolutionError(`Input document of did ${did} must not have an id`, 'invalidDidDocument')
  }

  const items = [
    inputDocumentJson.verificationMethod,
    inputDocumentJson.service,
    ...VERIFICATION_RELATIONSHIPS.map((relationship) => inputDocumentJson[relationship]),
  ].flatMap((value) => (Array.isArray(value) ? value : []))
  for (const item of items) {
    const id = item && typeof item === 'object' ? (item as Record<string, unknown>).id : undefined
    if (typeof id === 'string' && ABSOLUTE_IRI_RE.test(id)) {
      throw new PeerDidResolutionError(
        `Input document of did ${did} must only have relative identifiers, but has '${id}'`,
        'invalidDidDocument'
      )
    }
  }

  return inputDocumentJson
}

/**
 * Decode the document of a long form did:peer:4 and contextualize it for `resolvedDid`, which is either form of
 * the same DID and defaults to the long form.
 *
 * @see https://identity.foundation/peer-did-method-spec/#resolving-a-didpeer4
 */
export function didToNumAlgo4DidDocument(did: string, resolvedDid?: string) {
  const parsed = parseDid(did)

  const match = parsed.did.match(LONG_RE)
  if (!match) {
    throw new PeerDidResolutionError(`Invalid long form algo 4 did:peer: ${parsed.did}`, 'invalidDid')
  }
  const [, hash, encodedDocument] = match
  if (hash !== hashEncodedDocument(encodedDocument)) {
    throw new PeerDidResolutionError(`Hash is invalid for did: ${did}`, 'invalidDid')
  }

  const longFormDid = parsed.did
  const shortFormDid = `did:peer:4${hash}`
  const contextDid = resolvedDid ? parseDid(resolvedDid).did : longFormDid
  if (contextDid !== longFormDid && contextDid !== shortFormDid) {
    throw new CredoError(`Did ${contextDid} is not a form of did:peer:4 ${longFormDid}`)
  }

  const didDocumentJson = decodeInputDocument(longFormDid, encodedDocument)

  didDocumentJson.id = contextDid
  didDocumentJson.alsoKnownAs = [contextDid === longFormDid ? shortFormDid : longFormDid]

  // Populate all verification methods without controller
  const addControllerIfNotPresent = (item: unknown) => {
    if (Array.isArray(item)) item.forEach(addControllerIfNotPresent)

    if (item && typeof item === 'object' && (item as Record<string, unknown>).controller === undefined) {
      ;(item as Record<string, unknown>).controller = contextDid
    }
  }

  addControllerIfNotPresent(didDocumentJson.verificationMethod)
  for (const relationship of VERIFICATION_RELATIONSHIPS) {
    addControllerIfNotPresent(didDocumentJson[relationship])
  }

  const didDocument = JsonTransformer.fromJSON(didDocumentJson, DidDocument)
  return didDocument
}

/**
 * The long form of a resolved did:peer:4 document: its `id`, or for a short form the `alsoKnownAs` entry
 * that hashes to it. Undefined for any other document.
 */
export function getLongFormDidPeer4(didDocument: DidDocument): string | undefined {
  if (isLongFormDidPeer4(didDocument.id)) return didDocument.id
  if (!isShortFormDidPeer4(didDocument.id)) return undefined

  return didDocument.alsoKnownAs?.find(
    (alias) => isLongFormDidPeer4(alias) && areEquivalentDidPeer4Forms(alias, didDocument.id)
  )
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
  didDocumentJson.alsoKnownAs = undefined
  deleteControllerIfPresent(didDocumentJson.verificationMethod)
  deleteControllerIfPresent(didDocumentJson.authentication)
  deleteControllerIfPresent(didDocumentJson.assertionMethod)
  deleteControllerIfPresent(didDocumentJson.keyAgreement)
  deleteControllerIfPresent(didDocumentJson.capabilityDelegation)
  deleteControllerIfPresent(didDocumentJson.capabilityInvocation)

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
