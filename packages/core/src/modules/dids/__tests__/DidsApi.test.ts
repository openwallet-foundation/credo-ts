import {
  createPeerDidDocumentFromServices,
  DidDocument,
  DidDocumentService,
  JsonTransformer,
  type PeerDidCreateOptions,
  PeerDidNumAlgo,
  TypedArrayEncoder,
} from '@credo-ts/core'
import { transformPrivateKeyToPrivateJwk } from '../../../../../askar/src'
import { getAgentOptions } from '../../../../tests/helpers'
import { Agent } from '../../../agent/Agent'
import { DidDocumentRole } from '../domain/DidDocumentRole'
import {
  didDocumentToNumAlgo4Did,
  didToNumAlgo4DidDocument,
  isLongFormDidPeer4,
  isShortFormDidPeer4,
} from '../methods/peer/peerDidNumAlgo4'
import { DidRepository } from '../repository'
import didPeer1zQmY from './__fixtures__/didPeer1zQmY.json'

const agentOptions = getAgentOptions('DidsApi', undefined, undefined, undefined, { requireDidcomm: true })

const agent = new Agent(agentOptions)

describe('DidsApi', () => {
  beforeAll(async () => {
    await agent.initialize()
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  test('import an existing did without providing a did document', async () => {
    // Private key is for public key associated with did:key did
    const privateJwk = transformPrivateKeyToPrivateJwk({
      privateKey: TypedArrayEncoder.fromUtf8String('a-sample-seed-of-32-bytes-in-tot'),
      type: {
        kty: 'OKP',
        crv: 'Ed25519',
      },
    }).privateJwk
    const did = 'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty'
    const importedKey = await agent.kms.importKey({
      privateJwk,
    })

    expect(await agent.dids.getCreatedDids({ did })).toHaveLength(0)

    await agent.dids.import({
      did,
      keys: [
        {
          didDocumentRelativeKeyId: '#z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
          kmsKeyId: importedKey.keyId,
        },
      ],
    })

    const createdDids = await agent.dids.getCreatedDids({
      did,
    })
    expect(createdDids).toHaveLength(1)

    expect(createdDids[0].getTags()).toEqual({
      did,
      legacyUnqualifiedDid: undefined,
      method: 'key',
      methodSpecificIdentifier: 'z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
      role: 'created',
      alternativeDids: undefined,
      recipientKeyFingerprints: [],
    })

    expect(createdDids[0].toJSON()).toMatchObject({
      did,
      didDocument: {
        '@context': [
          'https://www.w3.org/ns/did/v1',
          'https://w3id.org/security/suites/ed25519-2018/v1',
          'https://w3id.org/security/suites/x25519-2019/v1',
        ],
        id: 'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',

        verificationMethod: [
          {
            id: 'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty#z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
            type: 'Ed25519VerificationKey2018',
            controller: 'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
            publicKeyBase58: '5nKwL9aJ9kpnEE1pSsqvLMqDnE1ubeBr4TjzC56roC7b',
          },
        ],

        authentication: [
          'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty#z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
        ],
        assertionMethod: [
          'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty#z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
        ],
        keyAgreement: [
          {
            id: 'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty#z6LSd6ed6s6HGsVsDL9vyx3s1Vi2jQYsX9TqjqVFam2oz776',
            type: 'X25519KeyAgreementKey2019',
            controller: 'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
            publicKeyBase58: '2RUTaZHRBQn87wnATJXuguVYtG1kpYHgrrma6JPHGjLL',
          },
        ],
        capabilityInvocation: [
          'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty#z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
        ],
        capabilityDelegation: [
          'did:key:z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty#z6MkjEayvPpjVJKFLirX8SomBTPDboHm1XSCkUev2M4siQty',
        ],
      },
    })
  })

  test('import an existing did with providing a did document', async () => {
    const did = 'did:peer:0z6Mkhu3G8viiebsWmCiSgWiQoCZrTeuX76oLDow81YNYvJQM'

    expect(await agent.dids.getCreatedDids({ did })).toHaveLength(0)

    await agent.dids.import({
      did,
      didDocument: new DidDocument({
        id: did,
      }),
    })

    const createdDids = await agent.dids.getCreatedDids({
      did,
    })
    expect(createdDids).toHaveLength(1)

    expect(createdDids[0].getTags()).toEqual({
      did,
      legacyUnqualifiedDid: undefined,
      method: 'peer',
      methodSpecificIdentifier: '0z6Mkhu3G8viiebsWmCiSgWiQoCZrTeuX76oLDow81YNYvJQM',
      role: 'created',
      alternativeDids: undefined,
      recipientKeyFingerprints: [],
    })

    expect(createdDids[0].toJSON()).toMatchObject({
      did,
      didDocument: {
        id: did,
      },
    })
  })

  test('can only overwrite if overwrite option is set', async () => {
    const did = 'did:example:123'
    const didDocument = new DidDocument({ id: did })
    const didDocument2 = new DidDocument({
      id: did,
      service: [new DidDocumentService({ id: 'did:example:123#service', type: 'test', serviceEndpoint: 'test' })],
    })

    expect(await agent.dids.getCreatedDids({ did })).toHaveLength(0)

    // First import, should work
    await agent.dids.import({
      did,
      didDocument,
    })

    expect(await agent.dids.getCreatedDids({ did })).toHaveLength(1)
    await expect(
      agent.dids.import({
        did,
        didDocument: didDocument2,
      })
    ).rejects.toThrow(
      "A created did did:example:123 already exists. If you want to override the existing did, set the 'overwrite' option to update the did."
    )

    // Should not have stored the updated record
    const createdDids = await agent.dids.getCreatedDids({ did })
    expect(createdDids[0].didDocument?.service).toBeUndefined()

    // Should work, overwrite is set
    await agent.dids.import({
      did,
      didDocument: didDocument2,
      overwrite: true,
    })

    // Should not have stored the updated record
    const createdDidsOverwrite = await agent.dids.getCreatedDids({ did })
    expect(createdDidsOverwrite[0].didDocument?.service).toHaveLength(1)
  })

  test('findAllByQuery can filter by custom tags', async () => {
    const did = 'did:example:tag-filter'
    const didRepository = agent.context.dependencyManager.resolve(DidRepository)

    await agent.dids.import({
      did,
      didDocument: new DidDocument({ id: did }),
    })

    const didRecord = await didRepository.findCreatedDid(agent.context, did)
    if (!didRecord) throw new Error(`Expected did record ${did} to exist`)

    didRecord.setTags({ domain: 'alice:foo' })
    await didRepository.update(agent.context, didRecord)

    const matching = await agent.dids.findAllByQuery({
      method: 'example',
      role: DidDocumentRole.Created,
      domain: 'alice:foo',
    })

    const nonMatching = await agent.dids.findAllByQuery({
      method: 'example',
      role: DidDocumentRole.Created,
      domain: 'alice:bar',
    })

    expect(matching.some((record) => record.did === did)).toBe(true)
    expect(nonMatching.some((record) => record.did === did)).toBe(false)
  })

  const createPeerDid4Document = async () => {
    const routing = await agent.didcomm.mediationRecipient.getRouting({})
    return createPeerDidDocumentFromServices(
      [
        {
          id: 'didcomm',
          recipientKeys: [routing.recipientKey],
          routingKeys: routing.routingKeys ?? [],
          serviceEndpoint: routing.endpoints[0],
        },
      ],
      true
    )
  }

  test('create and resolve did:peer:4 in short and long form', async () => {
    const { didDocument, keys } = await createPeerDid4Document()

    const result = await agent.dids.create<PeerDidCreateOptions>({
      method: 'peer',
      didDocument,
      options: {
        numAlgo: PeerDidNumAlgo.ShortFormAndLongForm,
        keys,
      },
    })

    const longFormDid = result.didState.did
    const shortFormDid = result.didState.didDocument?.alsoKnownAs
      ? result.didState.didDocument?.alsoKnownAs[0]
      : undefined

    if (!longFormDid) throw new Error('Long form did not defined')
    if (!shortFormDid) throw new Error('Short form did not defined')

    expect(isLongFormDidPeer4(longFormDid)).toBeTruthy()
    expect(isShortFormDidPeer4(shortFormDid)).toBeTruthy()

    const didDocumentFromLongFormDid = await agent.dids.resolveDidDocument(longFormDid)
    const didDocumentFromShortFormDid = await agent.dids.resolveDidDocument(shortFormDid)

    expect(didDocumentFromLongFormDid.id).toBe(longFormDid)
    expect(didDocumentFromLongFormDid.alsoKnownAs).toEqual([shortFormDid])
    expect(didDocumentFromShortFormDid.id).toBe(shortFormDid)
    expect(didDocumentFromShortFormDid.alsoKnownAs).toEqual([longFormDid])
    const verificationMethodIds = (document: DidDocument) =>
      [...(document.authentication ?? []), ...(document.keyAgreement ?? [])].map((method) =>
        typeof method === 'string' ? method : method.id
      )
    expect(verificationMethodIds(didDocumentFromLongFormDid).length).toBeGreaterThan(0)
    expect(verificationMethodIds(didDocumentFromShortFormDid)).toEqual(
      verificationMethodIds(didDocumentFromLongFormDid)
    )

    const createdFromShortFormDid = await agent.dids.resolveCreatedDidDocumentWithKeys(shortFormDid)
    expect(createdFromShortFormDid.didDocument.id).toBe(shortFormDid)

    const [verificationMethodId] = verificationMethodIds(didDocumentFromLongFormDid)
    const fragment = verificationMethodId.slice(verificationMethodId.indexOf('#'))
    for (const did of [shortFormDid, longFormDid]) {
      const { verificationMethod } = await agent.dids.resolveVerificationMethodFromCreatedDidRecord(`${did}${fragment}`)
      expect(verificationMethod.id).toBe(verificationMethodId)
    }
  })

  test('import of a did:peer:4 requires the long form, and its document is resolved from it', async () => {
    const { didDocument } = await createPeerDid4Document()
    const { longFormDid, shortFormDid } = didDocumentToNumAlgo4Did(didDocument)
    const decodedDidDocument = didToNumAlgo4DidDocument(longFormDid)

    await expect(agent.dids.import({ did: shortFormDid })).rejects.toThrow(/Import the long form instead/)
    await expect(
      agent.dids.import({ did: shortFormDid, didDocument: new DidDocument({ id: shortFormDid }) })
    ).rejects.toThrow(/Import the long form instead/)

    // The did:peer resolver does not allow a stored document, so the one encoded in the did replaces a supplied one
    await agent.dids.import({ did: longFormDid, didDocument: new DidDocument({ id: longFormDid }) })

    const [didRecord] = await agent.dids.getCreatedDids({ did: longFormDid })
    expect(didRecord.did).toBe(longFormDid)
    expect(didRecord.didDocument?.toJSON()).toEqual(decodedDidDocument.toJSON())
    expect(didRecord.getTags()).toMatchObject({
      alternativeDids: [shortFormDid],
      recipientKeyFingerprints: decodedDidDocument.allDidCommRecipientKeys.map((key) => key.fingerprint),
    })
    expect(didRecord.getTags().recipientKeyFingerprints).not.toHaveLength(0)

    const { didDocument: createdFromLongFormDid } = await agent.dids.resolveCreatedDidDocumentWithKeys(longFormDid)
    expect(createdFromLongFormDid.toJSON()).toEqual(decodedDidDocument.toJSON())
    const { didDocument: createdFromShortFormDid } = await agent.dids.resolveCreatedDidDocumentWithKeys(shortFormDid)
    expect(createdFromShortFormDid.id).toBe(shortFormDid)

    // A short form must not reach the stored long form through its tag
    for (const options of [
      { overwrite: true },
      { overwrite: true, didDocument: new DidDocument({ id: shortFormDid }) },
    ]) {
      await expect(agent.dids.import({ did: shortFormDid, ...options })).rejects.toThrow(/Import the long form instead/)
    }
    const [unchangedDidRecord] = await agent.dids.getCreatedDids({ did: shortFormDid })
    expect(unchangedDidRecord.id).toBe(didRecord.id)
    expect(unchangedDidRecord.getTags().alternativeDids).toEqual([shortFormDid])
  })

  test('import of a did:peer numalgo 1 stores the supplied document, which it resolves from', async () => {
    const didDocument = JsonTransformer.fromJSON(didPeer1zQmY, DidDocument)

    await agent.dids.import({ did: didDocument.id, didDocument })

    const { didDocument: createdDidDocument } = await agent.dids.resolveCreatedDidDocumentWithKeys(didDocument.id)
    expect(createdDidDocument.toJSON()).toEqual(didDocument.toJSON())
  })

  test('import of an alternative form of a created did is refused', async () => {
    const did = 'did:example:record-form'
    const alternativeDid = 'did:example:alternative-form'
    await agent.context.resolve(DidRepository).storeCreatedDid(agent.context, {
      did,
      didDocument: new DidDocument({ id: did }),
      tags: { alternativeDids: [alternativeDid] },
    })

    await expect(
      agent.dids.import({ did: alternativeDid, didDocument: new DidDocument({ id: alternativeDid }), overwrite: true })
    ).rejects.toThrow(`Did ${alternativeDid} is another form of the created did ${did}. Import ${did} instead.`)

    const [didRecord] = await agent.dids.getCreatedDids({ did })
    expect(didRecord.getTags().alternativeDids).toEqual([alternativeDid])
  })
})
