import { getAgentOptions } from '../../../../tests/helpers'
import { Agent } from '../../../agent/Agent'
import { DidDocumentBuilder, VerificationMethod } from '../../dids'
import { PublicJwk } from '../../kms'

describe('eddsa-jcs-2022 with a verification method embedded in assertionMethod', () => {
  const agent = new Agent(getAgentOptions('jcsEmbeddedMethod'))
  const unsecuredDocument = { '@context': ['https://www.w3.org/ns/credentials/v2'], id: 'urn:example:embedded' }

  beforeAll(async () => {
    await agent.initialize()
  })

  afterAll(async () => {
    await agent.shutdown()
  })

  async function createDid(name: string) {
    const did = `did:web:${name}.example`
    const { keyId, publicJwk } = await agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const verificationMethod = new VerificationMethod({
      id: `${did}#key-1`,
      type: 'JsonWebKey2020',
      controller: did,
      publicKeyJwk: PublicJwk.fromPublicJwk(publicJwk).toJson({ includeKid: false }),
    })
    const keys = [{ didDocumentRelativeKeyId: '#key-1', kmsKeyId: keyId }]

    const importDid = (listing: 'topLevel' | 'embedded') => {
      const builder = new DidDocumentBuilder(did)
      if (listing === 'embedded') builder.addAssertionMethod(verificationMethod)
      else builder.addVerificationMethod(verificationMethod).addAssertionMethod(verificationMethod.id)

      return agent.dids.import({ did, didDocument: builder.build(), keys, overwrite: true })
    }

    return { verificationMethodId: verificationMethod.id, importDid }
  }

  const sign = (verificationMethod: string) =>
    agent.w3cDataIntegrity.createProofOrThrow({
      unsecuredDocument,
      cryptosuite: 'eddsa-jcs-2022',
      proofPurpose: 'assertionMethod',
      verificationMethod,
    })

  test('signs', async () => {
    const { verificationMethodId, importDid } = await createDid('sign')
    await importDid('embedded')

    await expect(sign(verificationMethodId)).resolves.toMatchObject({ created: true })
  })

  test('verifies', async () => {
    const { verificationMethodId, importDid } = await createDid('verify')
    await importDid('topLevel')
    const { proof } = await sign(verificationMethodId)
    await importDid('embedded')

    await expect(
      agent.w3cDataIntegrity.verifyProof({ ...unsecuredDocument, proof }, { expectedProofPurpose: 'assertionMethod' })
    ).resolves.toMatchObject({ verified: true })
  })
})
