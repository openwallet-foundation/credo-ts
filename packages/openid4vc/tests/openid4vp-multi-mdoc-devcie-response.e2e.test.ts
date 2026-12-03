import { Kms, Mdoc, MdocDeviceResponse } from '@credo-ts/core'
import { InMemoryWalletModule } from '../../../tests/InMemoryWalletModule'
import { addTrustedCertificates } from '../../core/tests'
import { OpenId4VcModule, OpenId4VcVerificationSessionState, type OpenId4VcVerifierModuleConfigOptions } from '../src'
import type { AgentType } from './utils'
import { createAgentFromModules } from './utils'

const baseUrl = 'https://credo.com/oid4vp'

// Create ISO 18013-5 compliant root and leaf certificates
const getNextMonth = () => {
  const now = new Date()
  let nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  if (now.getMonth() === 11) {
    nextMonth = new Date(now.getFullYear() + 1, 0, 1)
  }
  return nextMonth
}

describe('OpenId4Vc', () => {
  let verifier: AgentType<{
    openid4vc: OpenId4VcModule<undefined, OpenId4VcVerifierModuleConfigOptions>
  }>

  beforeEach(async () => {
    verifier = (await createAgentFromModules({
      openid4vc: new OpenId4VcModule({
        verifier: {
          baseUrl,
        },
      }),
      inMemory: new InMemoryWalletModule(),
    })) as unknown as typeof verifier
  })

  afterEach(async () => {
    await verifier.agent.shutdown()
  })

  it('can succesfully verify a device response containing multiple mdoc documents', async () => {
    const openid4vcVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const certificate = await verifier.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
      ),
      issuer: {
        commonName: 'Credo',
        countryName: 'Country',
      },
      extensions: {
        subjectAlternativeName: {
          name: [{ type: 'dns', value: 'credo.com' }],
        },
      },
    })
    addTrustedCertificates(verifier.agent.config, certificate.toString('pem'))

    const holderKey = Kms.PublicJwk.fromPublicJwk(
      (
        await verifier.agent.kms.createKey({
          type: {
            kty: 'EC',
            crv: 'P-256',
          },
        })
      ).publicJwk
    )
    const mdocOne = await verifier.agent.mdoc.sign({
      docType: 'one',
      validityInfo: { validUntil: getNextMonth() },
      holderKey,
      issuerCertificate: certificate,
      namespaces: {
        one: {
          name: 'hello',
        },
      },
    })

    const holderKey2 = Kms.PublicJwk.fromPublicJwk(
      (
        await verifier.agent.kms.createKey({
          type: {
            kty: 'EC',
            crv: 'P-256',
          },
        })
      ).publicJwk
    )

    const mdocTwo = await verifier.agent.mdoc.sign({
      docType: 'two',
      holderKey: holderKey2,
      validityInfo: { validUntil: getNextMonth() },
      issuerCertificate: certificate,
      namespaces: {
        two: {
          notName: 'notHello',
        },
      },
    })
    mdocOne.deviceKeyId = holderKey.keyId
    mdocTwo.deviceKeyId = holderKey2.keyId

    const { verificationSession } = await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
      verifierId: openid4vcVerifier.verifierId,
      requestSigner: {
        method: 'x5c',
        x5c: [certificate],
      },
      expectedOrigins: ['https://credo.com'],
      responseMode: 'dc_api',
      version: 'v1.draft24',
      presentationExchange: {
        definition: {
          id: 'random',
          input_descriptors: [
            {
              id: 'one',
              constraints: {
                limit_disclosure: 'required',
                fields: [
                  {
                    path: ["$['one']['name']"],
                    intent_to_retain: false,
                  },
                ],
              },
            },
            {
              id: 'two',
              constraints: {
                limit_disclosure: 'required',
                fields: [
                  {
                    path: ["$['two']['notName']"],
                    intent_to_retain: false,
                  },
                ],
              },
            },
          ],
        },
      },
    })

    const deviceResponse = await MdocDeviceResponse.createDeviceResponse(verifier.agent.context, {
      mdocs: [mdocOne, mdocTwo],
      sessionTranscriptOptions: {
        type: 'openId4VpDcApiDraft24',
        clientId: verificationSession.requestPayload.client_id as string,
        origin: 'https://credo.com',
        verifierGeneratedNonce: verificationSession.requestPayload.nonce,
      },
      documentRequests: [
        { docType: 'one', nameSpaces: { one: { name: false } } },
        { docType: 'two', nameSpaces: { two: { notName: false } } },
      ],
    })

    await deviceResponse.verify(verifier.agent.context, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('pem')] }],
      sessionTranscriptOptions: {
        type: 'openId4VpDcApiDraft24',
        clientId: verificationSession.requestPayload.client_id as string,
        origin: 'https://credo.com',
        verifierGeneratedNonce: verificationSession.requestPayload.nonce,
      },
    })

    const verified = await verifier.agent.openid4vc.verifier.verifyAuthorizationResponse({
      verificationSessionId: verificationSession.id,
      authorizationResponse: {
        vp_token: deviceResponse.encoded,
        presentation_submission: {
          id: 'submission_id',
          definition_id: 'random',
          descriptor_map: [
            { id: 'one', format: 'mso_mdoc', path: '$' },
            { id: 'two', format: 'mso_mdoc', path: '$' },
          ],
        },
      },
      origin: 'https://credo.com',
    })

    expect(verified.verificationSession.state).toEqual(OpenId4VcVerificationSessionState.ResponseVerified)
  })

  it('does not verify when a device response with multiple documents does not match the presentation definition', async () => {
    const openid4vcVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const certificate = await verifier.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
      ),
      issuer: {
        commonName: 'Credo',
        countryName: 'Country',
      },
      extensions: {
        subjectAlternativeName: {
          name: [{ type: 'dns', value: 'credo.com' }],
        },
      },
    })
    addTrustedCertificates(verifier.agent.config, certificate)

    const holderKey = Kms.PublicJwk.fromPublicJwk(
      (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
    )
    const mdocOne = await verifier.agent.mdoc.sign({
      docType: 'one',
      validityInfo: { validUntil: getNextMonth() },
      holderKey,
      issuerCertificate: certificate,
      namespaces: {
        one: {
          name: 'hello',
        },
      },
    })
    mdocOne.deviceKeyId = holderKey.keyId

    const holderKey2 = Kms.PublicJwk.fromPublicJwk(
      (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
    )
    const mdocTwo = await verifier.agent.mdoc.sign({
      docType: 'two',
      validityInfo: { validUntil: getNextMonth() },
      holderKey: holderKey2,
      issuerCertificate: certificate,
      namespaces: {
        two: {
          notName: 'notHello',
        },
      },
    })
    mdocTwo.deviceKeyId = holderKey2.keyId

    const { verificationSession } = await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
      verifierId: openid4vcVerifier.verifierId,
      requestSigner: {
        method: 'x5c',
        x5c: [certificate],
      },
      expectedOrigins: ['https://credo.com'],
      responseMode: 'dc_api',
      version: 'v1.draft24',
      presentationExchange: {
        definition: {
          id: 'random',
          input_descriptors: [
            {
              id: 'one',
              constraints: {
                limit_disclosure: 'required',
                fields: [
                  {
                    path: ["$['one']['name']"],
                    intent_to_retain: false,
                  },
                ],
              },
            },
            {
              id: 'two',
              constraints: {
                limit_disclosure: 'required',
                fields: [
                  {
                    // Path does match with mdoc
                    path: ["$['two']['notNameNotName']"],
                    intent_to_retain: false,
                  },
                ],
              },
            },
          ],
        },
      },
    })

    const deviceResponse = await MdocDeviceResponse.createDeviceResponse(verifier.agent.context, {
      mdocs: [mdocOne, mdocTwo],
      sessionTranscriptOptions: {
        type: 'openId4VpDcApiDraft24',
        clientId: verificationSession.requestPayload.client_id as string,
        origin: 'https://credo.com',
        verifierGeneratedNonce: verificationSession.requestPayload.nonce,
      },
      documentRequests: [
        { docType: 'one', nameSpaces: { one: { name: false } } },
        { docType: 'two', nameSpaces: { two: { notName: false } } },
      ],
    })

    await expect(
      verifier.agent.openid4vc.verifier.verifyAuthorizationResponse({
        verificationSessionId: verificationSession.id,
        authorizationResponse: {
          vp_token: deviceResponse.encoded,
          presentation_submission: {
            id: 'submission_id',
            definition_id: 'random',
            descriptor_map: [
              { id: 'one', format: 'mso_mdoc', path: '$' },
              { id: 'two', format: 'mso_mdoc', path: '$' },
            ],
          },
        },
        origin: 'https://credo.com',
      })
    ).rejects.toThrow()
  })

  it.each([
    { mdocTwoIssuer: 'one', expectValid: false },
    { mdocTwoIssuer: 'two', expectValid: true },
  ] as const)(
    'verifies each document with the trusted certificates for its own doc type (mdoc two issued by $mdocTwoIssuer)',
    async ({ mdocTwoIssuer, expectValid }) => {
      const openid4vcVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

      const createCertificate = async () =>
        verifier.agent.x509.createCertificate({
          authorityKey: Kms.PublicJwk.fromPublicJwk(
            (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
          ),
          issuer: {
            commonName: 'Credo',
            countryName: 'Country',
          },
          extensions: {
            subjectAlternativeName: {
              name: [{ type: 'dns', value: 'credo.com' }],
            },
          },
        })

      const certificateOne = await createCertificate()
      const certificateTwo = await createCertificate()

      // Only the issuer of doc type 'two' is trusted for doc type 'two'
      verifier.agent.config.setTrustedIssuersForVerification(async (_agentContext, { signer, verification }) => {
        if (signer.method !== 'x509') return undefined
        if (verification.type !== 'openId4VpCredential' || !(verification.credential instanceof Mdoc)) {
          return { trustedIssuers: [] }
        }
        const certificate = verification.credential.docType === 'one' ? certificateOne : certificateTwo
        return { trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('pem')] }] }
      })

      const holderKey = Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
      )
      const mdocOne = await verifier.agent.mdoc.sign({
        docType: 'one',
        validityInfo: { validUntil: getNextMonth() },
        holderKey,
        issuerCertificate: certificateOne,
        namespaces: {
          one: {
            name: 'hello',
          },
        },
      })
      mdocOne.deviceKeyId = holderKey.keyId

      const holderKey2 = Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { crv: 'P-256', kty: 'EC' } })).publicJwk
      )
      const mdocTwo = await verifier.agent.mdoc.sign({
        docType: 'two',
        validityInfo: { validUntil: getNextMonth() },
        holderKey: holderKey2,
        issuerCertificate: mdocTwoIssuer === 'one' ? certificateOne : certificateTwo,
        namespaces: {
          two: {
            notName: 'notHello',
          },
        },
      })
      mdocTwo.deviceKeyId = holderKey2.keyId

      const { verificationSession } = await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openid4vcVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [certificateOne],
        },
        expectedOrigins: ['https://credo.com'],
        responseMode: 'dc_api',
        version: 'v1.draft24',
        presentationExchange: {
          definition: {
            id: 'random',
            input_descriptors: [
              {
                id: 'one',
                constraints: {
                  limit_disclosure: 'required',
                  fields: [
                    {
                      path: ["$['one']['name']"],
                      intent_to_retain: false,
                    },
                  ],
                },
              },
              {
                id: 'two',
                constraints: {
                  limit_disclosure: 'required',
                  fields: [
                    {
                      path: ["$['two']['notName']"],
                      intent_to_retain: false,
                    },
                  ],
                },
              },
            ],
          },
        },
      })

      const deviceResponse = await MdocDeviceResponse.createDeviceResponse(verifier.agent.context, {
        mdocs: [mdocOne, mdocTwo],
        sessionTranscriptOptions: {
          type: 'openId4VpDcApiDraft24',
          clientId: verificationSession.requestPayload.client_id as string,
          origin: 'https://credo.com',
          verifierGeneratedNonce: verificationSession.requestPayload.nonce,
        },
        documentRequests: [
          { docType: 'one', nameSpaces: { one: { name: false } } },
          { docType: 'two', nameSpaces: { two: { notName: false } } },
        ],
      })

      const verified = verifier.agent.openid4vc.verifier.verifyAuthorizationResponse({
        verificationSessionId: verificationSession.id,
        authorizationResponse: {
          vp_token: deviceResponse.encoded,
          presentation_submission: {
            id: 'submission_id',
            definition_id: 'random',
            descriptor_map: [
              { id: 'one', format: 'mso_mdoc', path: '$' },
              { id: 'two', format: 'mso_mdoc', path: '$' },
            ],
          },
        },
        origin: 'https://credo.com',
      })

      if (expectValid) {
        expect((await verified).verificationSession.state).toEqual(OpenId4VcVerificationSessionState.ResponseVerified)
      } else {
        await expect(verified).rejects.toThrow(
          'Mdoc with doctype two is not valid - Error: No trusted certificate was found'
        )
      }
    }
  )
})
