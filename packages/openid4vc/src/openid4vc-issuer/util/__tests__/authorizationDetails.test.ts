import type { OpenId4VciMetadata } from '../../../shared'
import { parseOpenIdCredentialAuthorizationDetails } from '../authorizationDetails'

const issuerMetadata = {
  credentialIssuer: {
    credential_configurations_supported: {
      universityDegree: {
        format: 'jwt_vc_json',
        credential_definition: {
          type: ['VerifiableCredential', 'UniversityDegreeCredential'],
        },
      },
    },
  },
  knownCredentialConfigurations: {
    universityDegree: {
      format: 'jwt_vc_json',
      credential_definition: {
        type: ['VerifiableCredential', 'UniversityDegreeCredential'],
      },
    },
  },
} as unknown as OpenId4VciMetadata

describe('parseOpenIdCredentialAuthorizationDetails', () => {
  test('resolves a draft 11-14 format-based authorization detail', () => {
    expect(
      parseOpenIdCredentialAuthorizationDetails(
        [
          {
            type: 'openid_credential',
            format: 'jwt_vc_json',
            credential_definition: {
              type: ['VerifiableCredential', 'UniversityDegreeCredential'],
            },
          },
        ],
        issuerMetadata
      )
    ).toEqual([
      {
        type: 'openid_credential',
        credentialConfigurationId: 'universityDegree',
      },
    ])
  })
})
