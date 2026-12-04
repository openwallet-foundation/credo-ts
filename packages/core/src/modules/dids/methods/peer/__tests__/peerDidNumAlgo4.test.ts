import { OutOfBandDidCommService } from '../../../../../../../didcomm/src/modules/oob'
import { outOfBandServiceToNumAlgo4Did } from '../../../../../../../didcomm/src/modules/oob/converters'
import {
  JsonTransformer,
  MultiBaseEncoder,
  MultiHashEncoder,
  TypedArrayEncoder,
  VarintEncoder,
} from '../../../../../utils'
import { DidDocument } from '../../../domain'
import {
  areEquivalentDidPeer4Forms,
  didDocumentToNumAlgo4Did,
  didToNumAlgo4DidDocument,
  getLongFormDidPeer4,
  getShortFormDidPeer4,
} from '../peerDidNumAlgo4'
import didPeer4zQmd8Cp from './__fixtures__/didPeer4zQmd8Cp.json'
import didPeer4zQmUJdJ from './__fixtures__/didPeer4zQmUJdJ.json'

const toLongFormDid = (payload: Uint8Array) => {
  const encodedDocument = MultiBaseEncoder.encode(payload, 'base58btc')
  const hash = MultiBaseEncoder.encode(
    MultiHashEncoder.encode(TypedArrayEncoder.fromUtf8String(encodedDocument), 'sha-256'),
    'base58btc'
  )
  return `did:peer:4${hash}:${encodedDocument}`
}

const inputDocumentToLongFormDid = (inputDocument: unknown) =>
  toLongFormDid(
    TypedArrayEncoder.concat([
      VarintEncoder.encode(0x0200),
      TypedArrayEncoder.fromUtf8String(JSON.stringify(inputDocument)),
    ])
  )

const verificationMethod = {
  id: '#key-1',
  type: 'Ed25519VerificationKey2018',
  publicKeyBase58: 'ByHnpUCFb1vAfh9CFZ8ZkmUZguURW8nSw889hy6rD8L7',
}

describe('peerDidNumAlgo4', () => {
  describe('didToNumAlgo4DidDocument', () => {
    test('transforms method 4 peer did to a did document', async () => {
      expect(didToNumAlgo4DidDocument(didPeer4zQmd8Cp.id).toJSON()).toMatchObject(didPeer4zQmd8Cp)
    })

    it.each([
      { payload: new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80]), code: 'invalidDidDocument' },
      {
        payload: TypedArrayEncoder.concat([VarintEncoder.encode(0x0201), TypedArrayEncoder.fromUtf8String('{}')]),
        code: 'invalidDidDocument',
      },
      // Too short to be an encoded document at all
      { payload: VarintEncoder.encode(0x0200), code: 'invalidDid' },
      {
        payload: TypedArrayEncoder.concat([new Uint8Array([0x80, 0x84, 0x00]), TypedArrayEncoder.fromUtf8String('{}')]),
        code: 'invalidDidDocument',
      },
    ])('rejects malformed JSON multicodec prefix %j', ({ payload, code }) => {
      expect(() => didToNumAlgo4DidDocument(toLongFormDid(payload))).toThrow(expect.objectContaining({ code }))
    })

    it.each([
      { name: 'is not a JSON object', inputDocument: [verificationMethod] },
      { name: 'has an id', inputDocument: { id: 'did:example:123', verificationMethod: [verificationMethod] } },
      {
        name: 'has an absolute verification method id',
        inputDocument: { verificationMethod: [{ ...verificationMethod, id: 'did:example:123#key-1' }] },
      },
      {
        name: 'has an absolute embedded verification method id',
        inputDocument: { authentication: [{ ...verificationMethod, id: 'did:example:123#key-1' }] },
      },
      { name: 'has an alsoKnownAs that is not a list of strings', inputDocument: { alsoKnownAs: 'did:example:123' } },
      { name: 'is not a valid did document', inputDocument: { verificationMethod: 'not-a-list' } },
      {
        name: 'has an absolute service id',
        inputDocument: {
          service: [
            { id: 'did:example:123#service-0', type: 'DIDCommMessaging', serviceEndpoint: 'https://a.example' },
          ],
        },
      },
    ])('rejects an input document that $name', ({ inputDocument }) => {
      expect(() => didToNumAlgo4DidDocument(inputDocumentToLongFormDid(inputDocument))).toThrow(
        expect.objectContaining({ code: 'invalidDidDocument' })
      )
    })

    test('accepts relative identifiers and absolute references in the input document', () => {
      const did = inputDocumentToLongFormDid({
        verificationMethod: [verificationMethod],
        authentication: ['#key-1', 'did:example:123#key-1'],
        service: [{ id: 'didcomm', type: 'DIDCommMessaging', serviceEndpoint: 'https://a.example' }],
      })

      expect(didToNumAlgo4DidDocument(did).authentication).toEqual(['#key-1', 'did:example:123#key-1'])
    })

    test('adds the other form to the alsoKnownAs of the input document', () => {
      const did = inputDocumentToLongFormDid({
        alsoKnownAs: ['did:example:alias'],
        verificationMethod: [verificationMethod],
      })
      const shortFormDid = getShortFormDidPeer4(did)

      expect(didToNumAlgo4DidDocument(did).alsoKnownAs).toEqual(['did:example:alias', shortFormDid])
      const shortFormDocument = didToNumAlgo4DidDocument(did, shortFormDid)
      expect(shortFormDocument.alsoKnownAs).toEqual(['did:example:alias', did])
      expect(getLongFormDidPeer4(shortFormDocument)).toBe(did)
    })

    test('rejects a long form whose hash does not match its document', () => {
      const did = didPeer4zQmUJdJ.id.replace(
        /^did:peer:4z.{46}/,
        `did:peer:4${didPeer4zQmd8Cp.alsoKnownAs[0].slice(10)}`
      )

      expect(() => didToNumAlgo4DidDocument(did)).toThrow(expect.objectContaining({ code: 'invalidDid' }))
    })

    test('contextualizes the long form with the short form in alsoKnownAs', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      const didDocument = didToNumAlgo4DidDocument(longFormDid)

      expect(didDocument.id).toBe(longFormDid)
      expect(didDocument.alsoKnownAs).toEqual([shortFormDid])
    })

    test('contextualizes the short form with the long form in alsoKnownAs', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      const didDocument = didToNumAlgo4DidDocument(longFormDid, shortFormDid)

      expect(didDocument.id).toBe(shortFormDid)
      expect(didDocument.alsoKnownAs).toEqual([longFormDid])
      expect(didDocument.verificationMethod?.map((method) => method.controller)).toEqual(
        didDocument.verificationMethod?.map(() => shortFormDid)
      )
      const [{ id }] = didDocument.verificationMethod ?? []
      expect(didDocument.dereferenceKey(`${shortFormDid}${id}`).id).toBe(id)
    })

    test('derives alsoKnownAs from the hash for a long form DID URL with a colon in its query', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      const didDocument = didToNumAlgo4DidDocument(`${longFormDid}?versionTime=2026-01-01T00:00:00Z`)

      expect(didDocument.id).toBe(longFormDid)
      expect(didDocument.alsoKnownAs).toEqual([shortFormDid])
    })

    test('throws when contextualizing for a DID that is not a form of it', () => {
      expect(() => didToNumAlgo4DidDocument(didPeer4zQmUJdJ.id, didPeer4zQmd8Cp.alsoKnownAs[0])).toThrow(
        /is not a form of did:peer:4/
      )
    })
  })

  describe('getLongFormDidPeer4', () => {
    test('returns the long form of a long or a short form did:peer:4 document', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      expect(getLongFormDidPeer4(didToNumAlgo4DidDocument(longFormDid))).toBe(longFormDid)
      expect(getLongFormDidPeer4(didToNumAlgo4DidDocument(longFormDid, shortFormDid))).toBe(longFormDid)
    })

    test('ignores an alsoKnownAs entry that is not the long form of the short form', () => {
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      expect(getLongFormDidPeer4(new DidDocument({ id: shortFormDid }))).toBeUndefined()
      expect(
        getLongFormDidPeer4(new DidDocument({ id: shortFormDid, alsoKnownAs: [didPeer4zQmd8Cp.id] }))
      ).toBeUndefined()
      expect(getLongFormDidPeer4(new DidDocument({ id: 'did:example:123' }))).toBeUndefined()
    })

    test('ignores an alias with the hash of the short form but another encoded document', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]
      const spoofedLongFormDid = `${shortFormDid}:${didPeer4zQmd8Cp.id.split(':')[3]}`

      expect(
        getLongFormDidPeer4(new DidDocument({ id: shortFormDid, alsoKnownAs: [spoofedLongFormDid] }))
      ).toBeUndefined()
      expect(
        getLongFormDidPeer4(new DidDocument({ id: shortFormDid, alsoKnownAs: [spoofedLongFormDid, longFormDid] }))
      ).toBe(longFormDid)
    })
  })

  describe('didDocumentToNumAlgo4Did', () => {
    test('keeps the aliases of the creator and drops the forms of the did', () => {
      const { longFormDid, shortFormDid } = didDocumentToNumAlgo4Did(
        new DidDocument({
          id: '',
          alsoKnownAs: ['did:example:alias'],
          verificationMethod: [verificationMethod],
        } as never)
      )

      const didDocument = didToNumAlgo4DidDocument(longFormDid)
      expect(didDocument.alsoKnownAs).toEqual(['did:example:alias', shortFormDid])
      expect(didDocumentToNumAlgo4Did(didDocument).longFormDid).toBe(longFormDid)
    })

    test('rejects an input document that the did would not resolve with', () => {
      expect(() =>
        didDocumentToNumAlgo4Did(
          new DidDocument({
            id: '',
            verificationMethod: [{ ...verificationMethod, id: 'did:example:123#key-1' }],
          } as never)
        )
      ).toThrow(/must only have relative identifiers/)
    })

    test('transforms method 4 peer did document to a did', async () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      const didDocument = JsonTransformer.fromJSON(didPeer4zQmUJdJ, DidDocument)

      expect(didDocumentToNumAlgo4Did(didDocument)).toEqual({ longFormDid, shortFormDid })
    })
  })

  describe('getShortFormDidPeer4', () => {
    test('returns the short form of either did:peer:4 form and any other did as is', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]

      expect(getShortFormDidPeer4(longFormDid)).toBe(shortFormDid)
      expect(getShortFormDidPeer4(shortFormDid)).toBe(shortFormDid)
      expect(getShortFormDidPeer4('did:web:example.com')).toBe('did:web:example.com')
    })
  })

  describe('areEquivalentDidPeer4Forms', () => {
    test('treats short and long did:peer:4 encodings of the same document as equivalent', () => {
      const longFormDid = didPeer4zQmUJdJ.id
      const shortFormDid = didPeer4zQmUJdJ.alsoKnownAs[0]
      expect(areEquivalentDidPeer4Forms(longFormDid, shortFormDid)).toBe(true)
      expect(areEquivalentDidPeer4Forms(shortFormDid, longFormDid)).toBe(true)
    })

    test('returns false for unrelated DIDs', () => {
      expect(areEquivalentDidPeer4Forms(didPeer4zQmd8Cp.id, didPeer4zQmUJdJ.id)).toBe(false)
      expect(areEquivalentDidPeer4Forms('did:web:example.com', didPeer4zQmUJdJ.id)).toBe(false)
    })
  })

  describe('outOfBandServiceToNumAlgo4Did', () => {
    test('transforms a did comm service into a valid method 4 did', () => {
      const service = new OutOfBandDidCommService({
        id: '#service-0',
        serviceEndpoint: 'https://example.com/endpoint',
        recipientKeys: ['did:key:z6MkqRYqQiSgvZQdnBytw86Qbs2ZWUkGv22od935YF4s8M7V'],
        routingKeys: ['did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH'],
        accept: ['didcomm/v2', 'didcomm/aip2;env=rfc587'],
      })
      const { longFormDid } = outOfBandServiceToNumAlgo4Did(service)
      const peerDidDocument = didToNumAlgo4DidDocument(longFormDid)

      expect(longFormDid).toBe(
        'did:peer:4zQmUgFc9wpM9XnHRwUMoe7Q2JNR3ohxGi3X7kZSULHUoshW:zqnSoyMuJhPmvnGSRJyrk4V9ENoEdPsCM5bEUsbjb4eT1GHC57x9bT3AqddWsUdCYvtzfkBBhoPrX9gX5ekVX7BNb4ekzP2qTSATWsJdfFSpTtHXzNaK4RUifSvmpjqueV9cqGgdJQtQwy8Nx2UWpLdFPeuDWxWVzkP28tPhDqAnU6b4bht8qRtNMyyf3mSij2Cq3ccJe6HnruCFCEbapB2wUmbBzJBEMyzEFJmM1ghXm21qWjyb5Bq819xXSmAHo2hY8E5e6V2etNSfpi37fVa5zQmqSMPjqAqejP2RM4poF5F4J9ZqitA9LyuEUFnrYjfuYCZGUa2geZfAHAQ9MShXxPkVyMfjgGE4VjfaUjFncxXCcNhoeULJ843s65J4derLxTB9G3V9Lbk5zrjQYNbMWRHH8DtcrCL73vPPV4CmM1FsRquvS6W3j4p8rENxzLKiekrxfn6oMRH32e6AgZokPQn177G5sjaBDyoj5ZRkNdosDEWdN6F8qYp3K5a2hwBeVLLzUm3WpLjty4QAJmNcbKLVwgEhDHWqfzqmnEB1LgBwV1YXsSsbX25gmpP1tKUTYV4k5yErhAemgDRCChBiRS4tk2pDSSwFCEhDZAp75nfUYgZkXDX1pA2bqLfv'
      )
      expect(longFormDid).toBe(peerDidDocument.id)
    })
  })
})
