import type {
  AgentContext,
  DcqlCredentialsForRequest,
  DcqlMatchWithRecord,
  DcqlPresentation,
  DcqlQuery,
  DcqlQueryResult,
  DcqlValidCredential,
  DidDocument,
  DidPurpose,
  JsonValue,
  SdJwtVc,
  TrustedIssuer,
  TrustedIssuerDid,
  VerificationSigner,
} from '@credo-ts/core'
import {
  areEquivalentDidPeer4Forms,
  asArray,
  CredoError,
  DcqlService,
  DidKey,
  DidsApi,
  deepEquality,
  getPublicJwkFromVerificationMethod,
  IndyAgentService,
  isJsonObject,
  isNonEmptyArray,
  JsonEncoder,
  JwsService,
  JwtPayload,
  Kms,
  parseDid,
  parseX5c,
  SdJwtVcApi,
  TrustedIssuerContext,
  TypedArrayEncoder,
  tryParseDid,
  verkeyToPublicJwk,
  W3cV2CredentialService,
  W3cV2EnvelopedVerifiableCredential,
  W3cV2SdJwtVerifiableCredential,
  W3cV2SdJwtVerifiablePresentation,
} from '@credo-ts/core'
import type { DidCommMessage } from '../../../../DidCommMessage'
import type { DidCommVerificationTypes } from '../../../../DidCommTrustedIssuersVerificationTypes'
import { DidCommAttachment, DidCommAttachmentData } from '../../../../decorators/attachment/DidCommAttachment'
import { DidCommDocumentService } from '../../../../services'
import type { DidCommConnectionRecord } from '../../../connections'
import { DidCommConnectionService } from '../../../connections'
import { DidCommOutOfBandRole } from '../../../oob/domain/DidCommOutOfBandRole'
import type { OutOfBandDidCommService } from '../../../oob/domain/OutOfBandDidCommService'
import { DidCommOutOfBandRepository } from '../../../oob/repository'
import { DidCommPresentationProblemReportReason } from '../../errors'
import { DidCommProofFormatSpec } from '../../models'
import { V2PresentationProblemReportError } from '../../protocol/v2/errors'
import type { DidCommProofExchangeRecord } from '../../repository'
import type { DidCommProofFormatService } from '../DidCommProofFormatService'
import type {
  DidCommFormatCreateRequestOptions,
  DidCommProofFormatAcceptProposalOptions,
  DidCommProofFormatAcceptRequestOptions,
  DidCommProofFormatAutoRespondPresentationOptions,
  DidCommProofFormatAutoRespondProposalOptions,
  DidCommProofFormatAutoRespondRequestOptions,
  DidCommProofFormatCreateProposalOptions,
  DidCommProofFormatCreateReturn,
  DidCommProofFormatGetCredentialsForRequestOptions,
  DidCommProofFormatProcessOptions,
  DidCommProofFormatProcessPresentationOptions,
  DidCommProofFormatProcessRequestOptions,
  DidCommProofFormatSelectCredentialsForRequestOptions,
} from '../DidCommProofFormatServiceOptions'
import type {
  DcqlPresentationAttachment,
  DcqlProposalAttachment,
  DcqlRequestAttachment,
  DidCommDcqlProofFormat,
} from './DidCommDcqlProofFormat'

const DCQL_REQUEST = 'didcomm/dcql-request@v1.0'
const DCQL_PRESENTATION = 'didcomm/dcql-presentation@v1.0'

const AUDIENCE_PREFIX = 'didcomm:'
const NONCE_PATTERN = /^[A-Za-z0-9\-._~]+$/
const DEFAULT_MAX_PRESENTATION_AGE_SECONDS = 300

const SUPPORTED_CREDENTIAL_FORMATS = ['dc+sd-jwt', 'vc+sd-jwt']
const DCQL_LIBRARY_FORMATS = ['mso_mdoc', 'dc+sd-jwt', 'vc+sd-jwt', 'jwt_vc_json', 'ldp_vc']
const NON_SELECTIVELY_DISCLOSABLE_CREDENTIAL_CLAIMS = [
  '@context',
  'type',
  'issuer',
  'validFrom',
  'validUntil',
  'credentialStatus',
  'credentialSchema',
  'relatedResource',
  'cnf',
]
const NON_SELECTIVELY_DISCLOSABLE_PRESENTATION_CLAIMS = ['nonce', 'aud', 'iat']

type ParsedDcqlQuery = ReturnType<DcqlService['validateDcqlQuery']>
type DcqlCredentialQuery = ParsedDcqlQuery['credentials'][number]
type ParsedDcqlRequest = Omit<DcqlRequestAttachment, 'dcql_query'> & { dcql_query: ParsedDcqlQuery }

class WrongNonceOrAudienceError extends CredoError {
  public constructor(credentialQueryId: string) {
    super(`vp_token entry for '${credentialQueryId}' has a wrong 'nonce' or 'aud'`)
  }
}

// Same credential_sets rule as runDcqlQuery in the dcql library, applied after unmatching what cannot be presented
export function withUnsupportedFormatsUnmatched(result: DcqlQueryResult, createdDids: string[]): DcqlQueryResult {
  const credential_matches = Object.fromEntries(
    result.credentials.map((credentialQuery): [string, DcqlMatchWithRecord] => [
      credentialQuery.id,
      getPresentableMatch(credentialQuery, result.credential_matches[credentialQuery.id], createdDids),
    ])
  )
  const credential_sets = result.credential_sets?.map((set) => {
    const matchingOptions = set.options.filter((option) => option.every((id) => credential_matches[id]?.success))
    return { ...set, matching_options: isNonEmptyArray(matchingOptions) ? matchingOptions : undefined }
  })

  return {
    ...result,
    credential_matches,
    credential_sets: credential_sets as DcqlQueryResult['credential_sets'],
    can_be_satisfied: credential_sets
      ? credential_sets.every((set) => !set.required || set.matching_options !== undefined)
      : result.credentials.every(({ id }) => credential_matches[id].success),
  }
}

function getPresentableMatch(
  credentialQuery: DcqlCredentialQuery,
  match: DcqlMatchWithRecord | undefined,
  createdDids: string[]
): DcqlMatchWithRecord {
  const unmatched: DcqlMatchWithRecord = { success: false, credential_query_id: credentialQuery.id }
  if (!SUPPORTED_CREDENTIAL_FORMATS.includes(credentialQuery.format) || !match) return unmatched
  if (!match.success) return match
  if (credentialQuery.format === 'vc+sd-jwt' && credentialQuery.require_cryptographic_holder_binding === false) {
    return unmatched
  }

  const validCredentials = (match.valid_credentials as DcqlValidCredential[]).filter(({ record }) =>
    isPresentable(credentialQuery.format, record.firstCredential, createdDids)
  )
  return isNonEmptyArray(validCredentials)
    ? ({ ...match, valid_credentials: validCredentials } as DcqlMatchWithRecord)
    : unmatched
}

// RFC 0882 makes presenting a dc+sd-jwt without cnf a MAY, and core always adds a KB-JWT
function isPresentable(format: string, credential: unknown, createdDids: string[]): boolean {
  if (format === 'dc+sd-jwt') return (credential as SdJwtVc).holder !== undefined
  const signerDid = getVcSdJwtSignerDid(credential)
  return signerDid !== undefined && createdDids.includes(signerDid)
}

// Mirrors the signer DID resolvePresentationSigner picks for the presentation DcqlService creates
function getVcSdJwtSignerDid(credential: unknown): string | undefined {
  if (!(credential instanceof W3cV2SdJwtVerifiableCredential)) return undefined
  const { cnf } = credential.sdJwt.payload
  if (!isJsonObject(cnf)) return undefined

  const cnfDid = typeof cnf.kid === 'string' ? tryParseDid(cnf.kid)?.did : undefined
  const signerDid = credential.resolvedCredential.credentialSubjectIds[0] ?? cnfDid
  return typeof cnf.kid !== 'string' || cnfDid === signerDid ? signerDid : undefined
}

async function getCreatedSignerDids(agentContext: AgentContext, credentials: unknown[]): Promise<string[]> {
  const signerDids = new Set(credentials.flatMap((credential) => getVcSdJwtSignerDid(credential) ?? []))
  const createdDids = await Promise.all(
    Array.from(signerDids).map(async (did) =>
      (await agentContext.resolve(DidsApi).getCreatedDids({ did })).length > 0 ? [did] : []
    )
  )
  return createdDids.flat()
}

export interface DidCommDcqlProofFormatServiceOptions {
  /** How old, in seconds, a KB-JWT or `vp+sd-jwt` `iat` may be. `validitySkewSeconds` is added on top. Defaults to 300. */
  maxPresentationAgeSeconds?: number
}

export class DidCommDcqlProofFormatService implements DidCommProofFormatService<DidCommDcqlProofFormat> {
  public readonly formatKey = 'dcql' as const
  private hasLoggedExperimentalWarning = false
  private readonly maxPresentationAgeSeconds: number

  public constructor(options: DidCommDcqlProofFormatServiceOptions = {}) {
    this.maxPresentationAgeSeconds = options.maxPresentationAgeSeconds ?? DEFAULT_MAX_PRESENTATION_AGE_SECONDS
  }

  public supportsFormat(formatIdentifier: string): boolean {
    return formatIdentifier === DCQL_REQUEST || formatIdentifier === DCQL_PRESENTATION
  }

  public async createProposal(
    agentContext: AgentContext,
    { proofFormats, attachmentId }: DidCommProofFormatCreateProposalOptions<DidCommDcqlProofFormat>
  ): Promise<DidCommProofFormatCreateReturn> {
    const dcqlFormat = proofFormats.dcql
    if (!dcqlFormat) {
      throw new CredoError('Missing DCQL format in create proposal attachment format')
    }

    this.validateDcqlQuery(agentContext, dcqlFormat.dcqlQuery)

    const format = new DidCommProofFormatSpec({ format: DCQL_REQUEST, attachmentId })
    const proposal: DcqlProposalAttachment = { dcql_query: dcqlFormat.dcqlQuery }

    return { format, attachment: this.getFormatData(proposal, format.attachmentId) }
  }

  public async processProposal(
    agentContext: AgentContext,
    { attachment }: DidCommProofFormatProcessOptions
  ): Promise<void> {
    const proposal = attachment.getDataAsJson<unknown>()
    if (!isJsonObject(proposal)) {
      throw new CredoError('DCQL proposal attachment must be a JSON object')
    }
    if ('nonce' in proposal || 'audience' in proposal) {
      throw new CredoError("DCQL proposal attachment must not have a 'nonce' or an 'audience'")
    }

    this.validateDcqlQuery(agentContext, proposal.dcql_query)
  }

  public async acceptProposal(
    agentContext: AgentContext,
    {
      proofRecord,
      proofFormats,
      proposalAttachment,
      attachmentId,
    }: DidCommProofFormatAcceptProposalOptions<DidCommDcqlProofFormat>
  ): Promise<DidCommProofFormatCreateReturn> {
    const proposal = proposalAttachment.getDataAsJson<DcqlProposalAttachment>()

    return this.createRequestAttachment(
      agentContext,
      proofRecord,
      proofFormats?.dcql?.dcqlQuery ?? proposal.dcql_query,
      attachmentId
    )
  }

  public async createRequest(
    agentContext: AgentContext,
    { proofRecord, proofFormats, attachmentId }: DidCommFormatCreateRequestOptions<DidCommDcqlProofFormat>
  ): Promise<DidCommProofFormatCreateReturn> {
    const dcqlFormat = proofFormats.dcql
    if (!dcqlFormat) {
      throw new CredoError('Missing DCQL format in create request attachment format')
    }

    return this.createRequestAttachment(
      agentContext,
      proofRecord,
      dcqlFormat.dcqlQuery,
      attachmentId,
      dcqlFormat.audienceDid
    )
  }

  public async processRequest(
    agentContext: AgentContext,
    { attachment, proofRecord, requestMessage }: DidCommProofFormatProcessRequestOptions
  ): Promise<void> {
    try {
      const request = this.parseRequest(agentContext, attachment)
      await this.assertAudience(agentContext, proofRecord, request.audience, requestMessage)
    } catch (error) {
      throw new V2PresentationProblemReportError(error.message, {
        problemCode: DidCommPresentationProblemReportReason.Abandoned,
      })
    }
  }

  public async acceptRequest(
    agentContext: AgentContext,
    { proofFormats, requestAttachment, attachmentId }: DidCommProofFormatAcceptRequestOptions<DidCommDcqlProofFormat>
  ): Promise<DidCommProofFormatCreateReturn> {
    const request = this.parseRequest(agentContext, requestAttachment)

    const dcqlService = agentContext.resolve(DcqlService)
    const credentials =
      proofFormats?.dcql?.credentials ??
      dcqlService.selectCredentialsForRequest(await this.getQueryResult(agentContext, request.dcql_query))

    const createdDids = await getCreatedSignerDids(
      agentContext,
      Object.values(credentials).flatMap((entries) =>
        entries.map(({ credentialRecord }) => credentialRecord.firstCredential)
      )
    )
    for (const [credentialQueryId, entries] of Object.entries(credentials)) {
      const credentialQuery = request.dcql_query.credentials.find(({ id }) => id === credentialQueryId)
      if (!credentialQuery || !SUPPORTED_CREDENTIAL_FORMATS.includes(credentialQuery.format)) {
        throw new CredoError("DCQL requests can only be presented with 'dc+sd-jwt' or 'vc+sd-jwt' credentials")
      }
      this.assertVcSdJwtHolderBindingRequired(credentialQuery)
      if (
        entries.some(
          ({ credentialRecord }) =>
            !isPresentable(credentialQuery.format, credentialRecord.firstCredential, createdDids)
        )
      ) {
        throw new CredoError(
          credentialQuery.format === 'dc+sd-jwt'
            ? `Credential Query '${credentialQueryId}' cannot be presented with the selected dc+sd-jwt credential, because it has no 'cnf'`
            : `Credential Query '${credentialQueryId}' cannot be presented with the selected vc+sd-jwt credential, because this agent cannot sign a presentation for its 'cnf'`
        )
      }
      if (entries.length === 0 || (entries.length > 1 && credentialQuery.multiple !== true)) {
        throw new CredoError(
          `Credential Query '${credentialQueryId}' must be presented with exactly one credential unless it sets 'multiple'`
        )
      }
    }

    const isDelivered = (credentialQueryIds: string[]): boolean => credentialQueryIds.every((id) => id in credentials)
    const { credential_sets: credentialSets, credentials: credentialQueries } = request.dcql_query
    if (
      credentialSets
        ? !credentialSets.every((set) => set.required === false || set.options.some(isDelivered))
        : !isDelivered(credentialQueries.map(({ id }) => id))
    ) {
      throw new CredoError('The selected credentials do not deliver every credential the DCQL request requires')
    }

    const { encodedDcqlPresentation } = await dcqlService.createPresentation(agentContext, {
      credentialQueryToCredential: credentials,
      challenge: request.nonce,
      domain: request.audience,
    })

    const format = new DidCommProofFormatSpec({ format: DCQL_PRESENTATION, attachmentId })
    const presentation = { vp_token: encodedDcqlPresentation } as DcqlPresentationAttachment

    return { format, attachment: this.getFormatData(presentation, format.attachmentId) }
  }

  public async processPresentation(
    agentContext: AgentContext,
    { requestAttachment, attachment, proofRecord }: DidCommProofFormatProcessPresentationOptions
  ): Promise<boolean> {
    const request = this.parseRequest(agentContext, requestAttachment)
    const { vp_token: vpToken } = attachment.getDataAsJson<Partial<DcqlPresentationAttachment>>()
    if (!isJsonObject(vpToken)) {
      throw new CredoError("DCQL presentation attachment must have a 'vp_token' object")
    }

    const entriesByQuery = Object.entries(vpToken).map(([credentialQueryId, entries]) => {
      const credentialQuery = request.dcql_query.credentials.find(({ id }) => id === credentialQueryId)
      if (!credentialQuery) {
        throw new CredoError(`vp_token has an entry for '${credentialQueryId}', which is not a Credential Query`)
      }
      if (
        !Array.isArray(entries) ||
        entries.length === 0 ||
        (entries.length > 1 && credentialQuery.multiple !== true)
      ) {
        throw new CredoError(`vp_token entry for '${credentialQueryId}' has an invalid number of presentations`)
      }

      if (!SUPPORTED_CREDENTIAL_FORMATS.includes(credentialQuery.format)) {
        throw new CredoError(
          `vp_token entry for '${credentialQueryId}' has format '${credentialQuery.format}', which cannot be verified`
        )
      }

      return { credentialQuery, entries }
    })

    const presentations: DcqlPresentation = {}
    const discarded: string[] = []
    for (const { credentialQuery, entries } of entriesByQuery) {
      const verified: Array<SdJwtVc | W3cV2SdJwtVerifiablePresentation> = []
      for (const entry of entries) {
        try {
          verified.push(await this.verifyPresentation(agentContext, proofRecord, credentialQuery, entry, request))
        } catch (error) {
          if (error instanceof WrongNonceOrAudienceError) throw error
          discarded.push(`${credentialQuery.id}: ${error.message}`)
        }
      }
      if (isNonEmptyArray(verified)) presentations[credentialQuery.id] = verified
    }

    try {
      await agentContext
        .resolve(DcqlService)
        .assertValidDcqlPresentation(agentContext, presentations, request.dcql_query)
    } catch (error) {
      throw new CredoError(`${error.message} Discarded presentations: ${discarded.join('; ') || 'none'}`, {
        cause: error,
      })
    }

    return true
  }

  public async getCredentialsForRequest(
    agentContext: AgentContext,
    { requestAttachment }: DidCommProofFormatGetCredentialsForRequestOptions<DidCommDcqlProofFormat>
  ): Promise<DcqlQueryResult> {
    const request = this.parseRequest(agentContext, requestAttachment)

    return this.getQueryResult(agentContext, request.dcql_query)
  }

  public async selectCredentialsForRequest(
    agentContext: AgentContext,
    { requestAttachment }: DidCommProofFormatSelectCredentialsForRequestOptions<DidCommDcqlProofFormat>
  ): Promise<{ credentials: DcqlCredentialsForRequest }> {
    const request = this.parseRequest(agentContext, requestAttachment)
    const queryResult = await this.getQueryResult(agentContext, request.dcql_query)

    return { credentials: agentContext.resolve(DcqlService).selectCredentialsForRequest(queryResult) }
  }

  public async shouldAutoRespondToProposal(
    _agentContext: AgentContext,
    { proposalAttachment, requestAttachment }: DidCommProofFormatAutoRespondProposalOptions
  ): Promise<boolean> {
    const proposal = proposalAttachment.getDataAsJson<DcqlProposalAttachment>()
    const request = requestAttachment.getDataAsJson<DcqlRequestAttachment>()

    return deepEquality(request.dcql_query, proposal.dcql_query)
  }

  public async shouldAutoRespondToRequest(
    _agentContext: AgentContext,
    { proposalAttachment, requestAttachment }: DidCommProofFormatAutoRespondRequestOptions
  ): Promise<boolean> {
    const proposal = proposalAttachment.getDataAsJson<DcqlProposalAttachment>()
    const request = requestAttachment.getDataAsJson<DcqlRequestAttachment>()

    return deepEquality(request.dcql_query, proposal.dcql_query)
  }

  public async shouldAutoRespondToPresentation(
    _agentContext: AgentContext,
    _options: DidCommProofFormatAutoRespondPresentationOptions
  ): Promise<boolean> {
    return true
  }

  private async getQueryResult(agentContext: AgentContext, dcqlQuery: ParsedDcqlQuery): Promise<DcqlQueryResult> {
    const credentials = dcqlQuery.credentials.filter(({ format }) => DCQL_LIBRARY_FORMATS.includes(format))
    const result = isNonEmptyArray(credentials)
      ? await agentContext.resolve(DcqlService).getCredentialsForRequest(agentContext, { credentials })
      : { credential_matches: {} }
    const createdDids = await getCreatedSignerDids(
      agentContext,
      Object.values(result.credential_matches).flatMap((match) =>
        match.success
          ? (match.valid_credentials as DcqlValidCredential[]).map(({ record }) => record.firstCredential)
          : []
      )
    )

    return withUnsupportedFormatsUnmatched(
      { ...result, credentials: dcqlQuery.credentials, credential_sets: dcqlQuery.credential_sets } as DcqlQueryResult,
      createdDids
    )
  }

  private async createRequestAttachment(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    dcqlQuery: DcqlQuery,
    attachmentId?: string,
    audienceDid?: string
  ): Promise<DidCommProofFormatCreateReturn> {
    for (const credentialQuery of this.validateDcqlQuery(agentContext, dcqlQuery).credentials) {
      if (!SUPPORTED_CREDENTIAL_FORMATS.includes(credentialQuery.format)) {
        throw new CredoError(
          `Credential Query '${credentialQuery.id}' has format '${credentialQuery.format}', but only 'dc+sd-jwt' and 'vc+sd-jwt' presentations can be verified`
        )
      }
      this.assertVcSdJwtHolderBindingRequired(credentialQuery)
    }
    const verifierDid = await this.getVerifierDid(agentContext, proofRecord, audienceDid)

    const kms = agentContext.resolve(Kms.KeyManagementApi)
    const format = new DidCommProofFormatSpec({ format: DCQL_REQUEST, attachmentId })
    const request: DcqlRequestAttachment = {
      dcql_query: dcqlQuery,
      nonce: TypedArrayEncoder.toBase64Url(kms.randomBytes({ length: 32 })),
      audience: `${AUDIENCE_PREFIX}${verifierDid}`,
    }

    return { format, attachment: this.getFormatData(request, format.attachmentId) }
  }

  private parseRequest(agentContext: AgentContext, attachment: DidCommAttachment): ParsedDcqlRequest {
    const request = attachment.getDataAsJson<unknown>()
    if (!isJsonObject(request)) {
      throw new CredoError('DCQL request attachment must be a JSON object')
    }

    const { nonce, audience } = request
    if ('transaction_data' in request) {
      throw new CredoError("DCQL request attachment must not have 'transaction_data'")
    }
    if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) {
      throw new CredoError("DCQL request attachment must have a 'nonce' of URL safe characters")
    }

    if (typeof audience !== 'string' || !audience.startsWith(AUDIENCE_PREFIX)) {
      throw new CredoError(`DCQL request attachment must have an 'audience' that starts with '${AUDIENCE_PREFIX}'`)
    }

    const audienceDid = audience.slice(AUDIENCE_PREFIX.length)
    if (parseDid(audienceDid).did !== audienceDid) {
      throw new CredoError("DCQL request 'audience' must be a DID without a path, query or fragment")
    }

    return { dcql_query: this.validateDcqlQuery(agentContext, request.dcql_query), nonce, audience }
  }

  private validateDcqlQuery(agentContext: AgentContext, dcqlQuery: unknown): ParsedDcqlQuery {
    this.logExperimentalWarning(agentContext)
    const rawCredentials = isJsonObject(dcqlQuery) && Array.isArray(dcqlQuery.credentials) ? dcqlQuery.credentials : []
    const isUnknownFormat = (credentialQuery: unknown): credentialQuery is Record<string, unknown> =>
      isJsonObject(credentialQuery) &&
      typeof credentialQuery.format === 'string' &&
      !DCQL_LIBRARY_FORMATS.includes(credentialQuery.format)
    // The dcql library cannot parse other formats, so a stand-in checks their id and credential_sets references
    const parsed = agentContext.resolve(DcqlService).validateDcqlQuery(
      isJsonObject(dcqlQuery)
        ? {
            ...dcqlQuery,
            credentials: rawCredentials.map((credentialQuery) =>
              isUnknownFormat(credentialQuery) ? { id: credentialQuery.id, format: 'dc+sd-jwt' } : credentialQuery
            ),
          }
        : dcqlQuery
    )
    parsed.credentials = parsed.credentials.map((credentialQuery, index) =>
      isUnknownFormat(rawCredentials[index])
        ? (rawCredentials[index] as unknown as DcqlCredentialQuery)
        : credentialQuery
    ) as ParsedDcqlQuery['credentials']

    for (const credentialQuery of (dcqlQuery as { credentials: Array<Record<string, unknown>> }).credentials) {
      const { id, format, meta } = credentialQuery
      if (!isJsonObject(meta)) {
        throw new CredoError(`Credential Query '${id}' must have 'meta'`)
      }
      if (format === 'dc+sd-jwt' && !Array.isArray(meta.vct_values)) {
        throw new CredoError(`Credential Query '${id}' with format 'dc+sd-jwt' must have 'meta.vct_values'`)
      }
      if (format === 'vc+sd-jwt' && !Array.isArray(meta.type_values)) {
        throw new CredoError(`Credential Query '${id}' with format 'vc+sd-jwt' must have 'meta.type_values'`)
      }
      if (format === 'mso_mdoc' && typeof meta.doctype_value !== 'string') {
        throw new CredoError(`Credential Query '${id}' with format 'mso_mdoc' must have 'meta.doctype_value'`)
      }
    }

    for (const { id, format, meta } of parsed.credentials) {
      if (format === 'vc+sd-jwt' && !(meta && 'type_values' in meta)) {
        throw new CredoError(
          `Credential Query '${id}' with format 'vc+sd-jwt' must have 'meta.type_values' as an array of string arrays`
        )
      }
    }

    return parsed
  }

  private logExperimentalWarning(agentContext: AgentContext): void {
    if (this.hasLoggedExperimentalWarning) return
    this.hasLoggedExperimentalWarning = true
    agentContext.config.logger.warn(
      "The DCQL proof format of '@credo-ts/didcomm' is experimental and could have unexpected breaking changes. When using this format, make sure to use strict versions for all @credo-ts packages."
    )
  }

  private assertVcSdJwtHolderBindingRequired(credentialQuery: DcqlCredentialQuery): void {
    if (credentialQuery.format === 'vc+sd-jwt' && credentialQuery.require_cryptographic_holder_binding === false) {
      throw new CredoError(
        `Credential Query '${credentialQuery.id}' asks for a vc+sd-jwt without holder binding, which is not supported`
      )
    }
  }

  private async getVerifierDid(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    audienceDid?: string
  ): Promise<string> {
    if (!proofRecord.connectionId) {
      if (!audienceDid || tryParseDid(audienceDid)?.did !== audienceDid) {
        throw new CredoError(
          'DCQL requests without a connection need proofFormats.dcql.audienceDid, a DID without a path, query or fragment for the service of the out-of-band invitation'
        )
      }
      return audienceDid
    }

    const connection = await agentContext
      .resolve(DidCommConnectionService)
      .getById(agentContext, proofRecord.connectionId)
    if (!connection.did) {
      throw new CredoError(`Connection '${connection.id}' has no DID to use as the audience`)
    }
    if (audienceDid !== undefined && audienceDid !== connection.did) {
      throw new CredoError(`DCQL audienceDid '${audienceDid}' is not the DID of connection '${connection.id}'`)
    }

    return connection.did
  }

  private async assertAudience(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    audience: string,
    requestMessage: DidCommMessage
  ): Promise<void> {
    const audienceDid = audience.slice(AUDIENCE_PREFIX.length)
    const connection = proofRecord.connectionId
      ? await agentContext.resolve(DidCommConnectionService).getById(agentContext, proofRecord.connectionId)
      : undefined

    const outOfBandRecords = await agentContext.resolve(DidCommOutOfBandRepository).findByQuery(agentContext, {
      role: DidCommOutOfBandRole.Receiver,
      invitationRequestsThreadIds: [proofRecord.threadId],
    })
    const outOfBandRecord =
      outOfBandRecords.length > 1
        ? outOfBandRecords.find(({ id }) => id === connection?.outOfBandId)
        : outOfBandRecords[0]
    if (outOfBandRecords.length > 1 && !outOfBandRecord) {
      throw new CredoError('DCQL request was attached to more than one out-of-band invitation')
    }

    if (outOfBandRecord && connection?.outOfBandId === outOfBandRecord.id) {
      throw new CredoError(
        'DCQL request was attached to the invitation that created the connection. Send the request after the connection exists'
      )
    }

    if (!connection) {
      // The presentation goes to the `~service` when the request has one, see getServicesForMessage
      const requestServiceKeys = requestMessage.service?.resolvedDidCommService.recipientKeys
      if (!outOfBandRecord && !requestServiceKeys) {
        throw new CredoError('DCQL request has no connection or out-of-band invitation to check the audience against')
      }
      if (outOfBandRecord) {
        await this.assertAudienceIsServiceDid(agentContext, outOfBandRecord.outOfBandInvitation.getServices(), audience)
      }
      if (
        requestServiceKeys &&
        (requestServiceKeys.length !== 1 || new DidKey(requestServiceKeys[0]).did !== audienceDid)
      ) {
        throw new CredoError(
          `DCQL request audience '${audience}' is not the DID of the service the presentation goes to`
        )
      }
      return
    }

    const didcommV2 =
      connection.didcommVersion === 'v2' || requestMessage.from !== undefined || requestMessage.to !== undefined
    if (didcommV2) {
      const to = requestMessage.to === undefined ? [] : asArray(requestMessage.to)
      if (typeof requestMessage.from !== 'string' || to.length !== 1) {
        throw new CredoError("DCQL request over DIDComm v2 must have a 'from' and a 'to' with exactly one DID")
      }
      // The presentation goes from connection.did to connection.theirDid, so the request must be addressed between them
      if (
        !connection.did ||
        !connection.theirDid ||
        !areEquivalentDidPeer4Forms(to[0], connection.did) ||
        !areEquivalentDidPeer4Forms(parseDid(requestMessage.from).did, connection.theirDid)
      ) {
        throw new CredoError("DCQL request 'from' and 'to' are not the DIDs of the connection")
      }
    }

    await this.assertAudienceIsConnectionDid(agentContext, connection, audience, didcommV2)
  }

  private async assertAudienceIsConnectionDid(
    agentContext: AgentContext,
    connection: DidCommConnectionRecord,
    audience: string,
    didcommV2: boolean
  ): Promise<void> {
    const audienceDid = audience.slice(AUDIENCE_PREFIX.length)
    if (connection.theirDid && areEquivalentDidPeer4Forms(connection.theirDid, audienceDid)) return

    const audienceError = `DCQL request audience '${audience}' is not the verifier DID of the connection`
    if (!connection.theirDid) throw new CredoError(audienceError)

    try {
      const recipientKeys = didcommV2
        ? getKeyAgreementKeys(await agentContext.resolve(DidsApi).resolveDidDocument(connection.theirDid))
        : (
            await agentContext.resolve(DidCommDocumentService).resolveServicesFromDid(agentContext, connection.theirDid)
          ).flatMap((service) => service.recipientKeys)
      if (recipientKeys.length > 0) {
        const audienceKeys = getAudienceKeys(await agentContext.resolve(DidsApi).resolveDidDocument(audienceDid))
        if (recipientKeys.every((key) => audienceKeys.some((audienceKey) => audienceKey.equals(key)))) return
      }
    } catch (error) {
      throw new CredoError(audienceError, { cause: error })
    }

    throw new CredoError(audienceError)
  }

  // Picks the service the way DidCommOutOfBandService.getResolvedServiceForOutOfBandServices does
  private async assertAudienceIsServiceDid(
    agentContext: AgentContext,
    services: Array<string | OutOfBandDidCommService>,
    audience: string
  ): Promise<void> {
    const audienceDid = audience.slice(AUDIENCE_PREFIX.length)
    for (const service of services) {
      if (typeof service === 'string') {
        const didServices = await agentContext
          .resolve(DidCommDocumentService)
          .resolveServicesFromDid(agentContext, service)
        if (didServices.length === 0) continue
        if (parseDid(service).did === audienceDid) return
      } else if (service.recipientKeys.length === 1 && parseDid(service.recipientKeys[0]).did === audienceDid) {
        return
      }
      break
    }

    throw new CredoError(`DCQL request audience '${audience}' is not the DID of the service the presentation goes to`)
  }

  private async verifyPresentation(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    credentialQuery: DcqlCredentialQuery,
    presentation: unknown,
    request: ParsedDcqlRequest
  ): Promise<SdJwtVc | W3cV2SdJwtVerifiablePresentation> {
    if (typeof presentation !== 'string') {
      throw new CredoError(`Presentation for Credential Query '${credentialQuery.id}' must be a string`)
    }

    if (credentialQuery.format === 'dc+sd-jwt') {
      return this.verifySdJwtDc(agentContext, proofRecord, credentialQuery, presentation, request)
    }
    if (credentialQuery.format === 'vc+sd-jwt') {
      return this.verifyW3cV2SdJwt(agentContext, proofRecord, credentialQuery, presentation, request)
    }

    throw new CredoError(`Credential Query format '${credentialQuery.format}' is not supported`)
  }

  private async verifySdJwtDc(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    credentialQuery: DcqlCredentialQuery,
    presentation: string,
    request: ParsedDcqlRequest
  ): Promise<SdJwtVc> {
    const sdJwtVcApi = agentContext.resolve(SdJwtVcApi)
    const sdJwtVc = sdJwtVcApi.fromCompact(presentation)
    if (sdJwtVc.header.typ !== 'dc+sd-jwt') {
      throw new CredoError("dc+sd-jwt presentation must have header 'typ' 'dc+sd-jwt'")
    }
    if (typeof sdJwtVc.payload.iss === 'string' && sdJwtVc.payload.iss.startsWith('did:') && sdJwtVc.header.x5c) {
      throw new CredoError("dc+sd-jwt with a DID 'iss' must not have an 'x5c' header")
    }
    let trustedIssuers: TrustedIssuer[] | undefined
    if (sdJwtVc.issuer.method === 'did') {
      trustedIssuers = await this.assertTrustedIssuer(agentContext, proofRecord, sdJwtVc.issuer.didUrl, sdJwtVc)
    } else if (sdJwtVc.issuer.method === 'x5c') {
      // sdJwtVcApi.verify validates the certificate chain against these
      trustedIssuers = await this.getTrustedIssuers(
        agentContext,
        proofRecord,
        { method: 'x509', certificateChain: parseX5c(agentContext, sdJwtVc.issuer.x5c) },
        sdJwtVc
      )
    }

    const requireHolderBinding = credentialQuery.require_cryptographic_holder_binding !== false
    if (
      (requireHolderBinding || sdJwtVc.kbJwt) &&
      (sdJwtVc.kbJwt?.payload.nonce !== request.nonce || sdJwtVc.kbJwt?.payload.aud !== request.audience)
    ) {
      throw new WrongNonceOrAudienceError(credentialQuery.id)
    }

    const vctValues = credentialQuery.format === 'dc+sd-jwt' ? credentialQuery.meta?.vct_values : undefined
    if (!vctValues?.includes(sdJwtVc.payload.vct)) {
      throw new CredoError("dc+sd-jwt 'vct' is not one of the Credential Query 'meta.vct_values'")
    }
    if ('status' in sdJwtVc.prettyClaims) {
      this.assertSupportedStatus(sdJwtVc.payload.status)
    }

    const result = await sdJwtVcApi.verify({
      sdJwtVc: presentation,
      keyBinding:
        requireHolderBinding || sdJwtVc.kbJwt ? { audience: request.audience, nonce: request.nonce } : undefined,
      trustedIssuers,
    })
    if (!result.isValid) {
      throw new CredoError(`dc+sd-jwt presentation is invalid: ${result.error.message}`, { cause: result.error })
    }

    if (result.sdJwtVc.kbJwt) {
      this.assertFreshIssuedAt(agentContext, result.sdJwtVc.kbJwt.payload.iat)
      await this.resolveCnfKey(agentContext, result.sdJwtVc.payload.cnf)
    }

    return result.sdJwtVc
  }

  private assertSupportedStatus(status: unknown): void {
    if (status === undefined || hasSdDigests(status)) {
      throw new CredoError("dc+sd-jwt 'status' must not be selectively disclosable")
    }
    const uri = isJsonObject(status) && isJsonObject(status.status_list) ? status.status_list.uri : undefined
    if (typeof uri !== 'string') {
      throw new CredoError("dc+sd-jwt 'status' must have a 'status_list' with a 'uri'")
    }
    if (!uri.startsWith('https://')) {
      throw new CredoError(`dc+sd-jwt status list 'uri' '${uri}' must use https`)
    }
  }

  // Not W3cV2CredentialService.verifyPresentation: RFC 0882 binds through `cnf` only, and core resolves the signer
  // through a DID (fails a `cnf.jwk` signer) and requires it to be a `credentialSubject.id`. Core also accepts what the
  // RFC rejects: a missing `typ`, several entries, a KB-JWT on the enveloped credential, an array `aud`, a selectively
  // disclosable `nonce`, a stale `iat`, a missing `cnf`, a header `kid` other than `cnf.kid` and an unchecked
  // `credentialStatus`. Its flat result also can't reject the whole response on a wrong `nonce` or `aud` (step 6).
  private async verifyW3cV2SdJwt(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    credentialQuery: DcqlCredentialQuery,
    presentation: string,
    request: ParsedDcqlRequest
  ): Promise<W3cV2SdJwtVerifiablePresentation> {
    if (credentialQuery.require_cryptographic_holder_binding === false) {
      throw new CredoError('vc+sd-jwt presentations without holder binding are not supported')
    }

    if (JsonEncoder.fromBase64Url(presentation.split('.')[0]).typ !== 'vp+sd-jwt') {
      // RFC 0882 counts the missing vp+sd-jwt nonce and aud of a bare credential as wrong values
      const credential = W3cV2SdJwtVerifiableCredential.fromCompact(presentation)
      await this.assertTrustedIssuer(agentContext, proofRecord, credential.resolvedCredential.issuerId, credential)
      throw new WrongNonceOrAudienceError(credentialQuery.id)
    }

    const verifiablePresentation = W3cV2SdJwtVerifiablePresentation.fromCompact(presentation)
    const entries = asArray(verifiablePresentation.resolvedPresentation.verifiableCredential)
    const entry = entries[0]
    if (entries.length !== 1 || !(entry instanceof W3cV2EnvelopedVerifiableCredential)) {
      throw new CredoError('vp+sd-jwt must hold exactly one EnvelopedVerifiableCredential')
    }

    const credential = entry.envelopedCredential
    if (!(credential instanceof W3cV2SdJwtVerifiableCredential)) {
      throw new CredoError('vp+sd-jwt must envelope a vc+sd-jwt credential')
    }
    const trustedIssuers = await this.assertTrustedIssuer(
      agentContext,
      proofRecord,
      credential.resolvedCredential.issuerId,
      credential
    )

    const { payload, prettyClaims, kbJwt } = verifiablePresentation.sdJwt
    if (payload.nonce !== request.nonce || payload.aud !== request.audience) {
      throw new WrongNonceOrAudienceError(credentialQuery.id)
    }
    if (kbJwt) {
      throw new CredoError('vp+sd-jwt must not have a KB-JWT')
    }
    if ('vc' in prettyClaims || 'vp' in prettyClaims) {
      throw new CredoError("vp+sd-jwt must not have the claims 'vc' or 'vp'")
    }
    for (const claim of NON_SELECTIVELY_DISCLOSABLE_PRESENTATION_CLAIMS) {
      if (claim in prettyClaims && !(claim in payload)) {
        throw new CredoError(`vp+sd-jwt claim '${claim}' must not be selectively disclosable`)
      }
    }
    if (credential.sdJwt.header.typ !== undefined && credential.sdJwt.header.typ !== 'vc+sd-jwt') {
      throw new CredoError("Enveloped credential header 'typ' must be 'vc+sd-jwt'")
    }
    if (credential.sdJwt.kbJwt) {
      throw new CredoError('Enveloped credential must not have a KB-JWT')
    }
    for (const claim of NON_SELECTIVELY_DISCLOSABLE_CREDENTIAL_CLAIMS) {
      if (
        claim in credential.sdJwt.prettyClaims &&
        (!(claim in credential.sdJwt.payload) || hasSdDigests(credential.sdJwt.payload[claim]))
      ) {
        throw new CredoError(`Enveloped credential claim '${claim}' must not be selectively disclosable`)
      }
    }
    // RFC 0882 requires a status to be checked when present, and Credo has no status mechanism for W3C VC 2.0
    if (credential.resolvedCredential.credentialStatus !== undefined) {
      throw new CredoError("Enveloped credential 'credentialStatus' cannot be checked")
    }

    this.assertHolderBindingKid(verifiablePresentation, credential)
    await this.assertSignedWithCnfKey(agentContext, verifiablePresentation, credential)

    const result = await agentContext
      .resolve(W3cV2CredentialService)
      .verifyCredential(agentContext, { credential, trustedIssuers })
    if (!result.isValid) {
      const failed = Object.entries(result.validations)
        .filter(([, validation]) => validation && !validation.isValid)
        .map(([name, validation]) => `${name}: ${validation?.error?.message}`)
      throw new CredoError(`vc+sd-jwt presentation is invalid: ${[result.error?.message, ...failed].join(', ')}`, {
        cause: result.error,
      })
    }

    if (payload.iat !== undefined) {
      this.assertFreshIssuedAt(agentContext, payload.iat)
    }

    return verifiablePresentation
  }

  /**
   * Resolved with the proof exchange, so trust can depend on it. Returns `undefined` when the callback has no result
   * for the proof exchange, after which trust is resolved with the core `credential` verification type.
   */
  private async getTrustedIssuers<Signer extends VerificationSigner>(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    signer: Signer,
    credential: SdJwtVc | W3cV2SdJwtVerifiableCredential
  ) {
    return (
      await TrustedIssuerContext.getTrustedIssuersForVerification<Signer, DidCommVerificationTypes>(
        agentContext,
        {
          signer,
          verification: { type: 'didCommProofCredential', didCommProofExchangeRecord: proofRecord, credential },
        },
        { fallbackToConfig: false }
      )
    )?.trustedIssuers
  }

  /**
   * Returns the matched trusted issuer, for the verify call that follows. It would otherwise resolve trust again
   * without the proof exchange.
   */
  private async assertTrustedIssuer(
    agentContext: AgentContext,
    proofRecord: DidCommProofExchangeRecord,
    didUrl: string,
    credential: SdJwtVc | W3cV2SdJwtVerifiableCredential
  ): Promise<TrustedIssuerDid[]> {
    const signer = { method: 'did', didUrl } as const
    const { trustedIssuer } = await TrustedIssuerContext.ensureTrustedSigner(
      agentContext,
      { signer, verification: { type: 'credential', credential } },
      await this.getTrustedIssuers(agentContext, proofRecord, signer, credential)
    )

    return [trustedIssuer]
  }

  private assertHolderBindingKid(
    presentation: W3cV2SdJwtVerifiablePresentation,
    credential: W3cV2SdJwtVerifiableCredential
  ): void {
    const cnf = credential.sdJwt.payload.cnf
    if (isJsonObject(cnf) && isJsonObject(cnf.jwk)) return
    if (!isJsonObject(cnf) || typeof cnf.kid !== 'string' || !cnf.kid.startsWith('did:') || !cnf.kid.includes('#')) {
      throw new CredoError("Credential must have a 'cnf' with a 'jwk' or an absolute DID URL 'kid'")
    }
    if (presentation.sdJwt.header.kid !== cnf.kid) {
      throw new CredoError("vp+sd-jwt header 'kid' must be the credential 'cnf.kid'")
    }
  }

  // RFC 0882 binds the holder through `cnf` only, so `credentialSubject.id` is not checked against the signer
  private async assertSignedWithCnfKey(
    agentContext: AgentContext,
    presentation: W3cV2SdJwtVerifiablePresentation,
    credential: W3cV2SdJwtVerifiableCredential
  ): Promise<void> {
    const cnf = credential.sdJwt.payload.cnf
    const { isValid } = await agentContext.resolve(JwsService).verifyJws(agentContext, {
      jws: presentation.encoded.split('~')[0],
      jwsSigner: { method: 'jwk', jwk: await this.resolveCnfKey(agentContext, cnf) },
      allowedJwsSignerMethods: ['jwk'],
    })
    if (!isValid) {
      throw new CredoError("vp+sd-jwt is not signed with the credential 'cnf' key")
    }

    JwtPayload.fromJson(presentation.sdJwt.payload).validate({
      skewSeconds: agentContext.config.validitySkewSeconds,
    })

    const { holderId } = presentation.resolvedPresentation
    if (
      isJsonObject(cnf) &&
      typeof cnf.kid === 'string' &&
      holderId !== undefined &&
      holderId !== parseDid(cnf.kid).did
    ) {
      throw new CredoError(`vp+sd-jwt holder '${holderId}' is not the DID of the credential 'cnf.kid'`)
    }
  }

  private async resolveCnfKey(agentContext: AgentContext, cnf: unknown): Promise<Kms.PublicJwk> {
    if (isJsonObject(cnf) && isJsonObject(cnf.jwk)) {
      return Kms.PublicJwk.fromUnknown(cnf.jwk)
    }
    if (isJsonObject(cnf) && typeof cnf.kid === 'string' && cnf.kid.startsWith('did:') && cnf.kid.includes('#')) {
      return this.resolveDidUrlKey(agentContext, cnf.kid, ['authentication'])
    }

    throw new CredoError("Credential must have a 'cnf' with a 'jwk' or an absolute DID URL 'kid'")
  }

  private async resolveDidUrlKey(
    agentContext: AgentContext,
    didUrl: string,
    purposes?: DidPurpose[]
  ): Promise<Kms.PublicJwk> {
    const didDocument = await agentContext.resolve(DidsApi).resolveDidDocument(didUrl)

    return getPublicJwkFromVerificationMethod(didDocument.dereferenceKey(didUrl, purposes))
  }

  private assertFreshIssuedAt(agentContext: AgentContext, issuedAt: unknown): void {
    const now = Math.floor(Date.now() / 1000)
    const skew = agentContext.config.validitySkewSeconds
    if (
      typeof issuedAt !== 'number' ||
      issuedAt > now + skew ||
      issuedAt < now - this.maxPresentationAgeSeconds - skew
    ) {
      throw new CredoError(`Presentation 'iat' ${issuedAt} is outside the accepted window`)
    }
  }

  private getFormatData(data: unknown, id: string): DidCommAttachment {
    return new DidCommAttachment({
      id,
      mimeType: 'application/json',
      data: new DidCommAttachmentData({ json: data as JsonValue }),
    })
  }
}

// RFC 0882 Audience only needs the recipient keys to be present, so keys that do not convert are skipped
function getAudienceKeys(didDocument: DidDocument): Kms.PublicJwk[] {
  const keys: Kms.PublicJwk[] = []
  const addKey = (getKey: () => Kms.PublicJwk): void => {
    try {
      keys.push(getKey())
    } catch {}
  }

  for (const method of [...(didDocument.keyAgreement ?? []), ...(didDocument.authentication ?? [])]) {
    addKey(() =>
      getPublicJwkFromVerificationMethod(
        typeof method === 'string' ? didDocument.dereferenceVerificationMethod(method) : method
      )
    )
  }
  for (const service of didDocument.didCommServices) {
    for (const recipientKey of service.recipientKeys) {
      addKey(() =>
        service.type === IndyAgentService.type
          ? verkeyToPublicJwk(recipientKey)
          : getPublicJwkFromVerificationMethod(didDocument.dereferenceKey(recipientKey))
      )
    }
  }

  return keys
}

function getKeyAgreementKeys(didDocument: DidDocument): Kms.PublicJwk[] {
  return (didDocument.keyAgreement ?? []).map((method) =>
    getPublicJwkFromVerificationMethod(
      typeof method === 'string' ? didDocument.dereferenceVerificationMethod(method) : method
    )
  )
}

function hasSdDigests(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSdDigests)
  if (!isJsonObject(value)) return false

  return '_sd' in value || '...' in value || Object.values(value).some(hasSdDigests)
}
