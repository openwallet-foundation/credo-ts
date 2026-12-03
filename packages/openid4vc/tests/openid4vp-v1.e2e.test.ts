import {
  asArray,
  ClaimFormat,
  DateOnly,
  type DcqlQuery,
  type GetTrustedIssuersForVerification,
  JsonEncoder,
  Kms,
  MdocDeviceResponse,
  MdocRecord,
  parseDid,
  type SdJwtVc,
  SdJwtVcRecord,
  type SdJwtVcWithTypeMetadataChain,
  TypedArrayEncoder,
  type VerificationSigner,
  W3cCredential,
  W3cCredentialRecord,
  W3cCredentialSubject,
  W3cIssuer,
  W3cV2Credential,
  W3cV2CredentialRecord,
  W3cV2CredentialSubject,
  W3cV2Issuer,
  type W3cV2SdJwtVerifiablePresentation,
  w3cDate,
  X509ExtendedKeyUsage,
  X509KeyUsage,
  X509Service,
} from '@credo-ts/core'
import { decodeJwt, Oauth2ErrorCodes, Oauth2ServerErrorResponseError } from '@openid4vc/oauth2'
import express, { type Express } from 'express'
import nock from 'nock'
import { filter, firstValueFrom } from 'rxjs'
import { InMemoryWalletModule } from '../../../tests/InMemoryWalletModule'
import { setupNockToExpress } from '../../../tests/nockToExpress'
import { addTrustedCertificates, trustDids } from '../../core/tests'
import { TenantsModule } from '../../tenants/src'
import { TenantSessionCoordinator } from '../../tenants/src/context/TenantSessionCoordinator'
import {
  OpenId4VcModule,
  OpenId4VcVerificationSessionRepository,
  OpenId4VcVerificationSessionState,
  type OpenId4VcVerificationSessionStateChangedEvent,
  type OpenId4VcVerificationTypes,
  OpenId4VcVerifierEvents,
  type OpenId4VcVerifierModuleConfigOptions,
  type OpenId4VpAuthorizationRequestPayload,
  type OpenId4VpVerifiedAuthorizationResponseHandler,
  OpenId4VpVerifierService,
  Openid4vpAuthorizationRequestError,
} from '../src'
import { getOid4vcCallbacks } from '../src/shared/callbacks'
import { getThumbprintKid } from '../src/shared/utils'
import type { AgentType, TenantType } from './utils'
import { createAgentFromModules, createTenantForAgent, waitForVerificationSessionRecordSubject } from './utils'
import { openBadgeDcqlQuery, universityDegreeDcqlQuery } from './utilsVp'

const serverPort = 1234
const baseUrl = `http://localhost:${serverPort}`
const verificationBaseUrl = `${baseUrl}/oid4vp`

// Create ISO 18013-5 compliant root and leaf certificates
const getNextMonth = () => {
  const now = new Date()
  let nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  if (now.getMonth() === 11) {
    nextMonth = new Date(now.getFullYear() + 1, 0, 1)
  }
  return nextMonth
}

const getLastMonth = () => {
  const now = new Date()
  let lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  if (now.getMonth() === 0) {
    lastMonth = new Date(now.getFullYear() - 1, 0, 1)
  }
  return lastMonth
}

/** A `kms.decrypt` call with the key agreement key `keyId` in `backend`. */
const decryptedWith = (keyId: string | undefined, backend: string | undefined) =>
  expect.objectContaining({
    backend,
    key: expect.objectContaining({ keyAgreement: expect.objectContaining({ keyId }) }),
  })

describe('OpenID4VP 1.0', () => {
  let expressApp: Express
  let clearNock: () => void

  let holder: AgentType<{
    openid4vc: OpenId4VcModule
    tenants: TenantsModule<{ openid4vc: OpenId4VcModule }>
  }>
  let holder1: TenantType

  let verifier: AgentType<{
    openid4vc: OpenId4VcModule<undefined, OpenId4VcVerifierModuleConfigOptions>
    tenants: TenantsModule<{ openid4vc: OpenId4VcModule<undefined, OpenId4VcVerifierModuleConfigOptions> }>
  }>
  let verifier1: TenantType
  let verifier2: TenantType

  // Only set by the tests of the handler
  let verifiedAuthorizationResponseHandler: OpenId4VpVerifiedAuthorizationResponseHandler | undefined

  beforeEach(async () => {
    expressApp = express()
    verifiedAuthorizationResponseHandler = undefined

    holder = (await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule(),
        inMemory: new InMemoryWalletModule(),
        tenants: new TenantsModule(),
      },
      '96213c3d7fc8d4d6754c7a0fd969598e',
      global.fetch,
      {
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [
              `-----BEGIN CERTIFICATE-----
MIIBdTCCARugAwIBAgIUHsSmbGuWAVZVXjqoidqAVClGx4YwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQR2VybWFuIFJlZ2lzdHJhcjAeFw0yNTAzMzAxOTU4NTFaFw0y
NjAzMzAxOTU4NTFaMBsxGTAXBgNVBAMMEEdlcm1hbiBSZWdpc3RyYXIwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAASQWCESFd0Ywm9sK87XxqxDP4wOAadEKgcZFVX7
npe3ALFkbjsXYZJsTGhVp0+B5ZtUao2NsyzJCKznPwTz2wJcoz0wOzAaBgNVHREE
EzARgg9mdW5rZS13YWxsZXQuZGUwHQYDVR0OBBYEFMxnKLkGifbTKrxbGXcFXK6R
FQd3MAoGCCqGSM49BAMCA0gAMEUCIQD4RiLJeuVDrEHSvkPiPfBvMxAXRC6PuExo
pUGCFdfNLQIgHGSa5u5ZqUtCrnMiaEageO71rjzBlov0YUH4+6ELioY=
-----END CERTIFICATE-----`,
            ],
          },
        ],
        // Trusts the dids the verifier tenants sign requests with, resolved lazily as they're created later
        getTrustedIssuersForVerification: (agentContext, options) =>
          trustDids(verifier1.did, verifier2.did)(agentContext, options),
      }
    )) as unknown as typeof holder
    holder1 = await createTenantForAgent(holder.agent, 'hTenant1')

    verifier = (await createAgentFromModules(
      {
        openid4vc: new OpenId4VcModule({
          app: expressApp,
          verifier: {
            baseUrl: verificationBaseUrl,
            verifiedAuthorizationResponseHandler: (options) => verifiedAuthorizationResponseHandler?.(options),
          },
        }),
        inMemory: new InMemoryWalletModule(),
        tenants: new TenantsModule(),
      },
      '96213c3d7fc8d4d6754c7a0fd969598f',
      global.fetch,
      {
        // The verifier issues the credentials itself. Set in the init config so the verifier tenants inherit it.
        getTrustedIssuersForVerification: (agentContext, options) => trustDids(verifier.did)(agentContext, options),
      }
    )) as unknown as typeof verifier
    verifier1 = await createTenantForAgent(verifier.agent, 'vTenant1')
    verifier2 = await createTenantForAgent(verifier.agent, 'vTenant2')

    clearNock = setupNockToExpress(baseUrl, expressApp)
  })

  afterEach(async () => {
    clearNock()

    await holder.agent.shutdown()
    await verifier.agent.shutdown()
  })

  it('e2e flow with tenants, verifier endpoints verifying a jwt-vc', async () => {
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })
    const verifierTenant1 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier1.tenantId })
    const verifierTenant2 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier2.tenantId })

    const openIdVerifierTenant1 = await verifierTenant1.openid4vc.verifier.createVerifier()
    const openIdVerifierTenant2 = await verifierTenant2.openid4vc.verifier.createVerifier()

    const signedCredential1 = await verifier.agent.w3cCredentials.signCredential({
      format: ClaimFormat.JwtVc,
      credential: new W3cCredential({
        type: ['VerifiableCredential', 'OpenBadgeCredential'],
        issuer: new W3cIssuer({ id: verifier.did }),
        credentialSubject: new W3cCredentialSubject({ id: holder1.did }),
        issuanceDate: w3cDate(Date.now()),
      }),
      alg: Kms.KnownJwaSignatureAlgorithms.EdDSA,
      verificationMethod: verifier.verificationMethod.id,
    })

    const signedCredential2 = await verifier.agent.w3cCredentials.signCredential({
      format: ClaimFormat.JwtVc,
      credential: new W3cCredential({
        type: ['VerifiableCredential', 'UniversityDegreeCredential'],
        issuer: new W3cIssuer({ id: verifier.did }),
        credentialSubject: new W3cCredentialSubject({ id: holder1.did }),
        issuanceDate: w3cDate(Date.now()),
      }),
      alg: Kms.KnownJwaSignatureAlgorithms.EdDSA,
      verificationMethod: verifier.verificationMethod.id,
    })

    await holderTenant.w3cCredentials.store({ record: W3cCredentialRecord.fromCredential(signedCredential1) })
    await holderTenant.w3cCredentials.store({ record: W3cCredentialRecord.fromCredential(signedCredential2) })

    const { authorizationRequest: authorizationRequestUri1, verificationSession: verificationSession1 } =
      await verifierTenant1.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifierTenant1.verifierId,
        requestSigner: {
          method: 'did',
          didUrl: verifier1.verificationMethod.id,
        },
        dcql: {
          query: openBadgeDcqlQuery,
        },
        version: 'v1',
      })

    expect(authorizationRequestUri1).toEqual(
      `openid4vp://?client_id=decentralized_identifier%3A${encodeURIComponent(verifier1.did)}&request_uri=${encodeURIComponent(
        verificationSession1.authorizationRequestUri as string
      )}`
    )

    const { authorizationRequest: authorizationRequestUri2, verificationSession: verificationSession2 } =
      await verifierTenant2.openid4vc.verifier.createAuthorizationRequest({
        requestSigner: {
          method: 'did',
          didUrl: verifier2.verificationMethod.id,
        },
        dcql: {
          query: universityDegreeDcqlQuery,
        },
        verifierId: openIdVerifierTenant2.verifierId,
        version: 'v1',
      })

    expect(authorizationRequestUri2).toEqual(
      `openid4vp://?client_id=decentralized_identifier%3A${encodeURIComponent(verifier2.did)}&request_uri=${encodeURIComponent(
        verificationSession2.authorizationRequestUri as string
      )}`
    )

    await verifierTenant1.endSession()
    await verifierTenant2.endSession()

    const resolvedProofRequest1 =
      await holderTenant.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequestUri1)

    expect(resolvedProofRequest1.dcql?.queryResult).toMatchObject({
      can_be_satisfied: true,
      credential_matches: {
        OpenBadgeCredentialDescriptor: {
          success: true,
          valid_credentials: [
            {
              record: {
                credentialInstances: [
                  {
                    credential: expect.stringContaining('ey'),
                  },
                ],
              },
            },
          ],
        },
      },
    })

    // biome-ignore lint/suspicious/noExplicitAny: no explanation
    const validCredential: any =
      resolvedProofRequest1.dcql?.queryResult.credential_matches.OpenBadgeCredentialDescriptor.valid_credentials?.[0]

    expect((validCredential.record as W3cCredentialRecord).firstCredential.type).toEqual([
      'VerifiableCredential',
      'OpenBadgeCredential',
    ])

    const resolvedProofRequest2 =
      await holderTenant.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequestUri2)

    expect(resolvedProofRequest2.dcql?.queryResult).toMatchObject({
      can_be_satisfied: true,
      credential_matches: {
        UniversityDegree: {
          success: true,
          valid_credentials: [
            {
              record: {
                credentialInstances: [
                  {
                    credential: expect.stringContaining('ey'),
                  },
                ],
              },
            },
          ],
        },
      },
    })

    // biome-ignore lint/suspicious/noExplicitAny: no explanation
    const validCredential2: any =
      resolvedProofRequest2.dcql?.queryResult.credential_matches.UniversityDegree.valid_credentials?.[0]

    expect((validCredential2.record as W3cCredentialRecord).firstCredential.type).toEqual([
      'VerifiableCredential',
      'UniversityDegreeCredential',
    ])

    if (!resolvedProofRequest1.dcql || !resolvedProofRequest2.dcql) {
      throw new Error('dcql not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedProofRequest1.dcql.queryResult
    )

    const { authorizationResponsePayload: authorizationREsponsePayload1, serverResponse: serverResponse1 } =
      await holderTenant.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedProofRequest1.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
      })

    expect(authorizationREsponsePayload1).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
      },
    })
    expect(serverResponse1).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    const verifierTenant1_2 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier1.tenantId })
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifierTenant1_2.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession1.id,
    })

    const { dcql } = await verifierTenant1_2.openid4vc.verifier.getVerifiedAuthorizationResponse(
      verificationSession1.id
    )
    expect(dcql).toMatchObject({
      query: openBadgeDcqlQuery,
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            verifiableCredential: [
              {
                type: ['VerifiableCredential', 'OpenBadgeCredential'],
                credentialSubject: {
                  id: holder1.did,
                },
              },
            ],
          },
        ],
      },
    })

    const selectedCredentials2 = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedProofRequest2.dcql.queryResult
    )

    const { serverResponse: serverResponse2 } = await holderTenant.openid4vc.holder.acceptOpenId4VpAuthorizationRequest(
      {
        authorizationRequestPayload: resolvedProofRequest2.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials2,
        },
      }
    )
    expect(serverResponse2).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    const verifierTenant2_2 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier2.tenantId })
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifierTenant2_2.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession2.id,
    })
    const { dcql: dcql2 } = await verifierTenant2_2.openid4vc.verifier.getVerifiedAuthorizationResponse(
      verificationSession2.id
    )

    expect(dcql2).toMatchObject({
      query: universityDegreeDcqlQuery,
      presentations: {
        UniversityDegree: [
          {
            verifiableCredential: [
              {
                type: ['VerifiableCredential', 'UniversityDegreeCredential'],
                credentialSubject: {
                  id: holder1.did,
                },
              },
            ],
          },
        ],
      },
    })
  })

  it('e2e flow with tenants, verifier endpoints verifying a W3C V2 SD-JWT', async () => {
    const holderTenant = await holder.agent.modules.tenants.getTenantAgent({ tenantId: holder1.tenantId })
    const verifierTenant1 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier1.tenantId })
    const verifierTenant2 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier2.tenantId })

    const openIdVerifierTenant1 = await verifierTenant1.modules.openid4vc.verifier.createVerifier()
    const openIdVerifierTenant2 = await verifierTenant2.modules.openid4vc.verifier.createVerifier()

    const signedCredential1 = await verifier.agent.w3cV2Credentials.signCredential({
      format: ClaimFormat.SdJwtW3cVc,
      credential: new W3cV2Credential({
        type: ['VerifiableCredential', 'OpenBadgeCredential'],
        issuer: new W3cV2Issuer({ id: verifier.did }),
        credentialSubject: new W3cV2CredentialSubject({ id: holder1.did, name: 'Hello' }),
        validFrom: w3cDate(Date.now()),
      }),
      alg: Kms.KnownJwaSignatureAlgorithms.EdDSA,
      verificationMethod: verifier.verificationMethod.id,
      disclosureFrame: {
        credentialSubject: {
          _sd: ['name'],
        },
      },
      holder: { method: 'did', didUrl: holder1.kid },
    })

    const signedCredential2 = await verifier.agent.w3cV2Credentials.signCredential({
      format: ClaimFormat.SdJwtW3cVc,
      credential: new W3cV2Credential({
        type: ['VerifiableCredential', 'UniversityDegreeCredential'],
        issuer: new W3cV2Issuer({ id: verifier.did }),
        credentialSubject: new W3cV2CredentialSubject({ id: holder1.did, name: 'World' }),
        issuanceDate: w3cDate(Date.now()),
      }),
      alg: Kms.KnownJwaSignatureAlgorithms.EdDSA,
      verificationMethod: verifier.verificationMethod.id,
      disclosureFrame: {
        credentialSubject: {
          _sd: ['name'],
        },
      },
      holder: { method: 'did', didUrl: holder1.kid },
    })

    await holderTenant.w3cV2Credentials.store({ record: W3cV2CredentialRecord.fromCredential(signedCredential1) })
    await holderTenant.w3cV2Credentials.store({ record: W3cV2CredentialRecord.fromCredential(signedCredential2) })

    const { authorizationRequest: authorizationRequestUri1, verificationSession: verificationSession1 } =
      await verifierTenant1.modules.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifierTenant1.verifierId,
        requestSigner: {
          method: 'did',
          didUrl: verifier1.verificationMethod.id,
        },
        dcql: {
          query: {
            credentials: [
              {
                id: 'OpenBadgeCredentialDescriptor',
                format: 'vc+sd-jwt',
                meta: {
                  type_values: [['OpenBadgeCredential']],
                },
                claims: [
                  {
                    path: ['credentialSubject', 'name'],
                  },
                ],
              },
            ],
          },
        },
        version: 'v1',
      })

    expect(authorizationRequestUri1).toEqual(
      `openid4vp://?client_id=decentralized_identifier%3A${encodeURIComponent(verifier1.did)}&request_uri=${encodeURIComponent(
        verificationSession1.authorizationRequestUri as string
      )}`
    )

    const { authorizationRequest: authorizationRequestUri2, verificationSession: verificationSession2 } =
      await verifierTenant2.modules.openid4vc.verifier.createAuthorizationRequest({
        requestSigner: {
          method: 'did',
          didUrl: verifier2.verificationMethod.id,
        },
        dcql: {
          query: {
            credentials: [
              {
                id: 'UniversityDegree',
                format: 'vc+sd-jwt',
                meta: {
                  type_values: [['UniversityDegreeCredential']],
                },
                claims: [
                  {
                    path: ['credentialSubject', 'name'],
                  },
                ],
              },
            ],
          },
        },
        verifierId: openIdVerifierTenant2.verifierId,
        version: 'v1',
      })

    expect(authorizationRequestUri2).toEqual(
      `openid4vp://?client_id=decentralized_identifier%3A${encodeURIComponent(verifier2.did)}&request_uri=${encodeURIComponent(
        verificationSession2.authorizationRequestUri as string
      )}`
    )

    await verifierTenant1.endSession()
    await verifierTenant2.endSession()

    const resolvedProofRequest1 =
      await holderTenant.modules.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequestUri1)

    expect(resolvedProofRequest1.dcql?.queryResult).toMatchObject({
      can_be_satisfied: true,
      credential_matches: {
        OpenBadgeCredentialDescriptor: {
          success: true,
          valid_credentials: [
            {
              record: {
                credentialInstances: [
                  {
                    credential: expect.stringContaining('ey'),
                  },
                ],
              },
            },
          ],
        },
      },
    })

    // biome-ignore lint/suspicious/noExplicitAny: no explanation
    const validCredential: any =
      resolvedProofRequest1.dcql?.queryResult.credential_matches.OpenBadgeCredentialDescriptor.valid_credentials?.[0]

    expect((validCredential.record as W3cV2CredentialRecord).firstCredential.resolvedCredential.type).toEqual([
      'VerifiableCredential',
      'OpenBadgeCredential',
    ])

    const resolvedProofRequest2 =
      await holderTenant.modules.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequestUri2)

    expect(resolvedProofRequest2.dcql?.queryResult).toMatchObject({
      can_be_satisfied: true,
      credential_matches: {
        UniversityDegree: {
          success: true,
          valid_credentials: [
            {
              record: {
                credentialInstances: [
                  {
                    credential: expect.stringContaining('ey'),
                  },
                ],
              },
            },
          ],
        },
      },
    })

    // biome-ignore lint/suspicious/noExplicitAny: no explanation
    const validCredential2: any =
      resolvedProofRequest2.dcql?.queryResult.credential_matches.UniversityDegree.valid_credentials?.[0]
    expect((validCredential2.record as W3cV2CredentialRecord).firstCredential.resolvedCredential.type).toEqual([
      'VerifiableCredential',
      'UniversityDegreeCredential',
    ])

    if (!resolvedProofRequest1.dcql || !resolvedProofRequest2.dcql) {
      throw new Error('dcql not defined')
    }

    const selectedCredentials = holder.agent.modules.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedProofRequest1.dcql.queryResult
    )

    const { authorizationResponsePayload: authorizationREsponsePayload1, serverResponse: serverResponse1 } =
      await holderTenant.modules.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedProofRequest1.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
      })

    expect(authorizationREsponsePayload1).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
      },
    })
    expect(serverResponse1).toEqual({
      body: {},
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    const verifierTenant1_2 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier1.tenantId })
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifierTenant1_2.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession1.id,
    })

    const { dcql } = await verifierTenant1_2.modules.openid4vc.verifier.getVerifiedAuthorizationResponse(
      verificationSession1.id
    )

    expect(dcql).toMatchObject({
      query: {
        credentials: [
          {
            format: 'vc+sd-jwt',
            meta: {
              type_values: [['OpenBadgeCredential']],
            },
            id: 'OpenBadgeCredentialDescriptor',
          },
        ],
      },
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            resolvedPresentation: {
              verifiableCredential: [
                {
                  type: 'EnvelopedVerifiableCredential',
                },
              ],
            },
          },
        ],
      },
    })
    if (!dcql) {
      throw new Error('DCQL not defined')
    }

    expect(
      (dcql.presentations.OpenBadgeCredentialDescriptor[0] as W3cV2SdJwtVerifiablePresentation).resolvedPresentation
        .context
    ).toEqual(['https://www.w3.org/ns/credentials/v2', 'https://www.w3.org/ns/credentials/undefined-terms/v2'])

    const openBadgeEntry = asArray(
      (dcql.presentations.OpenBadgeCredentialDescriptor[0] as W3cV2SdJwtVerifiablePresentation).resolvedPresentation
        .verifiableCredential
    )[0]
    if (!openBadgeEntry || !('resolvedCredential' in openBadgeEntry)) {
      throw new Error('Expected EnvelopedVerifiableCredential entry in OpenBadgeCredentialDescriptor presentation')
    }

    expect(openBadgeEntry.resolvedCredential).toMatchObject({
      type: ['VerifiableCredential', 'OpenBadgeCredential'],
      credentialSubject: {
        id: holder1.did,
      },
    })

    const selectedCredentials2 = holder.agent.modules.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedProofRequest2.dcql.queryResult
    )

    const { serverResponse: serverResponse2 } =
      await holderTenant.modules.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedProofRequest2.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials2,
        },
      })
    expect(serverResponse2).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    const verifierTenant2_2 = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier2.tenantId })
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifierTenant2_2.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession2.id,
    })
    const { dcql: dcql2 } = await verifierTenant2_2.modules.openid4vc.verifier.getVerifiedAuthorizationResponse(
      verificationSession2.id
    )

    expect(dcql2).toMatchObject({
      query: {
        credentials: [
          {
            format: 'vc+sd-jwt',
            meta: {
              type_values: [['UniversityDegreeCredential']],
            },
            id: 'UniversityDegree',
          },
        ],
      },
      presentations: {
        UniversityDegree: [
          {
            resolvedPresentation: {
              verifiableCredential: [
                {
                  type: 'EnvelopedVerifiableCredential',
                },
              ],
            },
          },
        ],
      },
    })
    if (!dcql2) {
      throw new Error('DCQL not defined')
    }
    const universityDegreeEntry = asArray(
      (dcql2.presentations.UniversityDegree[0] as W3cV2SdJwtVerifiablePresentation).resolvedPresentation
        .verifiableCredential
    )[0]
    if (!universityDegreeEntry || !('resolvedCredential' in universityDegreeEntry)) {
      throw new Error('Expected EnvelopedVerifiableCredential entry in UniversityDegree presentation')
    }

    expect(universityDegreeEntry.resolvedCredential).toMatchObject({
      type: ['VerifiableCredential', 'UniversityDegreeCredential'],
      credentialSubject: {
        id: holder1.did,
      },
    })
  })

  it('returns 404 for unknown verifiers and 413 when the request body exceeds the limit', async () => {
    const verifierTenant = await verifier.agent.modules.tenants.getTenantAgent({ tenantId: verifier1.tenantId })
    const openIdVerifier = await verifierTenant.openid4vc.verifier.createVerifier()
    await verifierTenant.endSession()

    const postLargeBody = (url: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: 'a'.repeat(5 * 1024 * 1024) }),
      })

    const warnSpy = vi.spyOn(verifier.agent.config.logger, 'warn')
    expect((await postLargeBody(verificationBaseUrl)).status).toBe(404)
    expect((await postLargeBody(`${verificationBaseUrl}/unknown-verifier/authorize`)).status).toBe(404)

    const response = await postLargeBody(`${verificationBaseUrl}/${openIdVerifier.verifierId}/authorize`)
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      error: 'invalid_request',
      message: 'The request body exceeds the maximum allowed limit.',
    })

    const sessionCoordinator = verifier.agent.dependencyManager.resolve(TenantSessionCoordinator)
    await vi.waitFor(() => expect(sessionCoordinator.getSessionCountForTenant(verifier1.tenantId)).toBe(0))
    // The router must end the session itself, not the fallback after the response
    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('was not ended by the router'))
    warnSpy.mockRestore()
  })

  it('Invalid verifier attestation in combination with dcql', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    addTrustedCertificates(verifier.agent.config, certificate.toString('base64'))

    await expect(
      verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        responseMode: 'direct_post.jwt',
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        transactionData: [
          {
            type: 'OpenBadgeTx',
            credential_ids: ['SomeDifferentId'],
            transaction_data_hasheks_alg: ['sha-256'],
            some_extra_prop: 'is_allowed',
          },
        ],
        dcql: {
          query: {
            credentials: [{ id: 'SomeDifferentId', format: 'mso_mdoc' }],
          },
        },
        verifierInfo: [{ format: 'jwt', data: { hello: 'world' }, credential_ids: ['SomeOtherId'] }],
        version: 'v1',
      })
    ).rejects.toThrow(
      'Verifier info (attestations) were provided, but the verifier info used credential ids that are not present in the query'
    )
  })

  it('holder rejects transaction data with credential ids that are not present in the dcql query', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    const rawCertificate = certificate.toString('base64')
    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        responseMode: 'direct_post.jwt',
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        transactionData: [
          {
            type: 'OpenBadgeTx',
            credential_ids: ['OpenBadgeCredentialDescriptor'],
            transaction_data_hashes_alg: ['sha-256'],
          },
        ],
        dcql: {
          query: {
            credentials: [
              {
                id: 'OpenBadgeCredentialDescriptor',
                format: 'dc+sd-jwt',
                meta: { vct_values: ['OpenBadgeCredential'] },
              },
            ],
          },
        },
        version: 'v1',
      })

    // The verifier refuses to create a request with unknown credential ids, so we re-sign it with them
    const { header, payload } = decodeJwt({ jwt: verificationSession.authorizationRequestJwt as string })
    const transactionData = [
      {
        type: 'OpenBadgeTx',
        credential_ids: ['UnknownCredentialId', 'OpenBadgeCredentialDescriptor', 'OtherUnknownCredentialId'],
        transaction_data_hashes_alg: ['sha-256'],
      },
      {
        type: 'OpenBadgeTx',
        credential_ids: ['OpenBadgeCredentialDescriptor'],
        transaction_data_hashes_alg: ['sha-256'],
      },
      {
        type: 'OpenBadgeTx',
        credential_ids: ['ThirdUnknownCredentialId'],
        transaction_data_hashes_alg: ['sha-256'],
      },
    ]
    const { jwt } = await getOid4vcCallbacks(verifier.agent.context).signJwt(
      { method: 'x5c', alg: 'EdDSA', x5c: [rawCertificate], kid: certificate.publicJwk.keyId },
      {
        header,
        payload: { ...payload, transaction_data: transactionData.map((entry) => JsonEncoder.toBase64Url(entry)) },
      }
    )
    verificationSession.authorizationRequestJwt = jwt
    await verifier.agent.dependencyManager
      .resolve(OpenId4VcVerificationSessionRepository)
      .update(verifier.agent.context, verificationSession)

    const error = await holder.agent.openid4vc.holder
      .resolveOpenId4VpAuthorizationRequest(authorizationRequest)
      .catch((error) => error)

    // The client is authenticated, so the holder can send the error to the verifier
    expect(error).toBeInstanceOf(Openid4vpAuthorizationRequestError)
    expect(error).toMatchObject({
      errorResponse: {
        error: 'invalid_transaction_data',
        error_description:
          "Transaction data references credential ids that are not present in the dcql query: entry with index 0 references 'UnknownCredentialId', 'OtherUnknownCredentialId'; entry with index 2 references 'ThirdUnknownCredentialId'.",
      },
      authorizationRequestPayload: { response_uri: expect.any(String) },
      isClientAuthenticated: true,
    })

    const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
      authorizationRequestError: error,
    })

    expect(result).toMatchObject({ ok: true, serverResponse: { status: 200 } })
    expect(await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)).toMatchObject({
      state: OpenId4VcVerificationSessionState.Error,
      errorMessage: expect.stringContaining('"error": "invalid_transaction_data"'),
    })
  })

  it('e2e flow (jarm) with verifier endpoints verifying a sd-jwt-vc with selective disclosure (transaction data)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    const rawCertificate = certificate.toString('base64')
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        responseMode: 'direct_post.jwt',
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        transactionData: [
          {
            type: 'OpenBadgeTx',
            credential_ids: ['OpenBadgeCredentialDescriptor'],
            transaction_data_hashes_alg: ['sha-256'],
            some_extra_prop: 'is_allowed',
          },
        ],
        dcql: {
          query: dcqlQuery,
        },
        verifierInfo: [{ format: 'jwt', data: { hello: 'world' }, credential_ids: ['OpenBadgeCredentialDescriptor'] }],
        version: 'v1',
      })

    expect(authorizationRequest).toEqual(
      `openid4vp://?client_id=x509_san_dns%3Alocalhost&request_uri=${encodeURIComponent(
        verificationSession.authorizationRequestUri as string
      )}`
    )

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)
    expect(resolvedAuthorizationRequest.authorizationRequestPayload.response_mode).toEqual('direct_post.jwt')
    expect(resolvedAuthorizationRequest.signedAuthorizationRequest?.compact).toEqual(
      verificationSession.authorizationRequestJwt
    )

    expect(resolvedAuthorizationRequest.authorizationRequestPayload).toMatchObject({
      verifier_info: [{ format: 'jwt', data: { hello: 'world' } }],
    })

    expect(resolvedAuthorizationRequest.dcql?.queryResult).toEqual({
      can_be_satisfied: true,
      credentials: expect.any(Array),
      credential_sets: undefined,
      credential_matches: {
        OpenBadgeCredentialDescriptor: {
          success: true,
          credential_query_id: 'OpenBadgeCredentialDescriptor',
          failed_credentials: expect.any(Array),
          valid_credentials: [
            {
              input_credential_index: 0,
              success: true,
              claims: {
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                success: true,
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      university: 'innsbruck',
                      vct: 'OpenBadgeCredential',
                    },
                    valid_claim_indexes: [0],
                  },
                ],
              },
              trusted_authorities: {
                success: true,
              },
              meta: expect.any(Object),
              record: expect.any(SdJwtVcRecord),
            },
          ],
        },
      },
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('DCQL not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
        transactionData: [{ credentialId: 'OpenBadgeCredentialDescriptor' }],
      })

    expect(authorizationResponsePayload).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
      },
    })
    expect(serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
    const { dcql, transactionData: _transactionData } =
      await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSession.id)

    const presentation = dcql?.presentations.OpenBadgeCredentialDescriptor[0] as SdJwtVc
    expect(_transactionData).toEqual([
      {
        credentialId: 'OpenBadgeCredentialDescriptor',
        decoded: {
          credential_ids: ['OpenBadgeCredentialDescriptor'],
          transaction_data_hashes_alg: ['sha-256'],
          type: 'OpenBadgeTx',
          some_extra_prop: 'is_allowed',
        },
        encoded:
          'eyJ0eXBlIjoiT3BlbkJhZGdlVHgiLCJjcmVkZW50aWFsX2lkcyI6WyJPcGVuQmFkZ2VDcmVkZW50aWFsRGVzY3JpcHRvciJdLCJ0cmFuc2FjdGlvbl9kYXRhX2hhc2hlc19hbGciOlsic2hhLTI1NiJdLCJzb21lX2V4dHJhX3Byb3AiOiJpc19hbGxvd2VkIn0',
        presentations: [
          {
            presentationHashIndex: 0,
            hash: 'PJEyHCQYjSKqKyd1mIpBPWs8ocD5GvBhxvAR_opoM0Y',
            hashAlg: 'sha-256',
          },
        ],
        transactionDataIndex: 0,
      },
    ])

    const signedTransactionDataHashes = {
      transaction_data_hashes: ['PJEyHCQYjSKqKyd1mIpBPWs8ocD5GvBhxvAR_opoM0Y'],
      transaction_data_hashes_alg: 'sha-256',
    }
    expect(presentation?.kbJwt?.payload).toMatchObject(signedTransactionDataHashes)

    // name SHOULD NOT be disclosed
    expect(presentation.prettyClaims).not.toHaveProperty('name')

    // university and name SHOULD NOT be in the signed payload
    expect(presentation.payload).not.toHaveProperty('university')
    expect(presentation.payload).not.toHaveProperty('name')

    expect(dcql).toEqual({
      query: expect.any(Object),
      presentationResult: expect.objectContaining({
        can_be_satisfied: true,
      }),
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'dc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
                transaction_data_hashes: ['PJEyHCQYjSKqKyd1mIpBPWs8ocD5GvBhxvAR_opoM0Y'],
                transaction_data_hashes_alg: 'sha-256',
              },
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
              university: 'innsbruck',
            },
          },
        ],
      },
    })
  })

  it('e2e flow with unsiged request (redirect_uri)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      headerType: 'vc+sd-jwt',
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })

    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })
    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'none',
        },
        responseMode: 'direct_post',
        dcql: {
          query: dcqlQuery,
        },
        version: 'v1',
      })

    expect(authorizationRequest).toEqual(
      `openid4vp://?response_type=vp_token&client_id=redirect_uri%3A${encodeURIComponent(authorizationRequestObject.response_uri as string)}&response_uri=${encodeURIComponent(authorizationRequestObject.response_uri as string)}&response_mode=direct_post&nonce=${authorizationRequestObject.nonce}&dcql_query=%7B%22credentials%22%3A%5B%7B%22id%22%3A%22OpenBadgeCredentialDescriptor%22%2C%22format%22%3A%22dc%2Bsd-jwt%22%2C%22meta%22%3A%7B%22vct_values%22%3A%5B%22OpenBadgeCredential%22%5D%7D%2C%22claims%22%3A%5B%7B%22path%22%3A%5B%22university%22%5D%7D%5D%7D%5D%7D&client_metadata=%7B%22vp_formats_supported%22%3A%7B%22dc%2Bsd-jwt%22%3A%7B%22sd-jwt_alg_values%22%3A%5B%22RS256%22%2C%22RS384%22%2C%22RS512%22%2C%22ES256%22%2C%22ES384%22%2C%22ES512%22%2C%22PS256%22%2C%22PS384%22%2C%22PS512%22%2C%22EdDSA%22%2C%22Ed25519%22%2C%22ES256K%22%5D%2C%22kb-jwt_alg_values%22%3A%5B%22RS256%22%2C%22RS384%22%2C%22RS512%22%2C%22ES256%22%2C%22ES384%22%2C%22ES512%22%2C%22PS256%22%2C%22PS384%22%2C%22PS512%22%2C%22EdDSA%22%2C%22Ed25519%22%2C%22ES256K%22%5D%7D%7D%7D&state=${authorizationRequestObject.state}`
    )

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    expect(resolvedAuthorizationRequest.signedAuthorizationRequest).toBeUndefined()
    expect(resolvedAuthorizationRequest.verifier).toEqual({
      clientIdPrefix: 'redirect_uri',
      effectiveClientId: `redirect_uri:${authorizationRequestObject.response_uri}`,
    })

    expect(resolvedAuthorizationRequest.dcql?.queryResult.can_be_satisfied).toEqual(true)
    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('dcql not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
      })

    expect(authorizationResponsePayload).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
      },
    })
    expect(serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
  })

  it('e2e flow verifying a sd-jwt-vc whose vct extends the requested vct', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const requestedVct = 'https://example.com/vct/degree'
    const presentedVct = 'https://example.com/vct/bachelor-degree'

    // Served once each: DCQL matching must reuse the chain resolved before the trust callback
    nock('https://example.com')
      .get('/vct/bachelor-degree')
      .once()
      .reply(200, { vct: presentedVct, extends: requestedVct })
      .get('/vct/degree')
      .once()
      .reply(200, { vct: requestedVct })

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: { method: 'did', didUrl: verifier.kid },
      payload: { vct: presentedVct, university: 'innsbruck' },
    })
    const credentialRecord = await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    const trustContexts: Array<{ credentialQueryId?: string; vctChain?: string[] }> = []
    const getTrustedIssuersForVerification: GetTrustedIssuersForVerification<
      VerificationSigner,
      OpenId4VcVerificationTypes
    > = async (_agentContext, { verification }) => {
      if (verification.type === 'openId4VpCredential' && verification.credential.claimFormat === ClaimFormat.SdJwtDc) {
        trustContexts.push({
          credentialQueryId: verification.dcql?.credentialQueryId,
          vctChain: verification.credential.typeMetadataChain?.map((typeMetadata) => typeMetadata.vct),
        })
      }

      return { trustedIssuers: [{ method: 'did', issuance: verifier.did }] }
    }
    verifier.agent.context.config.setTrustedIssuersForVerification(getTrustedIssuersForVerification)

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: {
          query: {
            credentials: [{ id: 'degree', format: 'dc+sd-jwt', meta: { vct_values: [requestedVct] } }],
          },
        },
        version: 'v1',
      })

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    const { serverResponse } = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
      dcql: {
        credentials: {
          degree: [
            { claimFormat: ClaimFormat.SdJwtDc, credentialRecord, disclosedPayload: { university: 'innsbruck' } },
          ],
        },
      },
    })
    expect(serverResponse).toMatchObject({ status: 200 })

    // The event has the presentations as verified, so the type metadata doesn't have to be resolved again
    const verifiedEvent = await firstValueFrom(
      verifier.replaySubject.pipe(
        filter(
          (event): event is OpenId4VcVerificationSessionStateChangedEvent =>
            event.type === OpenId4VcVerifierEvents.VerificationSessionStateChanged
        ),
        filter(
          (
            event
          ): event is OpenId4VcVerificationSessionStateChangedEvent & {
            payload: { state: OpenId4VcVerificationSessionState.ResponseVerified }
          } =>
            event.payload.verificationSession.id === verificationSession.id &&
            event.payload.state === OpenId4VcVerificationSessionState.ResponseVerified
        )
      )
    )

    expect(trustContexts).toEqual([{ credentialQueryId: 'degree', vctChain: [presentedVct, requestedVct] }])

    const presentation = verifiedEvent.payload.verifiedAuthorizationResponse.dcql?.presentations.degree[0] as
      | SdJwtVcWithTypeMetadataChain
      | undefined
    expect(presentation?.typeMetadataChain?.map((typeMetadata) => typeMetadata.vct)).toEqual([
      presentedVct,
      requestedVct,
    ])
    expect(presentation?.typeMetadata).toMatchObject({ vct: presentedVct, extends: requestedVct })
  })

  it('uses the trusted issuers of the agent config only after the callback had no result for the credential type', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: { method: 'did', didUrl: verifier.kid },
      payload: { vct: 'OpenBadgeCredential', university: 'innsbruck' },
    })
    const credentialRecord = await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    // The callback rejects the issuer for the credential type, so the agent config that trusts it must not be used
    verifier.agent.config.setTrustedIssuers([{ method: 'did', issuance: verifier.did }])
    verifier.agent.config.setTrustedIssuersForVerification(async (_agentContext, { verification }) =>
      verification.type === 'credential' ? { trustedIssuers: [] } : undefined
    )

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: {
          query: {
            credentials: [{ id: 'degree', format: 'dc+sd-jwt', meta: { vct_values: ['OpenBadgeCredential'] } }],
          },
        },
        version: 'v1',
      })

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    const { serverResponse } = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
      dcql: {
        credentials: {
          degree: [
            { claimFormat: ClaimFormat.SdJwtDc, credentialRecord, disclosedPayload: { university: 'innsbruck' } },
          ],
        },
      },
    })
    expect(serverResponse).toMatchObject({ status: 400 })

    const updatedVerificationSession = await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.Error,
      verificationSessionId: verificationSession.id,
    })
    expect(updatedVerificationSession.errorMessage).toContain(`Signer did ${verifier.did} is not trusted`)
  })

  describe('verifiedAuthorizationResponseHandler', () => {
    const presentOpenBadge = async () => {
      const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

      const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
        holder: { method: 'did', didUrl: holder.kid },
        issuer: { method: 'did', didUrl: verifier.kid },
        payload: { vct: 'OpenBadgeCredential', university: 'innsbruck' },
      })
      const credentialRecord = await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })
      // The request is signed by the root verifier, not one of its tenants
      holder.agent.config.setTrustedIssuersForVerification(trustDids(verifier.did))

      const { authorizationRequest, verificationSession } =
        await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
          verifierId: openIdVerifier.verifierId,
          requestSigner: { method: 'did', didUrl: verifier.kid },
          responseMode: 'direct_post.jwt',
          dcql: {
            query: {
              credentials: [{ id: 'degree', format: 'dc+sd-jwt', meta: { vct_values: ['OpenBadgeCredential'] } }],
            },
          },
          authorizationResponseRedirectUri: 'https://example.com/redirect',
          version: 'v1',
        })

      const resolvedAuthorizationRequest =
        await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

      const { serverResponse } = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: {
            degree: [
              { claimFormat: ClaimFormat.SdJwtDc, credentialRecord, disclosedPayload: { university: 'innsbruck' } },
            ],
          },
        },
      })

      return { serverResponse, verificationSession }
    }

    it('awaits the handler with the verified response before the wallet gets its response', async () => {
      const handled: Array<{ state: OpenId4VcVerificationSessionState; claims: unknown }> = []
      verifiedAuthorizationResponseHandler = async ({ verificationSession, verifiedAuthorizationResponse }) => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        const presentation = verifiedAuthorizationResponse.dcql?.presentations.degree[0] as SdJwtVc
        handled.push({ state: verificationSession.state, claims: presentation.prettyClaims })
      }

      const { serverResponse, verificationSession } = await presentOpenBadge()

      expect(serverResponse).toMatchObject({ status: 200, body: { redirect_uri: 'https://example.com/redirect' } })
      expect(handled).toEqual([
        {
          state: OpenId4VcVerificationSessionState.RequestUriRetrieved,
          claims: expect.objectContaining({ university: 'innsbruck' }),
        },
      ])

      const storedSession = await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)
      expect(storedSession.state).toEqual(OpenId4VcVerificationSessionState.ResponseVerified)
    })

    it('answers the wallet with an error and moves the session to Error when the handler throws', async () => {
      verifiedAuthorizationResponseHandler = async () => {
        throw new Error('message bus unavailable')
      }

      const { serverResponse, verificationSession } = await presentOpenBadge()

      expect(serverResponse).toMatchObject({
        status: 500,
        body: { error: 'server_error', redirect_uri: 'https://example.com/redirect' },
      })

      const storedSession = await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)
      expect(storedSession.state).toEqual(OpenId4VcVerificationSessionState.Error)
      expect(storedSession.errorMessage).toEqual('message bus unavailable')
    })

    it('answers the wallet with the error response of an Oauth2ServerErrorResponseError thrown by the handler', async () => {
      verifiedAuthorizationResponseHandler = async () => {
        throw new Oauth2ServerErrorResponseError(
          { error: Oauth2ErrorCodes.AccessDenied, error_description: 'Presentation rejected' },
          { status: 403 }
        )
      }

      const { serverResponse, verificationSession } = await presentOpenBadge()

      expect(serverResponse).toEqual({
        status: 403,
        body: {
          error: 'access_denied',
          error_description: 'Presentation rejected',
          redirect_uri: 'https://example.com/redirect',
        },
      })

      const storedSession = await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)
      expect(storedSession.state).toEqual(OpenId4VcVerificationSessionState.Error)
    })
  })

  it('e2e flow with verifier endpoints verifying a sd-jwt-vc with selective disclosure', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      headerType: 'vc+sd-jwt',
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    const rawCertificate = certificate.toString('base64')
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        transactionData: [
          {
            type: 'OpenBadgeTx',
            credential_ids: ['OpenBadgeCredentialDescriptor'],
            transaction_data_hashes_alg: ['sha-256'],
          },
        ],
        dcql: {
          query: dcqlQuery,
        },
        version: 'v1',
      })

    expect(authorizationRequest).toEqual(
      `openid4vp://?client_id=x509_san_dns%3Alocalhost&request_uri=${encodeURIComponent(
        verificationSession.authorizationRequestUri as string
      )}`
    )

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    expect(resolvedAuthorizationRequest.dcql?.queryResult).toEqual({
      can_be_satisfied: true,
      credentials: expect.any(Array),
      credential_sets: undefined,
      credential_matches: {
        OpenBadgeCredentialDescriptor: {
          success: true,
          credential_query_id: 'OpenBadgeCredentialDescriptor',
          failed_credentials: expect.any(Array),
          valid_credentials: [
            {
              input_credential_index: 0,
              success: true,
              claims: {
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                success: true,
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      university: 'innsbruck',
                      vct: 'OpenBadgeCredential',
                    },
                    valid_claim_indexes: [0],
                  },
                ],
              },
              trusted_authorities: {
                success: true,
              },
              meta: expect.any(Object),
              record: expect.any(SdJwtVcRecord),
            },
          ],
        },
      },
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('DCQL not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
        transactionData: [{ credentialId: 'OpenBadgeCredentialDescriptor' }],
      })

    expect(authorizationResponsePayload).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
      },
    })
    expect(serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
    const { dcql } = await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSession.id)

    const presentation = dcql?.presentations.OpenBadgeCredentialDescriptor[0] as SdJwtVc

    const signedTransactionDataHashes = {
      transaction_data_hashes: ['XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s'],
      transaction_data_hashes_alg: 'sha-256',
    }
    expect(presentation.kbJwt?.payload).toMatchObject(signedTransactionDataHashes)

    // name SHOULD NOT be disclosed
    expect(presentation.prettyClaims).not.toHaveProperty('name')

    // university and name SHOULD NOT be in the signed payload
    expect(presentation.payload).not.toHaveProperty('university')
    expect(presentation.payload).not.toHaveProperty('name')

    expect(dcql).toEqual({
      query: expect.any(Object),
      presentationResult: expect.objectContaining({
        can_be_satisfied: true,
      }),
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'vc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
                transaction_data_hashes: ['XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s'],
                transaction_data_hashes_alg: 'sha-256',
              },
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
              university: 'innsbruck',
            },
          },
        ],
      },
    })
  })

  it('e2e flow with verifier endpoints verifying multiple sd-jwt-vc for a single credential query', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      headerType: 'vc+sd-jwt',
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })
    const signedSdJwtVc2 = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'utrecht',
        degree: 'bachelor',
        name: 'John Doe',
      },
      headerType: 'vc+sd-jwt',
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    const rawCertificate = certificate.toString('base64')
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc2) })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          multiple: true,
          claims: [
            {
              path: ['university'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        transactionData: [
          {
            type: 'OpenBadgeTx',
            credential_ids: ['OpenBadgeCredentialDescriptor'],
            transaction_data_hashes_alg: ['sha-256'],
          },
        ],
        dcql: {
          query: dcqlQuery,
        },
        version: 'v1',
      })

    expect(authorizationRequest).toEqual(
      `openid4vp://?client_id=x509_san_dns%3Alocalhost&request_uri=${encodeURIComponent(
        verificationSession.authorizationRequestUri as string
      )}`
    )

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    expect(resolvedAuthorizationRequest.dcql?.queryResult).toEqual({
      can_be_satisfied: true,
      credentials: expect.any(Array),
      credential_sets: undefined,
      credential_matches: {
        OpenBadgeCredentialDescriptor: {
          success: true,
          credential_query_id: 'OpenBadgeCredentialDescriptor',
          failed_credentials: expect.any(Array),
          valid_credentials: [
            {
              input_credential_index: 0,
              success: true,
              claims: {
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                success: true,
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      university: 'innsbruck',
                      vct: 'OpenBadgeCredential',
                    },
                    valid_claim_indexes: [0],
                  },
                ],
              },
              trusted_authorities: {
                success: true,
              },
              meta: expect.any(Object),
              record: expect.any(SdJwtVcRecord),
            },
            {
              input_credential_index: 2,
              success: true,
              claims: {
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                success: true,
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      university: 'utrecht',
                      vct: 'OpenBadgeCredential',
                    },
                    valid_claim_indexes: [0],
                  },
                ],
              },
              trusted_authorities: {
                success: true,
              },
              meta: expect.any(Object),
              record: expect.any(SdJwtVcRecord),
            },
          ],
        },
      },
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('DCQL not defined')
    }

    const validCredentials =
      resolvedAuthorizationRequest.dcql.queryResult.credential_matches.OpenBadgeCredentialDescriptor.valid_credentials
    if (!validCredentials || validCredentials.length < 2) {
      throw new Error('Expected at least two valid OpenBadge credentials')
    }

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: {
            OpenBadgeCredentialDescriptor: [
              {
                claimFormat: ClaimFormat.SdJwtDc,
                // biome-ignore lint/suspicious/noExplicitAny: no explanation
                credentialRecord: (validCredentials[0] as any).record,
                // biome-ignore lint/suspicious/noExplicitAny: no explanation
                disclosedPayload: (validCredentials[0] as any).claims.valid_claim_sets[0].output,
              },
              {
                claimFormat: ClaimFormat.SdJwtDc,
                // biome-ignore lint/suspicious/noExplicitAny: no explanation
                credentialRecord: (validCredentials[1] as any).record,
                // biome-ignore lint/suspicious/noExplicitAny: no explanation
                disclosedPayload: (validCredentials[1] as any).claims.valid_claim_sets[0].output,
              },
            ],
          },
        },
        transactionData: [{ credentialId: 'OpenBadgeCredentialDescriptor' }],
      })

    expect(authorizationResponsePayload).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String), expect.any(String)],
      },
    })
    expect(serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
    const { dcql } = await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSession.id)

    const presentation = dcql?.presentations.OpenBadgeCredentialDescriptor[0] as SdJwtVc
    const presentation1 = dcql?.presentations.OpenBadgeCredentialDescriptor[1] as SdJwtVc

    const signedTransactionDataHashes = {
      transaction_data_hashes: ['XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s'],
      transaction_data_hashes_alg: 'sha-256',
    }
    expect(presentation.kbJwt?.payload).toMatchObject(signedTransactionDataHashes)
    expect(presentation1.kbJwt?.payload).toMatchObject(signedTransactionDataHashes)

    // name SHOULD NOT be disclosed
    expect(presentation.prettyClaims).not.toHaveProperty('name')
    expect(presentation1.prettyClaims).not.toHaveProperty('name')

    // university and name SHOULD NOT be in the signed payload
    expect(presentation.payload).not.toHaveProperty('university')
    expect(presentation.payload).not.toHaveProperty('name')

    expect(presentation1.payload).not.toHaveProperty('university')
    expect(presentation1.payload).not.toHaveProperty('name')

    expect(dcql).toEqual({
      query: expect.any(Object),
      presentationResult: expect.objectContaining({
        can_be_satisfied: true,
      }),
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'vc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
                transaction_data_hashes: ['XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s'],
                transaction_data_hashes_alg: 'sha-256',
              },
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
              university: 'innsbruck',
            },
          },
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'vc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
                transaction_data_hashes: ['XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s'],
                transaction_data_hashes_alg: 'sha-256',
              },
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
              university: 'utrecht',
            },
          },
        ],
      },
    })
  })

  it('e2e flow with verifier endpoints verifying two sd-jwt-vcs with selective disclosure', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })

    const signedSdJwtVc2 = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential2',
        university: 'innsbruck2',
        degree: 'bachelor2',
        name: 'John Doe2',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    const rawCertificate = certificate.toString('base64')
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc2) })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
        },
        {
          id: 'OpenBadgeCredentialDescriptor2',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential2'],
          },
          claims: [
            {
              path: ['name'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,

        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        dcql: {
          query: dcqlQuery,
        },
        transactionData: [
          { type: 'type1', credential_ids: ['OpenBadgeCredentialDescriptor'] },
          { type: 'type2', credential_ids: ['OpenBadgeCredentialDescriptor2'] },
        ],
        version: 'v1',
      })

    expect(authorizationRequest).toEqual(
      `openid4vp://?client_id=x509_san_dns%3Alocalhost&request_uri=${encodeURIComponent(
        verificationSession.authorizationRequestUri as string
      )}`
    )

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    expect(resolvedAuthorizationRequest.transactionData).toEqual([
      {
        matchedCredentialIds: ['OpenBadgeCredentialDescriptor'],
        entry: {
          encoded: 'eyJ0eXBlIjoidHlwZTEiLCJjcmVkZW50aWFsX2lkcyI6WyJPcGVuQmFkZ2VDcmVkZW50aWFsRGVzY3JpcHRvciJdfQ',
          transactionData: {
            credential_ids: ['OpenBadgeCredentialDescriptor'],
            type: 'type1',
          },
          transactionDataIndex: 0,
        },
      },
      {
        entry: {
          encoded: 'eyJ0eXBlIjoidHlwZTIiLCJjcmVkZW50aWFsX2lkcyI6WyJPcGVuQmFkZ2VDcmVkZW50aWFsRGVzY3JpcHRvcjIiXX0',
          transactionData: {
            credential_ids: ['OpenBadgeCredentialDescriptor2'],
            type: 'type2',
          },
          transactionDataIndex: 1,
        },
        matchedCredentialIds: ['OpenBadgeCredentialDescriptor2'],
      },
    ])

    expect(resolvedAuthorizationRequest.dcql?.queryResult).toEqual({
      can_be_satisfied: true,
      credentials: expect.any(Array),
      credential_sets: undefined,
      credential_matches: {
        OpenBadgeCredentialDescriptor: {
          success: true,
          credential_query_id: 'OpenBadgeCredentialDescriptor',
          failed_credentials: expect.any(Array),
          valid_credentials: [
            {
              input_credential_index: 0,
              success: true,
              claims: {
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                success: true,
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      university: 'innsbruck',
                      vct: 'OpenBadgeCredential',
                    },
                    valid_claim_indexes: [0],
                  },
                ],
              },
              trusted_authorities: {
                success: true,
              },
              meta: expect.any(Object),
              record: expect.any(SdJwtVcRecord),
            },
          ],
        },
        OpenBadgeCredentialDescriptor2: {
          success: true,
          credential_query_id: 'OpenBadgeCredentialDescriptor2',
          failed_credentials: expect.any(Array),
          valid_credentials: [
            {
              input_credential_index: 2,
              success: true,
              claims: {
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                success: true,
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['name']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor2',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      name: 'John Doe2',
                      vct: 'OpenBadgeCredential2',
                    },
                    valid_claim_indexes: [0],
                  },
                ],
              },
              trusted_authorities: {
                success: true,
              },
              meta: expect.any(Object),
              record: expect.any(SdJwtVcRecord),
            },
          ],
        },
      },
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('DCQL not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
        transactionData: [
          {
            credentialId: 'OpenBadgeCredentialDescriptor',
          },
          {
            credentialId: 'OpenBadgeCredentialDescriptor2',
          },
        ],
      })

    expect(authorizationResponsePayload).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
        OpenBadgeCredentialDescriptor2: [expect.any(String)],
      },
    })
    expect(serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
    const { dcql, transactionData: tdResult } =
      await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSession.id)

    expect(tdResult).toEqual([
      {
        credentialId: 'OpenBadgeCredentialDescriptor',
        decoded: {
          credential_ids: ['OpenBadgeCredentialDescriptor'],
          type: 'type1',
        },
        encoded: 'eyJ0eXBlIjoidHlwZTEiLCJjcmVkZW50aWFsX2lkcyI6WyJPcGVuQmFkZ2VDcmVkZW50aWFsRGVzY3JpcHRvciJdfQ',
        presentations: [
          {
            presentationHashIndex: 0,
            hash: 'TU8fKqfA_X6SXn3RCGR9ENeO1h4KXacyAPpxxhzBwJ4',
            hashAlg: 'sha-256',
          },
        ],

        transactionDataIndex: 0,
      },
      {
        credentialId: 'OpenBadgeCredentialDescriptor2',
        decoded: {
          credential_ids: ['OpenBadgeCredentialDescriptor2'],
          type: 'type2',
        },
        encoded: 'eyJ0eXBlIjoidHlwZTIiLCJjcmVkZW50aWFsX2lkcyI6WyJPcGVuQmFkZ2VDcmVkZW50aWFsRGVzY3JpcHRvcjIiXX0',
        presentations: [
          {
            presentationHashIndex: 0,
            hash: '_W3dA7YK86o2y2JjRzgbsWnc8IJD3OJd9Rk7sGUlars',
            hashAlg: 'sha-256',
          },
        ],
        transactionDataIndex: 1,
      },
    ])

    const presentation = dcql?.presentations.OpenBadgeCredentialDescriptor[0] as SdJwtVc
    const presentation2 = dcql?.presentations.OpenBadgeCredentialDescriptor2[0] as SdJwtVc
    // name SHOULD NOT be disclosed
    expect(presentation.prettyClaims).not.toHaveProperty('name')

    const signedTransactionDataHashes = {
      transaction_data_hashes: ['TU8fKqfA_X6SXn3RCGR9ENeO1h4KXacyAPpxxhzBwJ4'],
      transaction_data_hashes_alg: 'sha-256',
    }
    expect(presentation.kbJwt?.payload).toMatchObject(signedTransactionDataHashes)

    const signedTransactionDataHashes2 = {
      transaction_data_hashes: ['_W3dA7YK86o2y2JjRzgbsWnc8IJD3OJd9Rk7sGUlars'],
      transaction_data_hashes_alg: 'sha-256',
    }
    expect(presentation2.kbJwt?.payload).toMatchObject(signedTransactionDataHashes2)

    // university and name SHOULD NOT be in the signed payload
    expect(presentation.payload).not.toHaveProperty('university')
    expect(presentation.payload).not.toHaveProperty('name')

    expect(dcql).toEqual({
      query: expect.any(Object),
      presentationResult: expect.objectContaining({
        can_be_satisfied: true,
      }),
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'dc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
                transaction_data_hashes: ['TU8fKqfA_X6SXn3RCGR9ENeO1h4KXacyAPpxxhzBwJ4'],
                transaction_data_hashes_alg: 'sha-256',
              },
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
              university: 'innsbruck',
            },
          },
        ],
        OpenBadgeCredentialDescriptor2: [
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'dc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential2',
              degree: 'bachelor2',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
                transaction_data_hashes: ['_W3dA7YK86o2y2JjRzgbsWnc8IJD3OJd9Rk7sGUlars'],
                transaction_data_hashes_alg: 'sha-256',
              },
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential2',
              name: 'John Doe2',
              degree: 'bachelor2',
            },
          },
        ],
      },
    })
  })

  it('e2e flow with verifier endpoints verifying a mdoc allowed with direct_post', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const issuerCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
      ),
      issuer: 'C=DE',
    })

    verifier.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [issuerCertificate.toString('pem')] }])

    const holderKey = Kms.PublicJwk.fromPublicJwk(
      (
        await holder.agent.kms.createKey({
          type: {
            kty: 'EC',
            crv: 'P-256',
          },
        })
      ).publicJwk
    )

    const signedMdoc = await verifier.agent.mdoc.sign({
      docType: 'org.eu.university',
      validityInfo: { validUntil: getNextMonth() },
      holderKey,
      issuerCertificate,
      namespaces: {
        'eu.europa.ec.eudi.pid.1': {
          university: 'innsbruck',
          degree: 'bachelor',
          name: 'John Doe',
          not: 'disclosed',
        },
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
      issuer: { commonName: 'Credo', countryName: 'NL' },
    })

    const rawCertificate = certificate.toString('base64')
    signedMdoc.deviceKeyId = holderKey.keyId
    await holder.agent.mdoc.store({
      record: MdocRecord.fromMdoc(signedMdoc),
    })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const dcqlQuery = {
      credentials: [
        {
          format: 'mso_mdoc',
          id: 'university',
          meta: { doctype_value: 'org.eu.university' },
          claims: [
            {
              path: ['eu.europa.ec.eudi.pid.1', 'name'],
            },
            {
              path: ['eu.europa.ec.eudi.pid.1', 'degree'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        responseMode: 'direct_post',
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        dcql: { query: dcqlQuery },
        version: 'v1',
      })

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('DCQL not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const result = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
      dcql: {
        credentials: selectedCredentials,
      },
    })

    expect(result.ok).toBe(true)
    expect(result.serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
  })

  it('e2e flow with verifier endpoints verifying a mdoc and sd-jwt (jarm)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    const issuerCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
      ),
      issuer: 'C=DE',
    })

    verifier.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [issuerCertificate.toString('pem')] }])

    const parsedDid = parseDid(verifier.kid)
    if (!parsedDid.fragment) {
      throw new Error(`didUrl '${parsedDid.didUrl}' does not contain a '#'. Unable to derive key from did document.`)
    }

    const holderKey = Kms.PublicJwk.fromPublicJwk(
      (
        await holder.agent.kms.createKey({
          type: {
            kty: 'EC',
            crv: 'P-256',
          },
        })
      ).publicJwk
    )

    const signedMdoc = await verifier.agent.mdoc.sign({
      docType: 'org.eu.university',
      holderKey,
      validityInfo: { validUntil: getNextMonth() },
      issuerCertificate,
      namespaces: {
        'eu.europa.ec.eudi.pid.1': {
          university: 'innsbruck',
          degree: 'bachelor',
          name: 'John Doe',
          not: 'disclosed',
        },
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      issuer: { commonName: 'Credo', countryName: 'NL' },
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      extensions: { subjectAlternativeName: { name: [{ type: 'dns', value: 'localhost' }] } },
    })

    const rawCertificate = certificate.toString('base64')
    signedMdoc.deviceKeyId = holderKey.keyId
    await holder.agent.mdoc.store({
      record: MdocRecord.fromMdoc(signedMdoc),
    })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
        },
        {
          format: 'mso_mdoc',
          id: 'university',
          meta: { doctype_value: 'org.eu.university' },
          claims: [
            {
              path: ['eu.europa.ec.eudi.pid.1', 'name'],
            },
            {
              path: ['eu.europa.ec.eudi.pid.1', 'degree'],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        responseMode: 'direct_post.jwt',
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        dcql: {
          query: dcqlQuery,
        },
        version: 'v1',
      })

    expect(authorizationRequest).toEqual(
      `openid4vp://?client_id=x509_san_dns%3Alocalhost&request_uri=${encodeURIComponent(
        verificationSession.authorizationRequestUri as string
      )}`
    )

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    expect(resolvedAuthorizationRequest.dcql?.queryResult).toEqual({
      credentials: [
        {
          multiple: false,
          require_cryptographic_holder_binding: true,
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          claims: [{ path: ['university'] }],
          meta: { vct_values: ['OpenBadgeCredential'] },
        },
        {
          multiple: false,
          require_cryptographic_holder_binding: true,
          id: 'university',
          format: 'mso_mdoc',
          claims: [{ path: ['eu.europa.ec.eudi.pid.1', 'name'] }, { path: ['eu.europa.ec.eudi.pid.1', 'degree'] }],
          meta: { doctype_value: 'org.eu.university' },
        },
      ],
      can_be_satisfied: true,
      credential_matches: {
        university: {
          credential_query_id: 'university',
          success: true,
          failed_credentials: expect.any(Array),
          valid_credentials: [
            {
              trusted_authorities: {
                success: true,
              },
              record: expect.any(MdocRecord),
              input_credential_index: 0,
              success: true,
              meta: {
                success: true,
                output: {
                  doctype: 'org.eu.university',
                  credential_format: 'mso_mdoc',
                  cryptographic_holder_binding: true,
                },
              },
              claims: {
                success: true,
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: expect.any(Array),
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    success: true,
                    valid_claim_indexes: [0, 1],
                    output: {
                      'eu.europa.ec.eudi.pid.1': {
                        name: 'John Doe',
                        degree: 'bachelor',
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
        OpenBadgeCredentialDescriptor: {
          success: true,
          credential_query_id: 'OpenBadgeCredentialDescriptor',
          failed_credentials: expect.any(Array),

          valid_credentials: [
            {
              record: expect.any(SdJwtVcRecord),
              input_credential_index: 1,
              success: true,
              trusted_authorities: { success: true },
              meta: {
                output: {
                  credential_format: 'dc+sd-jwt',
                  vct: 'OpenBadgeCredential',
                  cryptographic_holder_binding: true,
                },
                success: true,
              },
              claims: {
                success: true,
                failed_claim_sets: undefined,
                failed_claims: undefined,
                valid_claims: [
                  {
                    output: {
                      university: 'innsbruck',
                    },
                    claim_index: 0,
                    claim_id: undefined,
                    success: true,
                  },
                ],
                valid_claim_sets: [
                  {
                    claim_set_index: undefined,
                    valid_claim_indexes: [0],
                    success: true,
                    disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                    output: {
                      cnf: {
                        kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                      },
                      degree: 'bachelor',
                      iat: expect.any(Number),
                      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                      university: 'innsbruck',
                      vct: 'OpenBadgeCredential',
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      credential_sets: undefined,
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('DCQL not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
      })

    // path_nested should not be used for sd-jwt
    expect(authorizationResponsePayload.presentation_submission?.descriptor_map[0].path_nested).toBeUndefined()
    expect(authorizationResponsePayload).toEqual({
      state: expect.any(String),
      vp_token: {
        OpenBadgeCredentialDescriptor: [expect.any(String)],
        university: [expect.any(String)],
      },
    })
    expect(serverResponse).toMatchObject({
      status: 200,
    })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })
    const { dcql } = await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSession.id)

    const mdocPresentation = dcql?.presentations.university[0] as MdocDeviceResponse
    expect(mdocPresentation.deviceResponse.documents).toHaveLength(1)

    // name SHOULD NOT be disclosed
    expect(mdocPresentation.issuerClaims).toStrictEqual({
      'org.eu.university': {
        'eu.europa.ec.eudi.pid.1': {
          degree: 'bachelor',
          name: 'John Doe',
        },
      },
    })

    expect(dcql).toEqual({
      query: expect.any(Object),
      presentationResult: expect.objectContaining({
        can_be_satisfied: true,
      }),
      presentations: {
        OpenBadgeCredentialDescriptor: [
          {
            encoded: expect.any(String),
            claimFormat: ClaimFormat.SdJwtDc,
            compact: expect.any(String),
            header: {
              alg: 'EdDSA',
              kid: '#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              typ: 'dc+sd-jwt',
            },
            issuer: {
              method: 'did',
              didUrl:
                'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9#z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
            },
            kbJwt: {
              header: {
                alg: 'EdDSA',
                typ: 'kb+jwt',
              },
              payload: {
                aud: 'x509_san_dns:localhost',
                iat: expect.any(Number),
                nonce: verificationSession.requestPayload.nonce,
                sd_hash: expect.any(String),
              },
            },
            holder: {
              didUrl:
                'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              method: 'did',
            },
            payload: {
              _sd: [expect.any(String), expect.any(String)],
              _sd_alg: 'sha-256',
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
            },
            // university SHOULD be disclosed
            prettyClaims: {
              cnf: {
                kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
              },
              iat: expect.any(Number),
              iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
              vct: 'OpenBadgeCredential',
              degree: 'bachelor',
              university: 'innsbruck',
            },
          },
        ],
        university: [expect.any(MdocDeviceResponse)],
      },
    })
  })

  it('e2e flow with verifier endpoints verifying a mdoc and sd-jwt (jarm) (dcql) (transaction data)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'did',
        didUrl: verifier.kid,
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    const selfSignedCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })).publicJwk
      ),
      issuer: {
        countryName: 'DE',
      },
    })

    verifier.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [selfSignedCertificate.toString('pem')] }])

    const parsedDid = parseDid(verifier.kid)
    if (!parsedDid.fragment) {
      throw new Error(`didUrl '${parsedDid.didUrl}' does not contain a '#'. Unable to derive key from did document.`)
    }

    const holderKey = Kms.PublicJwk.fromPublicJwk(
      (
        await holder.agent.kms.createKey({
          type: {
            kty: 'EC',
            crv: 'P-256',
          },
        })
      ).publicJwk
    )

    const date = new DateOnly(new DateOnly().toISOString())

    const signedMdoc = await verifier.agent.mdoc.sign({
      docType: 'org.eu.university',
      validityInfo: { validUntil: getNextMonth() },
      holderKey,
      issuerCertificate: selfSignedCertificate,
      namespaces: {
        'eu.europa.ec.eudi.pid.1': {
          university: 'innsbruck',
          degree: 'bachelor',
          date: date,
          name: 'John Doe',
          not: 'disclosed',
        },
      },
    })

    const certificate = await verifier.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      issuer: { commonName: 'Test' },
      extensions: {
        subjectAlternativeName: {
          name: [{ type: 'dns', value: 'localhost' }],
        },
      },
    })

    const rawCertificate = certificate.toString('base64')
    signedMdoc.deviceKeyId = holderKey.keyId
    await holder.agent.mdoc.store({
      record: MdocRecord.fromMdoc(signedMdoc),
    })

    addTrustedCertificates(holder.agent.config, rawCertificate)
    addTrustedCertificates(verifier.agent.config, rawCertificate)

    const trustedIssuersQueryIds: Array<string | undefined> = []
    const getTrustedIssuersForVerification: GetTrustedIssuersForVerification<
      VerificationSigner,
      OpenId4VcVerificationTypes
    > = async (_agentContext, { signer, verification }) => {
      if (verification.type === 'openId4VpCredential') {
        trustedIssuersQueryIds.push(verification.dcql?.credentialQueryId)
      }

      // Trust the did that issued the sd-jwt vc, and fall back to the trusted certificates configured above for the mdoc
      return signer.method === 'did' ? { trustedIssuers: [{ method: 'did', issuance: verifier.did }] } : undefined
    }
    verifier.agent.context.config.setTrustedIssuersForVerification(getTrustedIssuersForVerification)

    const dcqlQuery = {
      credentials: [
        {
          id: 'university',
          format: ClaimFormat.MsoMdoc,
          meta: { doctype_value: 'org.eu.university' },
          claims: [
            { path: ['eu.europa.ec.eudi.pid.1', 'name'] },
            { path: ['eu.europa.ec.eudi.pid.1', 'degree'] },
            { path: ['eu.europa.ec.eudi.pid.1', 'date'] },
          ],
        },
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: { vct_values: ['OpenBadgeCredential'] },
          claims: [{ path: ['university'] }],
        },
      ],
    } satisfies DcqlQuery

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        responseMode: 'direct_post.jwt',
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [certificate],
        },
        dcql: {
          query: dcqlQuery,
        },
        transactionData: [
          {
            type: 'OpenBadgeTx',
            credential_ids: ['OpenBadgeCredentialDescriptor'],
            transaction_data_hashes_alg: ['sha-256'],
          },
        ],
        version: 'v1',
      })

    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    expect(resolvedAuthorizationRequest.dcql).toEqual({
      queryResult: {
        credentials: [
          {
            multiple: false,
            require_cryptographic_holder_binding: true,
            id: 'university',
            format: 'mso_mdoc',
            claims: [
              { path: ['eu.europa.ec.eudi.pid.1', 'name'] },
              { path: ['eu.europa.ec.eudi.pid.1', 'degree'] },
              { path: ['eu.europa.ec.eudi.pid.1', 'date'] },
            ],
            meta: { doctype_value: 'org.eu.university' },
          },
          {
            multiple: false,
            require_cryptographic_holder_binding: true,
            id: 'OpenBadgeCredentialDescriptor',
            format: 'dc+sd-jwt',
            claims: [{ path: ['university'] }],
            meta: { vct_values: ['OpenBadgeCredential'] },
          },
        ],
        can_be_satisfied: true,
        credential_matches: {
          university: {
            credential_query_id: 'university',
            success: true,
            failed_credentials: expect.any(Array),
            valid_credentials: [
              {
                trusted_authorities: {
                  success: true,
                },
                record: expect.any(MdocRecord),
                input_credential_index: 0,
                success: true,
                meta: {
                  success: true,
                  output: {
                    doctype: 'org.eu.university',
                    credential_format: 'mso_mdoc',
                    cryptographic_holder_binding: true,
                  },
                },
                claims: {
                  success: true,
                  failed_claim_sets: undefined,
                  failed_claims: undefined,
                  valid_claims: expect.any(Array),
                  valid_claim_sets: [
                    {
                      claim_set_index: undefined,
                      success: true,
                      valid_claim_indexes: [0, 1, 2],
                      output: {
                        'eu.europa.ec.eudi.pid.1': {
                          name: 'John Doe',
                          degree: 'bachelor',
                          date,
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
          OpenBadgeCredentialDescriptor: {
            success: true,
            credential_query_id: 'OpenBadgeCredentialDescriptor',
            failed_credentials: expect.any(Array),

            valid_credentials: [
              {
                record: expect.any(SdJwtVcRecord),
                input_credential_index: 1,
                success: true,
                trusted_authorities: { success: true },
                meta: {
                  output: {
                    credential_format: 'dc+sd-jwt',
                    vct: 'OpenBadgeCredential',
                    cryptographic_holder_binding: true,
                  },
                  success: true,
                },
                claims: {
                  success: true,
                  failed_claim_sets: undefined,
                  failed_claims: undefined,
                  valid_claims: [
                    {
                      output: {
                        university: 'innsbruck',
                      },
                      claim_index: 0,
                      claim_id: undefined,
                      success: true,
                    },
                  ],
                  valid_claim_sets: [
                    {
                      claim_set_index: undefined,
                      valid_claim_indexes: [0],
                      success: true,
                      disclosed_paths: [['vct'], ['degree'], ['cnf'], ['iss'], ['iat'], ['university']],
                      output: {
                        cnf: {
                          kid: 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc#z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc',
                        },
                        degree: 'bachelor',
                        iat: expect.any(Number),
                        iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
                        university: 'innsbruck',
                        vct: 'OpenBadgeCredential',
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
        credential_sets: undefined,
      },
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('Dcql not defined')
    }

    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse, authorizationResponsePayload } =
      await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: selectedCredentials,
        },
        transactionData: [{ credentialId: 'OpenBadgeCredentialDescriptor' }],
      })

    // path_nested should not be used for sd-jwt
    expect(authorizationResponsePayload.presentation_submission).toBeUndefined()
    expect(authorizationResponsePayload).toEqual({ state: expect.any(String), vp_token: expect.any(Object) })
    expect(serverResponse).toMatchObject({ status: 200 })

    // The RP MUST validate that the aud (audience) Claim contains the value of the client_id
    // that the RP sent in the Authorization Request as an audience.
    // When the request has been signed, the value might be an HTTPS URL, or a Decentralized Identifier.
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })

    const { dcql, transactionData } = await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(
      verificationSession.id
    )

    expect(trustedIssuersQueryIds.sort()).toEqual(['OpenBadgeCredentialDescriptor', 'university'])

    expect(transactionData).toEqual([
      {
        credentialId: 'OpenBadgeCredentialDescriptor',
        decoded: {
          credential_ids: ['OpenBadgeCredentialDescriptor'],
          transaction_data_hashes_alg: ['sha-256'],
          type: 'OpenBadgeTx',
        },
        encoded:
          'eyJ0eXBlIjoiT3BlbkJhZGdlVHgiLCJjcmVkZW50aWFsX2lkcyI6WyJPcGVuQmFkZ2VDcmVkZW50aWFsRGVzY3JpcHRvciJdLCJ0cmFuc2FjdGlvbl9kYXRhX2hhc2hlc19hbGciOlsic2hhLTI1NiJdfQ',
        presentations: [
          {
            presentationHashIndex: 0,
            hash: 'XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s',
            hashAlg: 'sha-256',
          },
        ],
        transactionDataIndex: 0,
      },
    ])
    const sdJwtPresentation = dcql?.presentations.OpenBadgeCredentialDescriptor?.[0] as SdJwtVc

    expect(sdJwtPresentation.kbJwt?.payload).toMatchObject({
      transaction_data_hashes: ['XwyVd7wFREdVWLpni5QNHggNWXo2J4Ln58t2_ecJ73s'],
      transaction_data_hashes_alg: 'sha-256',
    })
    expect(sdJwtPresentation.prettyClaims).toEqual({
      vct: 'OpenBadgeCredential',
      degree: 'bachelor',
      cnf: expect.any(Object),
      iss: 'did:key:z6MktiQQEqm2yapXBDt1WEVB3dqgvyzi96FuFANYmrgTrKV9',
      iat: expect.any(Number),
      university: 'innsbruck', // TODO: I Think this should be disclosed
    })

    const presentation = dcql?.presentations.university?.[0] as MdocDeviceResponse
    expect(presentation.deviceResponse.documents).toHaveLength(1)

    expect(presentation.issuerClaims).toEqual({
      'org.eu.university': {
        'eu.europa.ec.eudi.pid.1': {
          date,
          name: 'John Doe',
          degree: 'bachelor',
        },
      },
    })
  })

  it('e2e flow with verifier endpoints verifying sd-jwt-vc and mdoc with trusted_authorities (aki) - success case', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    // Create root certificate
    const rootAuthorityKey = await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const rootCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(rootAuthorityKey.publicJwk),
      issuer: { commonName: 'Test Root CA', countryName: 'NL' },
      validity: {
        notBefore: getLastMonth(),
        notAfter: getNextMonth(),
      },
      extensions: {
        subjectKeyIdentifier: {
          include: true,
        },
        keyUsage: {
          usages: [X509KeyUsage.KeyCertSign, X509KeyUsage.CrlSign],
          markAsCritical: true,
        },
        basicConstraints: {
          ca: true,
          pathLenConstraint: 0,
          markAsCritical: true,
        },
      },
    })

    // Create leaf certificate
    const leafKey = await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const leafCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(rootAuthorityKey.publicJwk),
      subjectPublicKey: Kms.PublicJwk.fromPublicJwk(leafKey.publicJwk),
      issuer: rootCertificate.issuer,
      subject: { commonName: 'Test Document Signer', countryName: 'NL' },
      validity: {
        notBefore: getLastMonth(),
        notAfter: getNextMonth(),
      },
      extensions: {
        authorityKeyIdentifier: {
          include: true,
        },
        subjectKeyIdentifier: {
          include: true,
        },
        keyUsage: {
          usages: [X509KeyUsage.DigitalSignature],
          markAsCritical: true,
        },
        extendedKeyUsage: {
          usages: [X509ExtendedKeyUsage.MdlDs],
          markAsCritical: true,
        },
      },
    })

    // Get the AKI value from the leaf certificate for use in trusted_authorities
    const akiValue = leafCertificate.authorityKeyIdentifier
    if (!akiValue) {
      throw new Error('Leaf certificate must have an authorityKeyIdentifier')
    }
    const akiBase64Url = TypedArrayEncoder.toBase64Url(TypedArrayEncoder.fromHex(akiValue))

    // Set trusted certificates
    verifier.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [rootCertificate.toString('pem')] }])
    holder.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [rootCertificate.toString('pem')] }])

    // Sign and store SD-JWT-VC with x5c containing only the leaf certificate
    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'x5c',
        x5c: [leafCertificate], // Only include leaf certificate
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    // Create holder key for mDoc
    const holderKey = Kms.PublicJwk.fromPublicJwk(
      (
        await holder.agent.kms.createKey({
          type: {
            kty: 'EC',
            crv: 'P-256',
          },
        })
      ).publicJwk
    )

    // Sign and store mDoc with only leaf certificate
    const signedMdoc = await verifier.agent.mdoc.sign({
      docType: 'org.eu.university',
      validityInfo: { validUntil: getNextMonth() },
      holderKey,
      issuerCertificate: leafCertificate,
      namespaces: {
        'eu.europa.ec.eudi.pid.1': {
          university: 'innsbruck',
          degree: 'bachelor',
          name: 'John Doe',
        },
      },
    })

    signedMdoc.deviceKeyId = holderKey.keyId
    await holder.agent.mdoc.store({
      record: MdocRecord.fromMdoc(signedMdoc),
    })

    // Create verifier certificate for request signing
    const verifierCertificate = await verifier.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      issuer: { commonName: 'Verifier' },
      extensions: {
        subjectAlternativeName: {
          name: [{ type: 'dns', value: 'localhost' }],
        },
      },
    })

    addTrustedCertificates(holder.agent.config, verifierCertificate.toString('base64'))
    addTrustedCertificates(verifier.agent.config, verifierCertificate.toString('base64'))

    // Create DCQL query with trusted_authorities specifying the AKI
    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
          trusted_authorities: [
            {
              type: 'aki',
              values: [akiBase64Url],
            },
          ],
        },
        {
          format: 'mso_mdoc',
          id: 'university',
          meta: { doctype_value: 'org.eu.university' },
          claims: [
            {
              path: ['eu.europa.ec.eudi.pid.1', 'name'],
            },
            {
              path: ['eu.europa.ec.eudi.pid.1', 'degree'],
            },
          ],
          trusted_authorities: [
            {
              type: 'aki',
              values: [akiBase64Url],
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    // Create authorization request
    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        responseMode: 'direct_post.jwt',
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [verifierCertificate],
        },
        dcql: {
          query: dcqlQuery,
        },
        version: 'v1',
      })

    // Resolve authorization request
    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    // Verify that credentials match with trusted_authorities validation
    expect(resolvedAuthorizationRequest.dcql?.queryResult.can_be_satisfied).toBe(true)
    expect(
      resolvedAuthorizationRequest.dcql?.queryResult.credential_matches.OpenBadgeCredentialDescriptor.success
    ).toBe(true)
    expect(resolvedAuthorizationRequest.dcql?.queryResult.credential_matches.university.success).toBe(true)

    const sdJwtMatch =
      resolvedAuthorizationRequest.dcql?.queryResult.credential_matches.OpenBadgeCredentialDescriptor
        .valid_credentials?.[0]
    expect(sdJwtMatch?.trusted_authorities).toEqual({
      success: true,
      failed_trusted_authority: undefined,
      valid_trusted_authority: {
        output: {
          type: 'aki',
          value: akiBase64Url,
        },
        success: true,
        trusted_authority_index: 0,
      },
    })

    const mdocMatch =
      resolvedAuthorizationRequest.dcql?.queryResult.credential_matches.university.valid_credentials?.[0]
    expect(mdocMatch?.trusted_authorities).toEqual({
      success: true,
      failed_trusted_authority: undefined,
      valid_trusted_authority: {
        output: {
          type: 'aki',
          value: akiBase64Url,
        },
        success: true,
        trusted_authority_index: 0,
      },
    })

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('Expected DCQL')
    }

    // Select and present credentials
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse } = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
      dcql: {
        credentials: selectedCredentials,
      },
    })

    expect(serverResponse).toMatchObject({ status: 200 })

    // Wait for verification to complete
    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.ResponseVerified,
      verificationSessionId: verificationSession.id,
    })

    // Get verified response
    const { dcql } = await verifier.agent.openid4vc.verifier.getVerifiedAuthorizationResponse(verificationSession.id)

    expect(dcql).toBeDefined()
    expect(dcql?.presentations.OpenBadgeCredentialDescriptor).toHaveLength(1)
    expect(dcql?.presentations.university).toHaveLength(1)
  })

  it('e2e flow with verifier endpoints verifying sd-jwt-vc with trusted_authorities (aki) - failure case with mismatched aki', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    // Create root certificate
    const rootAuthorityKey = await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const rootCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(rootAuthorityKey.publicJwk),
      issuer: { commonName: 'Test Root CA', countryName: 'NL' },
      validity: {
        notBefore: getLastMonth(),
        notAfter: getNextMonth(),
      },
      extensions: {
        subjectKeyIdentifier: {
          include: true,
        },
        keyUsage: {
          usages: [X509KeyUsage.KeyCertSign, X509KeyUsage.CrlSign],
          markAsCritical: true,
        },
        basicConstraints: {
          ca: true,
          pathLenConstraint: 0,
          markAsCritical: true,
        },
      },
    })

    // Create leaf certificate
    const leafKey = await verifier.agent.kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const leafCertificate = await X509Service.createCertificate(verifier.agent.context, {
      authorityKey: Kms.PublicJwk.fromPublicJwk(rootAuthorityKey.publicJwk),
      subjectPublicKey: Kms.PublicJwk.fromPublicJwk(leafKey.publicJwk),
      issuer: rootCertificate.issuer,
      subject: { commonName: 'Test Document Signer', countryName: 'NL' },
      validity: {
        notBefore: getLastMonth(),
        notAfter: getNextMonth(),
      },
      extensions: {
        authorityKeyIdentifier: {
          include: true,
        },
        subjectKeyIdentifier: {
          include: true,
        },
        keyUsage: {
          usages: [X509KeyUsage.DigitalSignature],
          markAsCritical: true,
        },
        extendedKeyUsage: {
          usages: [X509ExtendedKeyUsage.MdlDs],
          markAsCritical: true,
        },
      },
    })

    // Set trusted certificates
    verifier.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [rootCertificate.toString('pem')] }])
    holder.agent.config.setTrustedIssuers([{ method: 'x509', issuance: [rootCertificate.toString('pem')] }])

    // Sign and store SD-JWT-VC with x5c containing only the leaf certificate
    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: {
        method: 'x5c',
        x5c: [leafCertificate], // Only include leaf certificate
      },
      payload: {
        vct: 'OpenBadgeCredential',
        university: 'innsbruck',
        degree: 'bachelor',
        name: 'John Doe',
      },
      disclosureFrame: {
        _sd: ['university', 'name'],
      },
    })
    await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    // Create verifier certificate for request signing
    const verifierCertificate = await verifier.agent.x509.createCertificate({
      authorityKey: Kms.PublicJwk.fromPublicJwk(
        (await verifier.agent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })).publicJwk
      ),
      issuer: { commonName: 'Verifier' },
      extensions: {
        subjectAlternativeName: {
          name: [{ type: 'dns', value: 'localhost' }],
        },
      },
    })

    addTrustedCertificates(holder.agent.config, verifierCertificate.toString('base64'))
    addTrustedCertificates(verifier.agent.config, verifierCertificate.toString('base64'))

    // Create DCQL query with DIFFERENT AKI value that doesn't match the credential
    const wrongAkiValue = TypedArrayEncoder.toBase64Url(new Uint8Array(20).fill(0xff))

    // Get the AKI value from the leaf certificate for use in trusted_authorities
    const akiValue = leafCertificate.authorityKeyIdentifier
    if (!akiValue) {
      throw new Error('Leaf certificate must have an authorityKeyIdentifier')
    }
    const akiBase64Url = TypedArrayEncoder.toBase64Url(TypedArrayEncoder.fromHex(akiValue))

    const dcqlQuery = {
      credentials: [
        {
          id: 'OpenBadgeCredentialDescriptor',
          format: 'dc+sd-jwt',
          meta: {
            vct_values: ['OpenBadgeCredential'],
          },
          claims: [
            {
              path: ['university'],
            },
          ],
          trusted_authorities: [
            {
              type: 'aki',
              values: [wrongAkiValue], // Wrong AKI value
            },
          ],
        },
      ],
    } satisfies DcqlQuery

    // Create authorization request
    const {
      authorizationRequest,
      verificationSession: { id: verificationSessionId },
    } = await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
      responseMode: 'direct_post.jwt',
      verifierId: openIdVerifier.verifierId,
      requestSigner: {
        method: 'x5c',
        x5c: [verifierCertificate],
      },
      dcql: {
        query: dcqlQuery,
      },
      version: 'v1',
    })

    // Remove trusted authorities
    // @ts-expect-error
    dcqlQuery.credentials[0].trusted_authorities = undefined

    // Create authorization request
    const { authorizationRequest: authorizationRequest2 } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        responseMode: 'direct_post.jwt',
        verifierId: openIdVerifier.verifierId,
        requestSigner: {
          method: 'x5c',
          x5c: [verifierCertificate],
        },
        dcql: {
          query: dcqlQuery,
        },
        version: 'v1',
      })

    // Resolve authorization request
    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    const resolveAuthorizationWithCredentials =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest2)

    // Verify that the request cannot be satisfied due to mismatched AKI
    expect(resolvedAuthorizationRequest.dcql?.queryResult.can_be_satisfied).toBe(false)

    // Verify that the credential failed trusted_authorities validation
    const credentialMatch =
      resolvedAuthorizationRequest.dcql?.queryResult.credential_matches.OpenBadgeCredentialDescriptor

    expect(credentialMatch?.success).toBe(false)

    // Check that there are failed credentials with trusted_authorities failure
    const failedCredentials = credentialMatch?.failed_credentials
    expect(failedCredentials).toBeDefined()
    expect(failedCredentials?.length).toBeGreaterThan(0)

    const failedCredential = failedCredentials?.[0]
    expect(failedCredential?.trusted_authorities?.success).toBe(false)

    // Overwrite failed query with success query credentials
    resolvedAuthorizationRequest.dcql = resolveAuthorizationWithCredentials.dcql

    if (!resolvedAuthorizationRequest.dcql) {
      throw new Error('Expected DCQL')
    }

    // Select and present credentials
    const selectedCredentials = holder.agent.openid4vc.holder.selectCredentialsForDcqlRequest(
      resolvedAuthorizationRequest.dcql.queryResult
    )

    const { serverResponse } = await holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
      dcql: {
        credentials: selectedCredentials,
      },
    })

    expect(serverResponse).toEqual({
      status: 400,
      body: {
        error: 'invalid_request',
        error_description: 'Presentation submission does not satisfy presentation request.',
      },
    })

    // Wait for verification to complete
    const verificationSession = await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.Error,
      verificationSessionId,
    })

    expect(verificationSession.errorMessage).toEqual(`Presentation submission does not satisfy presentation request.
{
  "error": "invalid_request",
  "error_description": "Presentation submission does not satisfy presentation request."
} Presentations do not satisfy the DCQL query.
 - Presentation at index 0 does not match query credential 'OpenBadgeCredentialDescriptor'. {
  "trusted_authorities": [
    {
      "values": [
        "Expected one of the trusted authority values to be '__________________________8' but received '${akiBase64Url}'"
      ]
    }
  ]
}`)
  })

  it('responds with 200 to an authorization error response (direct_post)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    const errorResponse = {
      error: 'access_denied',
      error_description: 'The user declined the request',
      state: authorizationRequestObject.state as string,
    }

    const response = await fetch(authorizationRequestObject.response_uri as string, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(errorResponse).toString(),
    })

    expect(response.status).toEqual(200)
    expect(await response.json()).toEqual({ redirect_uri: 'https://example.com/redirect' })

    const updatedVerificationSession = await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.Error,
      verificationSessionId: verificationSession.id,
    })

    expect(updatedVerificationSession.errorMessage).toEqual(
      `The wallet returned an openid4vp authorization error response.\n${JSON.stringify(errorResponse, null, 2)}`
    )
  })

  it('returns redirect_uri for a failed verification, but not when the response is replayed', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    const postAuthorizationResponse = () =>
      fetch(authorizationRequestObject.response_uri as string, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          vp_token: JSON.stringify({ UnknownCredentialQuery: ['invalid'] }),
          state: authorizationRequestObject.state as string,
        }).toString(),
      })

    const response = await postAuthorizationResponse()
    expect(response.status).toEqual(400)
    expect(await response.json()).toMatchObject({
      error: 'invalid_request',
      redirect_uri: 'https://example.com/redirect',
    })

    await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.Error,
      verificationSessionId: verificationSession.id,
    })

    const replayResponse = await postAuthorizationResponse()
    expect(replayResponse.status).toEqual(400)
    expect(await replayResponse.json()).toEqual({
      error: 'invalid_request',
      error_description: 'Invalid session',
    })
  })

  it('returns redirect_uri to only one of two concurrent responses for a session', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const signedSdJwtVc = await verifier.agent.sdJwtVc.sign({
      holder: { method: 'did', didUrl: holder.kid },
      issuer: { method: 'did', didUrl: verifier.kid },
      payload: { vct: 'OpenBadgeCredential', university: 'innsbruck' },
    })
    const credentialRecord = await holder.agent.sdJwtVc.store({ record: SdJwtVcRecord.fromSdJwtVc(signedSdJwtVc) })

    const { authorizationRequest } = await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
      verifierId: openIdVerifier.verifierId,
      requestSigner: { method: 'none' },
      responseMode: 'direct_post',
      dcql: {
        query: {
          credentials: [{ id: 'badge', format: 'dc+sd-jwt', meta: { vct_values: ['OpenBadgeCredential'] } }],
        },
      },
      authorizationResponseRedirectUri: 'https://example.com/redirect',
      version: 'v1',
    })
    const resolvedAuthorizationRequest =
      await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)

    // Hold both responses before they complete the session, so both pass the state check before either completes it
    const verifierService = verifier.agent.dependencyManager.resolve(OpenId4VpVerifierService)
    const updatePendingState = verifierService.updatePendingState.bind(verifierService)
    let calls = 0
    let releaseCalls = () => {}
    const bothCalled = new Promise<void>((resolve) => {
      releaseCalls = resolve
    })
    const updateSpy = vi.spyOn(verifierService, 'updatePendingState').mockImplementation(async (...args) => {
      calls++
      if (calls === 2) releaseCalls()
      await bothCalled
      return updatePendingState(...args)
    })

    const acceptAuthorizationRequest = () =>
      holder.agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: resolvedAuthorizationRequest.authorizationRequestPayload,
        dcql: {
          credentials: {
            badge: [
              { claimFormat: ClaimFormat.SdJwtDc, credentialRecord, disclosedPayload: { university: 'innsbruck' } },
            ],
          },
        },
      })
    const responses = await Promise.all([acceptAuthorizationRequest(), acceptAuthorizationRequest()])
    updateSpy.mockRestore()

    expect(responses.map(({ serverResponse }) => serverResponse?.body)).toEqual(
      expect.arrayContaining([
        { redirect_uri: 'https://example.com/redirect' },
        { error: 'invalid_request', error_description: 'Invalid session' },
      ])
    )
  })

  it('returns redirect_uri for a response to an expired session, but not when the response is replayed', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    const verificationSessionRepository = verifier.agent.dependencyManager.resolve(
      OpenId4VcVerificationSessionRepository
    )
    verificationSession.expiresAt = new Date(Date.now() - 1000)
    await verificationSessionRepository.update(verifier.agent.context, verificationSession)

    const postAuthorizationResponse = () =>
      fetch(authorizationRequestObject.response_uri as string, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          error: 'access_denied',
          state: authorizationRequestObject.state as string,
        }).toString(),
      })

    const response = await postAuthorizationResponse()
    expect(response.status).toEqual(400)
    expect(await response.json()).toEqual({
      error: 'invalid_request',
      error_description: 'session expired',
      redirect_uri: 'https://example.com/redirect',
    })

    const replayResponse = await postAuthorizationResponse()
    expect(replayResponse.status).toEqual(400)
    expect(await replayResponse.json()).toEqual({
      error: 'invalid_request',
      error_description: 'Invalid session',
    })
  })

  it('responds with 200 to an encrypted authorization error response (direct_post.jwt)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post.jwt',
        dcql: { query: openBadgeDcqlQuery },
        version: 'v1',
      })

    const encryptionJwk = verificationSession.requestPayload.client_metadata?.jwks?.keys[0]
    if (!encryptionJwk) {
      throw new Error('Expected an encryption jwk in the client metadata')
    }
    // The client metadata publishes the jwk thumbprint as kid, only the session has the KMS key id
    expect(encryptionJwk.kid).toEqual(getThumbprintKid(encryptionJwk as Kms.KmsJwkPublic))
    expect(verificationSession.responseEncryptionKey).toEqual({
      keyId: expect.any(String),
      kmsBackend: expect.any(String),
    })
    expect(JSON.stringify(verificationSession.requestPayload)).not.toContain(
      verificationSession.responseEncryptionKey?.keyId
    )

    const errorResponse = {
      error: 'access_denied',
      error_description: 'The user declined the request',
      state: authorizationRequestObject.state as string,
    }

    const { jwe } = await getOid4vcCallbacks(holder.agent.context).encryptJwe(
      { method: 'jwk', publicJwk: encryptionJwk, alg: 'ECDH-ES', enc: 'A128GCM' },
      JSON.stringify(errorResponse)
    )

    const decrypt = vi.spyOn(verifier.agent.kms, 'decrypt')
    const response = await fetch(authorizationRequestObject.response_uri as string, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ response: jwe }).toString(),
    })

    expect(response.status).toEqual(200)
    expect(await response.json()).toEqual({})
    const { responseEncryptionKey } = verificationSession
    expect(decrypt).toHaveBeenCalledWith(decryptedWith(responseEncryptionKey?.keyId, responseEncryptionKey?.kmsBackend))

    const updatedVerificationSession = await waitForVerificationSessionRecordSubject(verifier.replaySubject, {
      contextCorrelationId: verifier.agent.context.contextCorrelationId,
      state: OpenId4VcVerificationSessionState.Error,
      verificationSessionId: verificationSession.id,
    })

    expect(updatedVerificationSession.errorMessage).toEqual(
      `The wallet returned an openid4vp authorization error response.\n${JSON.stringify(errorResponse, null, 2)}`
    )
  })

  it('decrypts a response to a session without a response encryption key, that published the KMS key id as kid', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()
    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post.jwt',
        dcql: { query: openBadgeDcqlQuery },
        version: 'v1',
      })
    const responseEncryptionKey = verificationSession.responseEncryptionKey
    const requestPayload = verificationSession.authorizationRequestPayload
    const encryptionJwk = requestPayload?.client_metadata?.jwks?.keys[0]
    if (!responseEncryptionKey || !requestPayload || !encryptionJwk) throw new Error('Expected an encryption key')

    // A session created before the thumbprint was used published the KMS key id as kid, and stored no key
    const legacyEncryptionJwk = { ...encryptionJwk, kid: responseEncryptionKey.keyId }
    verificationSession.responseEncryptionKey = undefined
    verificationSession.authorizationRequestPayload = {
      ...requestPayload,
      client_metadata: { ...requestPayload.client_metadata, jwks: { keys: [legacyEncryptionJwk] } },
    }
    await verifier.agent.dependencyManager
      .resolve(OpenId4VcVerificationSessionRepository)
      .update(verifier.agent.context, verificationSession)

    const decrypt = vi.spyOn(verifier.agent.kms, 'decrypt')
    const { jwe } = await getOid4vcCallbacks(holder.agent.context).encryptJwe(
      { method: 'jwk', publicJwk: legacyEncryptionJwk, alg: 'ECDH-ES', enc: 'A128GCM' },
      JSON.stringify({ error: 'access_denied', state: authorizationRequestObject.state as string })
    )
    const response = await fetch(authorizationRequestObject.response_uri as string, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ response: jwe }).toString(),
    })

    expect(response.status).toEqual(200)
    expect(decrypt).toHaveBeenCalledWith(decryptedWith(responseEncryptionKey.keyId, undefined))
  })

  // @openid4vc/openid4vp only decrypts with the request's own key (the jwk in its client metadata with the JWE `kid`).
  // This fails if that changes, as then any key the verifier holds could decrypt a response to this session.
  it('rejects an encrypted authorization response encrypted to another key the verifier holds', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()
    const createAuthorizationRequest = () =>
      verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post.jwt',
        dcql: { query: openBadgeDcqlQuery },
        version: 'v1',
      })
    const { authorizationRequestObject } = await createAuthorizationRequest()
    const { verificationSession: otherVerificationSession } = await createAuthorizationRequest()

    const otherEncryptionJwk = otherVerificationSession.requestPayload.client_metadata?.jwks?.keys[0]
    if (!otherEncryptionJwk) {
      throw new Error('Expected an encryption jwk in the client metadata')
    }

    const { jwe } = await getOid4vcCallbacks(holder.agent.context).encryptJwe(
      { method: 'jwk', publicJwk: otherEncryptionJwk, alg: 'ECDH-ES', enc: 'A128GCM' },
      JSON.stringify({ error: 'access_denied', state: authorizationRequestObject.state })
    )

    const response = await fetch(authorizationRequestObject.response_uri as string, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ response: jwe }).toString(),
    })

    expect(response.status).toEqual(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_request' })
  })

  it('holder declines an authorization request (direct_post)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    const resolved = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)
    const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolved.authorizationRequestPayload,
    })

    expect(result).toEqual({
      ok: true,
      serverResponse: { status: 200, body: { redirect_uri: 'https://example.com/redirect' } },
      authorizationResponse: { error: 'access_denied', state: resolved.authorizationRequestPayload.state },
      authorizationResponsePayload: { error: 'access_denied', state: resolved.authorizationRequestPayload.state },
      redirectUri: 'https://example.com/redirect',
    })

    expect(await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)).toMatchObject({
      state: OpenId4VcVerificationSessionState.Error,
      errorMessage: expect.stringContaining('"error": "access_denied"'),
    })
  })

  it('holder declines an authorization request (direct_post.jwt)', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequest, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post.jwt',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    const resolved = await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)
    const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: resolved.authorizationRequestPayload,
      error: 'access_denied',
    })

    expect(result).toMatchObject({
      ok: true,
      serverResponse: { status: 200 },
      authorizationResponse: { response: expect.any(String) },
      redirectUri: 'https://example.com/redirect',
    })

    expect(await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)).toMatchObject({
      state: OpenId4VcVerificationSessionState.Error,
      errorMessage: expect.stringContaining('"error": "access_denied"'),
    })
  })

  it.each([
    ['no encryption key', { jwks: undefined }],
    ['an unsupported enc value', { encrypted_response_enc_values_supported: ['A256CBC-HS512'] }],
  ])(
    'holder sends an unencrypted error response when it cannot encrypt it (direct_post.jwt, %s)',
    async (_, clientMetadata) => {
      const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

      const { authorizationRequest, verificationSession } =
        await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
          verifierId: openIdVerifier.verifierId,
          requestSigner: { method: 'none' },
          responseMode: 'direct_post.jwt',
          dcql: { query: openBadgeDcqlQuery },
          authorizationResponseRedirectUri: 'https://example.com/redirect',
          version: 'v1',
        })

      const { authorizationRequestPayload } =
        await holder.agent.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(authorizationRequest)
      const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
        authorizationRequestPayload: {
          ...authorizationRequestPayload,
          client_metadata: { ...authorizationRequestPayload.client_metadata, ...clientMetadata },
        },
      })

      expect(result).toMatchObject({
        ok: true,
        authorizationResponse: { error: 'access_denied' },
        redirectUri: 'https://example.com/redirect',
      })

      expect(await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)).toMatchObject({
        state: OpenId4VcVerificationSessionState.Error,
      })
    }
  )

  it('holder declines a dc api authorization request', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject } = await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
      verifierId: openIdVerifier.verifierId,
      requestSigner: { method: 'none' },
      responseMode: 'dc_api',
      expectedOrigins: ['https://example.com'],
      dcql: { query: openBadgeDcqlQuery },
      version: 'v1',
    })

    const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
      authorizationRequestPayload: authorizationRequestObject as OpenId4VpAuthorizationRequestPayload,
      origin: 'https://example.com',
      errorDescription: 'Not included for the DC API',
    })

    expect(result).toEqual({
      ok: true,
      authorizationResponse: { error: 'access_denied' },
      authorizationResponsePayload: { error: 'access_denied' },
    })
  })

  it('holder sends an error for a request with an unsupported format, without following the redirect for an unauthenticated client', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    // The client id no longer matches the response uri, so the client is not authenticated
    const error = await holder.agent.openid4vc.holder
      .resolveOpenId4VpAuthorizationRequest({
        ...authorizationRequestObject,
        client_id: 'redirect_uri:https://other.example.com/response',
      })
      .catch((error) => error)

    expect(error).toBeInstanceOf(Openid4vpAuthorizationRequestError)
    expect(error).toMatchObject({ isClientAuthenticated: false, errorResponse: { error: 'invalid_client' } })

    const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
      authorizationRequestError: error,
    })

    expect(result).toMatchObject({
      ok: true,
      serverResponse: { status: 200, body: { redirect_uri: 'https://example.com/redirect' } },
      authorizationResponsePayload: { error: 'invalid_client' },
      redirectUri: undefined,
    })
    expect(await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)).toMatchObject({
      state: OpenId4VcVerificationSessionState.Error,
    })
  })

  it('holder sends vp_formats_not_supported when none of the requested formats are supported', async () => {
    const openIdVerifier = await verifier.agent.openid4vc.verifier.createVerifier()

    const { authorizationRequestObject, verificationSession } =
      await verifier.agent.openid4vc.verifier.createAuthorizationRequest({
        verifierId: openIdVerifier.verifierId,
        requestSigner: { method: 'none' },
        responseMode: 'direct_post',
        dcql: { query: openBadgeDcqlQuery },
        authorizationResponseRedirectUri: 'https://example.com/redirect',
        version: 'v1',
      })

    const error = await holder.agent.openid4vc.holder
      .resolveOpenId4VpAuthorizationRequest({
        ...authorizationRequestObject,
        dcql_query: { credentials: [{ id: 'anoncreds', format: 'ac_vp' }] },
      })
      .catch((error) => error)

    expect(error).toBeInstanceOf(Openid4vpAuthorizationRequestError)
    expect(error).toMatchObject({ isClientAuthenticated: true, errorResponse: { error: 'vp_formats_not_supported' } })

    const result = await holder.agent.openid4vc.holder.declineOpenId4VpAuthorizationRequest({
      authorizationRequestError: error,
    })

    expect(result).toMatchObject({ ok: true, redirectUri: 'https://example.com/redirect' })
    expect(await verifier.agent.openid4vc.verifier.getVerificationSessionById(verificationSession.id)).toMatchObject({
      state: OpenId4VcVerificationSessionState.Error,
      errorMessage: expect.stringContaining('"error": "vp_formats_not_supported"'),
    })
  })
})
