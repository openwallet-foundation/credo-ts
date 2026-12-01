import { Oauth2ServerErrorResponseError } from '@openid4vc/oauth2'
import {
  type CredentialRequestFormatSpecific,
  getCredentialConfigurationsMatchingRequestFormat,
} from '@openid4vc/openid4vci'
import type { OpenId4VciCredentialConfigurationsSupported, OpenId4VciMetadata } from '../../shared'
import type { OpenId4VciAuthorizationDetail } from '../OpenId4VcIssuerServiceOptions'

const invalidAuthorizationDetails = (description: string) =>
  new Oauth2ServerErrorResponseError({
    error: 'invalid_authorization_details',
    error_description: description,
  })

export function parseOpenIdCredentialAuthorizationDetails(
  value: unknown,
  issuerMetadata: OpenId4VciMetadata
): OpenId4VciAuthorizationDetail[] | undefined {
  if (value === undefined) return undefined

  let authorizationDetails: unknown = value
  if (typeof authorizationDetails === 'string') {
    try {
      authorizationDetails = JSON.parse(authorizationDetails)
    } catch {
      throw invalidAuthorizationDetails("'authorization_details' must be a JSON array")
    }
  }

  if (!Array.isArray(authorizationDetails) || authorizationDetails.length === 0) {
    throw invalidAuthorizationDetails("'authorization_details' must be a non-empty array")
  }

  const credentialConfigurationIds = new Set<string>()
  return authorizationDetails.flatMap((detail) => {
    if (
      typeof detail !== 'object' ||
      detail === null ||
      (detail as Record<string, unknown>).type !== 'openid_credential'
    ) {
      throw invalidAuthorizationDetails("Each 'authorization_details' entry must be an 'openid_credential'")
    }

    const authorizationDetail = detail as Record<string, unknown>
    const credentialConfigurationIdsForDetail =
      typeof authorizationDetail.credential_configuration_id === 'string'
        ? [authorizationDetail.credential_configuration_id]
        : typeof authorizationDetail.format === 'string'
          ? Object.keys(
              getCredentialConfigurationsMatchingRequestFormat({
                issuerMetadata,
                requestFormat: authorizationDetail as CredentialRequestFormatSpecific,
              })
            )
          : []

    if (credentialConfigurationIdsForDetail.length === 0) {
      throw invalidAuthorizationDetails(
        "Each 'authorization_details' entry must have a 'credential_configuration_id' or match a credential request format"
      )
    }

    return credentialConfigurationIdsForDetail.map((credentialConfigurationId) => {
      if (credentialConfigurationIds.has(credentialConfigurationId)) {
        throw invalidAuthorizationDetails(
          `Credential configuration '${credentialConfigurationId}' is requested more than once in 'authorization_details'`
        )
      }
      credentialConfigurationIds.add(credentialConfigurationId)

      return { type: 'openid_credential', credentialConfigurationId }
    })
  })
}

export function getCredentialConfigurationsForAuthorizationDetails<
  Configurations extends OpenId4VciCredentialConfigurationsSupported,
>(
  authorizationDetails: OpenId4VciAuthorizationDetail[] | undefined,
  credentialConfigurationsSupported: Configurations
): Configurations {
  if (!authorizationDetails) return {} as Configurations

  return Object.fromEntries(
    authorizationDetails.map(({ credentialConfigurationId }) => {
      const configuration = credentialConfigurationsSupported[credentialConfigurationId]
      if (!configuration) {
        throw invalidAuthorizationDetails(
          `Credential configuration '${credentialConfigurationId}' is not available for issuance`
        )
      }
      return [credentialConfigurationId, configuration]
    })
  ) as Configurations
}
