import type { AgentContext } from '../../agent'
import { CredoWebCrypto } from '../../crypto/webcrypto'
import { injectable } from '../../plugins'
import { validateCriticalCrlExtensionIds } from './utils/criticalExtensions'
import {
  fetchCrl,
  getCachedCrlDownloadFailures,
  getCachedCrlSummary,
  setCachedCrlDownloadFailures,
  setCachedCrlSummary,
} from './utils/crlFetcher'
import {
  buildCrlSummary,
  CrlSummaryVerifiedCrl,
  computeCrlSha256,
  computeIssuerNameSha256,
  computeIssuerPublicJwkThumbprint,
  type VerifiedCrl,
  type X509CrlSummary,
} from './utils/crlSummary'
import { X509Certificate, X509KeyUsage } from './X509Certificate'
import { X509CertificateCache } from './X509CertificateCache'
import { X509CertificateRevocationList, type X509CertificateRevocationListEntry } from './X509CertificateRevocationList'
import { ALL_REVOCATION_REASONS_MASK, X509RevocationReason } from './X509CrlDistributionPoint'
import { X509CrlUnavailableError, X509Error } from './X509Error'
import { X509ModuleConfig } from './X509ModuleConfig'
import type {
  X509CheckCertificateRevocationOptions,
  X509FetchCertificateRevocationListOptions,
  X509ParseOptions,
} from './X509ServiceOptions'
import {
  withX509RevocationCheckDefaults,
  X509RevocationCheckMode,
  type X509RevocationCheckOptionsWithDefaults,
} from './X509ValidationOptions'
import type { X509CertificateSingleValidationResult } from './X509ValidationResult'

export interface X509RevocationCheckResult {
  isValid: boolean
  isRevoked?: boolean
  error?: Error
  details?: string
  method?: 'crl'
}

interface FetchCrlOptions {
  url: string
  issuerCertificate: X509Certificate
  verificationDate: Date
  options: Pick<
    X509RevocationCheckOptionsWithDefaults,
    'timeoutMs' | 'maxCrlSizeBytes' | 'crlCacheExpirySeconds' | 'crlUnavailableCacheExpirySeconds'
  >
  useCache: boolean
  parseOptions: X509ParseOptions
}

// `summary` lets checks that share a download reuse it without reading it back from the cache
type FetchCrlResult =
  | { success: true; crl: VerifiedCrl; summary?: X509CrlSummary }
  | { success: false; error: string; reachable: boolean }

// Running CRL downloads by url and download limits, so concurrent checks of the same CRL share one
// download and parse, and a check with a short timeout doesn't fail checks with a longer one
const crlDownloadsInFlight = new Map<string, Promise<FetchCrlResult>>()

// A distribution point is only remembered as unavailable after this many failed downloads in a row,
// so one failed download does not fail the checks that follow it
const crlDownloadFailuresBeforeUnavailable = 3

@injectable()
// biome-ignore lint/complexity/noStaticOnlyClass: Service class pattern used in Credo
export class X509RevocationService {
  /**
   * Check the revocation status of a single certificate using CRL.
   */
  public static async checkCertificateRevocation(
    agentContext: AgentContext,
    { certificate, issuerCertificate, revocationCheckOptions, parseOptions }: X509CheckCertificateRevocationOptions
  ): Promise<X509RevocationCheckResult> {
    const config = agentContext.dependencyManager.resolve(X509ModuleConfig)
    const effectiveParseOptions = parseOptions ?? config.parseOptions

    const parsedCertificate =
      certificate instanceof X509Certificate
        ? certificate
        : X509CertificateCache.parseCertificate(agentContext, certificate, effectiveParseOptions)
    const parsedIssuerCertificate =
      issuerCertificate instanceof X509Certificate
        ? issuerCertificate
        : X509CertificateCache.parseCertificate(agentContext, issuerCertificate, effectiveParseOptions)

    const options = withX509RevocationCheckDefaults(revocationCheckOptions, config.revocationCheck)

    const mode = options.mode
    if (mode === X509RevocationCheckMode.Disabled) {
      return { isValid: true, details: 'Revocation checking disabled' }
    }

    try {
      return await X509RevocationService.checkCrl(
        agentContext,
        parsedCertificate,
        parsedIssuerCertificate,
        options,
        options.verificationDate ?? new Date(),
        effectiveParseOptions
      )
    } catch (error) {
      return X509RevocationService.handleRevocationError(error, mode)
    }
  }

  /**
   * Check the revocation status of every certificate in a chain (the leaf and, unless
   * `checkFullChain` is disabled, the intermediate CAs). The root is skipped as it is self-issued and
   * not covered by a CRL we can fetch and verify.
   *
   * The chain must be ordered from root (index 0) to leaf (last index); each certificate's issuer is
   * the certificate that precedes it in the chain.
   *
   * The same CRL handling limitations as {@link checkCertificateRevocation} apply (CRL only; delta
   * and indirect CRLs rejected; no IDP distribution-point-name matching; no `onlySomeReasons`
   * cross-check; Freshest CRL / AIA and `invalidityDate` not processed).
   */
  public static async checkCertificateChainRevocation(
    agentContext: AgentContext,
    certificateChain: X509Certificate[],
    config: X509ModuleConfig,
    verificationDate: Date,
    parseOptions?: X509ParseOptions
  ): Promise<X509CertificateSingleValidationResult> {
    const configuredRevocationCheck = config.revocationCheck
    if (configuredRevocationCheck.mode === X509RevocationCheckMode.Disabled) {
      return { isValid: true, details: 'Revocation checking disabled' }
    }

    // Use the chain's verificationDate for CRL validity (thisUpdate/nextUpdate) checks
    // unless the revocation config explicitly overrides it.
    const revocationConfig: X509RevocationCheckOptionsWithDefaults = {
      ...configuredRevocationCheck,
      verificationDate: configuredRevocationCheck.verificationDate ?? verificationDate,
    }

    // The chain is ordered from root (index 0) to leaf (last index). A certificate's issuer is the
    // certificate that precedes it in the chain. The root certificate (index 0) is skipped.
    const checkFullChain = revocationConfig.checkFullChain
    const startIndex = checkFullChain ? 1 : certificateChain.length - 1

    for (let i = startIndex; i < certificateChain.length; i++) {
      const certificate = certificateChain[i]
      // The issuer is the preceding certificate in the chain.
      const issuerCertificate = certificateChain[i - 1]

      if (!issuerCertificate) {
        // No issuer available (e.g. a single self-signed certificate); nothing to check.
        continue
      }

      const result = await X509RevocationService.checkCertificateRevocation(agentContext, {
        certificate,
        issuerCertificate,
        revocationCheckOptions: revocationConfig,
        parseOptions,
      })

      if (!result.isValid) {
        return {
          isValid: false,
          error: result.error,
          details: result.details,
        }
      }
    }

    return { isValid: true, details: 'No certificates are revoked' }
  }

  /**
   * Checks the revocation status of a certificate using CRL with proper reason partitioning
   * Based on RFC 5280 Section 5.2.5
   */
  private static async checkCrl(
    agentContext: AgentContext,
    certificate: X509Certificate,
    issuerCertificate: X509Certificate,
    options: X509RevocationCheckOptionsWithDefaults,
    verificationDate: Date,
    parseOptions: X509ParseOptions
  ): Promise<X509RevocationCheckResult> {
    // Get CRL distribution points from certificate
    const distributionPoints = certificate.crlDistributionPoints
    if (distributionPoints.length === 0) {
      return {
        isValid: true,
        details: 'No CRL distribution points in certificate',
      }
    }

    // Step 1: Check if there's a "full" distribution point (no reasons specified). Indirect CRLs
    // (those with a crlIssuer) are excluded here - we can't verify them, so they fall through to the
    // partitioned path below where they are tracked as an unsupported feature instead of being
    // fetched and failing verification against the wrong issuer.
    const fullDistributionPoint = distributionPoints.find(
      (dp) => dp.reasons === undefined && dp.crlIssuer === undefined
    )

    if (fullDistributionPoint) {
      // Full DP covers all reasons - just fetch and check this one CRL
      return await X509RevocationService.checkDistributionPoint(
        agentContext,
        certificate,
        issuerCertificate,
        fullDistributionPoint,
        verificationDate,
        options,
        parseOptions
      )
    }

    // Step 2: No full DP - need to ensure required reasons are covered by fetching multiple CRLs
    // Calculate which reasons we need to cover
    // Default: require all reasons that are actually present in the certificate's DPs
    // (no point requiring reasons the issuer never published DPs for)
    const requiredReasonsMask = options.requiredReasons
      ? X509RevocationService.calculateReasonMask(options.requiredReasons)
      : X509RevocationService.calculateAllReasonsInDPs(distributionPoints)

    let coveredReasons = 0 // Bitmask of covered reason codes
    const coveredCrls: VerifiedCrl[] = []
    const fetchedDPs: string[] = []
    const fetchErrors: string[] = [] // Track errors for DPs we couldn't fetch
    const unsupportedDPs: Array<{ reasons: number; feature: string }> = [] // Track DPs we can't process

    // Whether any DP downloaded a CRL that then failed verification/validity
    let integrityFailure = false

    for (const dp of distributionPoints) {
      // Calculate which reasons this DP covers
      const dpReasonMask = X509RevocationService.calculateReasonMask(dp.reasons)

      // Check if this DP adds any new coverage for reasons we care about
      const newCoverage = dpReasonMask & requiredReasonsMask & ~coveredReasons
      if (newCoverage === 0) {
        // This DP doesn't add any new reason coverage for required reasons, skip it
        continue
      }

      // Check for unsupported features
      if (dp.crlIssuer !== undefined) {
        // This DP uses an indirect CRL (different issuer) which we don't support
        // Track it but don't fail immediately - we might cover these reasons with other DPs
        unsupportedDPs.push({ reasons: dpReasonMask, feature: `crlIssuer (${dp.crlIssuer})` })
        continue
      }

      // Try to fetch CRL from this distribution point
      const result = await X509RevocationService.fetchAndVerifyCrl(
        agentContext,
        certificate,
        dp.urls,
        issuerCertificate,
        verificationDate,
        options,
        parseOptions
      )

      if (!result.success) {
        // CRL fetch failed - track the error but don't fail immediately
        // Another DP might cover the same reasons
        fetchErrors.push(`URLs ${dp.urls.join(', ')}: ${result.error}`)

        // A downloaded-but-rejected CRL is an integrity failure
        if (result.reachable) integrityFailure = true

        continue
      }

      // Successfully fetched CRL - mark these reasons as covered
      coveredReasons |= dpReasonMask
      fetchedDPs.push(result.usedUrl)

      // Keep the verified CRL so we can look up the certificate using the same
      // (format-normalizing) matching logic as the single distribution point path.
      coveredCrls.push(result.crl)

      // Check if we've covered all required reasons
      if ((coveredReasons & requiredReasonsMask) === requiredReasonsMask) {
        break
      }
    }

    // Step 3: Check if the certificate is revoked in any CRL we DID collect. Presence on a scoped
    // CRL is a definitive revocation regardless of whether every required reason partition was
    // obtained, so this must be checked BEFORE concluding anything about coverage completeness -
    // otherwise an unreachable partition could mask a revocation we already have proof of.
    // Use the CRL's own findRevoked so serial number formats are normalized consistently with the
    // single distribution point path.
    let revokedEntry: X509CertificateRevocationListEntry | null = null
    for (const crl of coveredCrls) {
      revokedEntry = crl.findRevoked(certificate)
      if (revokedEntry) break
    }

    if (revokedEntry) {
      return {
        isValid: false,
        isRevoked: true,
        error: new X509Error(
          `Certificate '${certificate.subject}' has been revoked. ` +
            `Revocation date: ${revokedEntry.revocationDate.toISOString()}` +
            (revokedEntry.reason !== undefined ? `, reason: ${revokedEntry.reason}` : '')
        ),
        details: `Revoked on ${revokedEntry.revocationDate.toISOString()}`,
        method: 'crl',
      }
    }

    // Step 4: The certificate was not found revoked. We can only conclude it is NOT revoked if we
    // actually covered all required revocation reasons; otherwise the status is indeterminate.
    if ((coveredReasons & requiredReasonsMask) !== requiredReasonsMask) {
      const missingReasons = requiredReasonsMask & ~coveredReasons
      const coveredNames = X509RevocationService.reasonMaskToNames(coveredReasons)
      const requiredNames = X509RevocationService.reasonMaskToNames(requiredReasonsMask)
      const missingNames = X509RevocationService.reasonMaskToNames(missingReasons)

      // Build detailed error message
      let errorMsg =
        `Unable to cover all required revocation reasons. ` +
        `Covered: [${coveredNames.join(', ')}], ` +
        `Required: [${requiredNames.join(', ')}], ` +
        `Missing: [${missingNames.join(', ')}]. ` +
        `Certificate revocation status cannot be fully determined.`

      // Include unsupported DP info if any missing reasons could have been covered by them
      let unsupportedCoversMissing = false
      for (const unsupported of unsupportedDPs) {
        if (unsupported.reasons & missingReasons) {
          unsupportedCoversMissing = true
          const unsupportedReasons = X509RevocationService.reasonMaskToNames(unsupported.reasons & missingReasons)
          errorMsg += ` Unsupported CRL feature ${unsupported.feature} covers missing reasons: [${unsupportedReasons.join(', ')}].`
        }
      }

      if (fetchErrors.length > 0) {
        errorMsg += ` Fetch errors: ${fetchErrors.join('; ')}`
      }

      // Check if the missing reasons are covered by any DP (even if we couldn't fetch its CRL):
      // if not, it's a structural gap that can't be soft-failed.
      const reasonsPublishedByAnyDp = X509RevocationService.calculateAllReasonsInDPs(distributionPoints)
      const structuralGap = (missingReasons & ~reasonsPublishedByAnyDp) !== 0

      // The coverage gap is soft-failable only when it is purely caused by CRLs we could not reach;
      // an integrity failure, an unsupported feature, or a structural gap is never soft-failed.
      const availabilityOnly = !integrityFailure && !unsupportedCoversMissing && !structuralGap

      throw availabilityOnly ? new X509CrlUnavailableError(errorMsg) : new X509Error(errorMsg)
    }

    // Certificate not found in any CRL and all required reasons covered - it's valid
    return {
      isValid: true,
      isRevoked: false,
      details: `Certificate not found in CRLs from: ${fetchedDPs.join(', ')}`,
      method: 'crl',
    }
  }

  /**
   * Calculate bitmask of revocation reasons covered by a distribution point
   */
  private static calculateReasonMask(reasons: number[] | undefined): number {
    if (!reasons || reasons.length === 0) {
      // No reasons specified means this DP covers ALL reasons
      return ALL_REVOCATION_REASONS_MASK
    }

    // Convert array of reason codes to bitmask
    let mask = 0
    for (const reason of reasons) {
      if (reason >= 0 && reason <= 8) {
        mask |= 1 << reason
      }
    }
    return mask
  }

  /**
   * Calculate the union of all reasons present in distribution points
   * Used to determine the default required reasons (no point requiring reasons the issuer never published)
   */
  private static calculateAllReasonsInDPs(
    distributionPoints: Array<{ urls: string[]; reasons?: number[]; crlIssuer?: string }>
  ): number {
    let allReasons = 0
    for (const dp of distributionPoints) {
      allReasons |= X509RevocationService.calculateReasonMask(dp.reasons)
    }
    return allReasons
  }

  /**
   * Convert a bitmask of revocation reasons to human-readable names
   */
  private static reasonMaskToNames(mask: number): string[] {
    const names: string[] = []
    const reasonNames: Record<number, string> = {
      [X509RevocationReason.Unused]: 'unused',
      [X509RevocationReason.KeyCompromise]: 'keyCompromise',
      [X509RevocationReason.CACompromise]: 'cACompromise',
      [X509RevocationReason.AffiliationChanged]: 'affiliationChanged',
      [X509RevocationReason.Superseded]: 'superseded',
      [X509RevocationReason.CessationOfOperation]: 'cessationOfOperation',
      [X509RevocationReason.CertificateHold]: 'certificateHold',
      [X509RevocationReason.PrivilegeWithdrawn]: 'privilegeWithdrawn',
      [X509RevocationReason.AACompromise]: 'aACompromise',
    }

    for (let i = 0; i <= 8; i++) {
      if (mask & (1 << i)) {
        names.push(reasonNames[i] ?? `unknown(${i})`)
      }
    }

    return names
  }

  /**
   * Check revocation status using a single distribution point (typically a "full" DP)
   */
  private static async checkDistributionPoint(
    agentContext: AgentContext,
    certificate: X509Certificate,
    issuerCertificate: X509Certificate,
    distributionPoint: { urls: string[]; reasons?: number[] },
    verificationDate: Date,
    options: X509RevocationCheckOptionsWithDefaults,
    parseOptions: X509ParseOptions
  ): Promise<X509RevocationCheckResult> {
    const result = await X509RevocationService.fetchAndVerifyCrl(
      agentContext,
      certificate,
      distributionPoint.urls,
      issuerCertificate,
      verificationDate,
      options,
      parseOptions
    )

    if (!result.success) {
      const message =
        `Failed to fetch CRL from distribution point (URLs: ${distributionPoint.urls.join(', ')}). ` +
        `Error: ${result.error}`

      throw result.reachable ? new X509Error(message) : new X509CrlUnavailableError(message)
    }

    // Check if certificate is in the CRL
    const revokedEntry = result.crl.findRevoked(certificate)

    if (revokedEntry) {
      return {
        isValid: false,
        isRevoked: true,
        error: new X509Error(
          `Certificate '${certificate.subject}' has been revoked. ` +
            `Revocation date: ${revokedEntry.revocationDate.toISOString()}` +
            (revokedEntry.reason !== undefined ? `, reason: ${revokedEntry.reason}` : '')
        ),
        details: `Revoked on ${revokedEntry.revocationDate.toISOString()}`,
        method: 'crl',
      }
    }

    // Certificate not found in CRL - it's valid
    return {
      isValid: true,
      isRevoked: false,
      details: `Certificate not found in CRL from ${result.usedUrl}`,
      method: 'crl',
    }
  }

  /**
   * Determine whether a verified CRL can be used to authoritatively determine the revocation status
   * of `certificate`. Uses the CRL's own extensions (RFC 5280 §5.2.4 Delta CRL Indicator and §5.2.5
   * Issuing Distribution Point) to reject CRLs we cannot correctly interpret as a complete, direct
   * CRL covering this certificate. Returns a human-readable reason when the CRL must be rejected.
   */
  private static checkCrlApplicability(
    crl: VerifiedCrl,
    certificate: X509Certificate
  ): { usable: true } | { usable: false; reason: string } {
    // RFC 5280 §6.3.3: a CRL bearing a critical extension we do not recognize MUST NOT be used, as
    // that extension may change the CRL's meaning (e.g. its scope) in ways we cannot account for.
    const criticalExtensions = validateCriticalCrlExtensionIds(crl.criticalExtensionIds)
    if (!criticalExtensions.isValid) {
      return {
        usable: false,
        reason: criticalExtensions.error?.message ?? 'CRL contains unrecognized critical extensions',
      }
    }

    // A delta CRL only lists changes relative to a base CRL. We do not process delta CRLs, so a
    // certificate's absence from one is not proof it is unrevoked: treating it as a complete CRL
    // could let a certificate revoked on the base CRL appear valid.
    if (crl.deltaCrlIndicator !== undefined) {
      return { usable: false, reason: 'CRL is a delta CRL, which is not supported for revocation checking' }
    }

    const issuingDistributionPoint = crl.issuingDistributionPoint
    if (issuingDistributionPoint) {
      // An indirect CRL may revoke certificates from issuers other than the one that signed it (via
      // the per-entry certificateIssuer extension), so its entries cannot be reliably attributed to
      // this certificate's issuer. We do not process indirect CRLs.
      if (issuingDistributionPoint.indirectCRL) {
        return { usable: false, reason: 'CRL is an indirect CRL, which is not supported for revocation checking' }
      }

      // This CRL only covers attribute certificates, never the public-key certificate being checked.
      if (issuingDistributionPoint.onlyContainsAttributeCerts) {
        return { usable: false, reason: 'CRL only covers attribute certificates' }
      }

      // The CRL is scoped to a certificate category that excludes the certificate being checked, so
      // its (non-)presence says nothing about this certificate's revocation status.
      const isCertificateAuthority = certificate.isCertificateAuthority
      if (issuingDistributionPoint.onlyContainsUserCerts && isCertificateAuthority) {
        return {
          usable: false,
          reason: 'CRL only covers end-entity certificates but the certificate is a CA certificate',
        }
      }
      if (issuingDistributionPoint.onlyContainsCACerts && !isCertificateAuthority) {
        return {
          usable: false,
          reason: 'CRL only covers CA certificates but the certificate is an end-entity certificate',
        }
      }
    }

    return { usable: true }
  }

  /**
   * Fetch and verify a CRL from a list of mirror URLs
   * Tries each URL in order until one succeeds
   */
  private static async fetchAndVerifyCrl(
    agentContext: AgentContext,
    certificate: X509Certificate,
    urls: string[],
    issuerCertificate: X509Certificate,
    verificationDate: Date,
    options: X509RevocationCheckOptionsWithDefaults,
    parseOptions: X509ParseOptions
  ): Promise<
    { success: true; crl: VerifiedCrl; usedUrl: string } | { success: false; error: string; reachable: boolean }
  > {
    let lastError: string | undefined

    // Whether at least one URL produced a downloaded CRL
    let reachable = false

    const webCrypto = new CredoWebCrypto(agentContext)

    // Try each URL (these are mirrors) until one succeeds
    for (const url of urls) {
      const result = await X509RevocationService.fetchVerifyAndCacheCrl(
        agentContext,
        { url, issuerCertificate, verificationDate, options, useCache: true, parseOptions },
        webCrypto
      )

      if (result.success) {
        // A verified CRL is only authoritative for this certificate if it is a complete, direct CRL
        // whose scope covers the certificate. Otherwise its (non-)presence proves nothing about the
        // certificate's revocation status, so it must not be used.
        const applicability = X509RevocationService.checkCrlApplicability(result.crl, certificate)
        if (applicability.usable) return { success: true, crl: result.crl, usedUrl: url }

        // The CRL was downloaded and verified, but cannot be used for this certificate. Treat it as
        // reachable so the coverage gap is classified as an integrity (hard) failure rather than a
        // soft-failable availability failure - we did obtain a CRL, it is just not one we can use.
        lastError = `CRL from ${url} cannot be used: ${applicability.reason}`
        reachable = true
        continue
      }

      lastError = result.error
      if (result.reachable) reachable = true
    }

    // All URLs failed
    return {
      success: false,
      error: lastError ?? `All CRL URLs failed: ${urls.join(', ')}`,
      reachable,
    }
  }

  /**
   * Obtain a verified CRL for a URL, preferring the cached verified summary.
   *
   * A summary is only reused when the provided issuer certificate carries the same subject name and
   * public key the summary was verified against, its key usage (when present) permits cRLSign, and
   * the summary's validity window covers `verificationDate` — together these reproduce exactly the
   * issuer-dependent checks of {@link X509CertificateRevocationList.verify}, so a renewed or
   * cross-certified issuer certificate (same name and key) reuses the summary directly. A reusable
   * summary that is still fresh (`staleAt` in the future) is then trusted from the
   * (application-controlled) cache without any network I/O; a stale one is revalidated on the full
   * path, which reuses it without re-parsing when the freshly fetched bytes are unchanged.
   *
   * Anything else — a different key or subject name, a key usage without cRLSign, an out-of-window,
   * missing or malformed summary — falls through to the full fetch-parse-verify path, which
   * produces all failure results (an unreachable host is then an availability failure like any
   * other fetch, also when revalidating a stale summary). On success the full path overwrites the
   * summary with the new issuer binding.
   */
  private static async fetchVerifyAndCacheCrl(
    agentContext: AgentContext,
    fetchOptions: FetchCrlOptions,
    webCrypto: CredoWebCrypto
  ): Promise<FetchCrlResult> {
    const { url, verificationDate, useCache } = fetchOptions
    if (!useCache) return X509RevocationService.fetchParseVerifyAndCacheCrl(agentContext, fetchOptions, webCrypto)

    const isFresh = (summary: X509CrlSummary | undefined): summary is X509CrlSummary =>
      summary !== undefined && summary.staleAt > verificationDate.getTime()

    const summary = X509RevocationService.getReusableCrlSummary(
      await getCachedCrlSummary(agentContext, url),
      fetchOptions
    )
    if (isFresh(summary)) return { success: true, crl: new CrlSummaryVerifiedCrl(summary) }

    // Another check is downloading this CRL, so its result is used instead of a second download
    const downloadKey = `${url}|${fetchOptions.options.timeoutMs}|${fetchOptions.options.maxCrlSizeBytes}`
    const running = crlDownloadsInFlight.get(downloadKey)
    if (running) {
      const result = await running
      if (!result.success && !result.reachable) return result

      // The download was verified for another issuer certificate and date, so it goes through this check's gates
      const shared = X509RevocationService.getReusableCrlSummary(
        result.success ? result.summary : undefined,
        fetchOptions
      )
      if (isFresh(shared)) return { success: true, crl: new CrlSummaryVerifiedCrl(shared) }
    }

    const download = X509RevocationService.fetchParseVerifyAndCacheCrl(
      agentContext,
      { ...fetchOptions, staleSummary: summary },
      webCrypto
    )
    crlDownloadsInFlight.set(downloadKey, download)
    try {
      return await download
    } finally {
      if (crlDownloadsInFlight.get(downloadKey) === download) crlDownloadsInFlight.delete(downloadKey)
    }
  }

  /**
   * The summary of a verified CRL, when it can be reused for this issuer certificate and
   * verification date. It can be stale (`staleAt` has passed).
   */
  private static getReusableCrlSummary(
    summary: X509CrlSummary | null | undefined,
    { issuerCertificate, verificationDate }: FetchCrlOptions
  ): X509CrlSummary | undefined {
    const verificationTime = verificationDate.getTime()
    const issuerKeyUsage = issuerCertificate.keyUsage

    const isReusable =
      summary &&
      summary.issuerNameSha256 === computeIssuerNameSha256(issuerCertificate) &&
      summary.issuerPublicJwkThumbprint === computeIssuerPublicJwkThumbprint(issuerCertificate) &&
      // Mirror verify()'s cRLSign check: key usage, when present and non-empty, must include cRLSign
      !(issuerKeyUsage && issuerKeyUsage.length > 0 && !issuerKeyUsage.includes(X509KeyUsage.CrlSign)) &&
      // Mirror verify()'s validity window checks (isNotYetValid/isExpired use strict comparisons)
      verificationTime >= summary.thisUpdate &&
      (summary.nextUpdate === undefined || verificationTime <= summary.nextUpdate)

    return isReusable ? summary : undefined
  }

  /**
   * Download a single CRL, parse it, and verify it against the issuer. When `useCache` is enabled,
   * a successful verification also caches a derived summary so subsequent checks can skip the
   * download and the (potentially very expensive) parse via {@link fetchVerifyAndCacheCrl}.
   *
   * `staleSummary` is a cached summary that passed all reuse gates but whose `staleAt` has passed:
   * when the fetched bytes hash to its `crlSha256`, the parse and verification are skipped and the
   * summary is re-cached with a refreshed `staleAt`.
   */
  private static async fetchParseVerifyAndCacheCrl(
    agentContext: AgentContext,
    {
      url,
      issuerCertificate,
      verificationDate,
      options,
      useCache,
      staleSummary,
      parseOptions,
    }: FetchCrlOptions & { staleSummary?: X509CrlSummary },
    webCrypto: CredoWebCrypto
  ): Promise<FetchCrlResult> {
    // Whether the CRL bytes were downloaded successfully.
    let reachable = false

    const unavailablePeriodMs = options.crlUnavailableCacheExpirySeconds * 1000
    const failures = useCache ? await getCachedCrlDownloadFailures(agentContext, url, options) : null
    if (
      failures &&
      failures.count >= crlDownloadFailuresBeforeUnavailable &&
      Date.now() - failures.failedAt < unavailablePeriodMs
    ) {
      return { success: false, error: failures.error, reachable }
    }

    try {
      const crlData = await fetchCrl({
        url,
        timeoutMs: options.timeoutMs,
        maxSizeBytes: options.maxCrlSizeBytes,
        agentContext,
      })

      reachable = true
      if (failures) {
        await setCachedCrlDownloadFailures(agentContext, url, options, null, options.crlUnavailableCacheExpirySeconds)
      }

      const crlCacheExpirySeconds = options.crlCacheExpirySeconds
      const staleAt = verificationDate.getTime() + crlCacheExpirySeconds * 1000

      if (staleSummary && computeCrlSha256(crlData) === staleSummary.crlSha256) {
        // Unchanged bytes: the stale summary was verified against exactly these bytes, so only its
        // freshness deadline needs refreshing.
        const refreshed: X509CrlSummary = { ...staleSummary, staleAt }
        await setCachedCrlSummary(
          agentContext,
          url,
          refreshed,
          X509RevocationService.computeCacheTtlSeconds(staleSummary.nextUpdate, verificationDate, crlCacheExpirySeconds)
        )

        return { success: true, crl: new CrlSummaryVerifiedCrl(refreshed), summary: refreshed }
      }

      const crl = X509CertificateRevocationList.fromRaw(crlData, parseOptions)

      // Verify the CRL signature, issuer-name binding, and validity window against the issuer.
      const verifyResult = await crl.verify({ issuerCertificate, verificationDate }, webCrypto)
      if (!verifyResult.isValid) {
        return { success: false, error: verifyResult.error?.message ?? 'CRL verification failed', reachable }
      }

      let summary: X509CrlSummary | undefined
      if (useCache) {
        // The entry lives until the CRL's own `nextUpdate` so an expired CRL is never served from
        // the cache; freshness within that window is governed by the summary's `staleAt`.
        const ttlSeconds = X509RevocationService.computeCacheTtlSeconds(
          crl.nextUpdate?.getTime(),
          verificationDate,
          crlCacheExpirySeconds
        )

        // Cache the derived summary of every successfully verified CRL (fresh fetch or
        // re-verification against a different issuer certificate). Best-effort: a malformed CRL
        // (e.g. duplicate extensions) throws while deriving the summary; skip caching it so such
        // CRLs keep surfacing that error at applicability time.
        try {
          summary = buildCrlSummary(crl, issuerCertificate, staleAt)
          await setCachedCrlSummary(agentContext, url, summary, ttlSeconds)
        } catch {
          // the summary cache is an optimization only
        }
      }

      return { success: true, crl, summary }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (useCache && !reachable) {
        const count = (failures?.count ?? 0) + 1
        await setCachedCrlDownloadFailures(
          agentContext,
          url,
          options,
          { error: message, count, failedAt: Date.now() },
          // Kept for two periods, so the retry after the unavailable period still sees the count
          options.crlUnavailableCacheExpirySeconds * 2
        )
      }

      return { success: false, error: message, reachable }
    }
  }

  /**
   * Compute the cache TTL (in seconds) for a verified CRL summary: the full time until its
   * `nextUpdate` (freshness within that window is governed by the summary's `staleAt`). Returns 0
   * when the CRL is already at/after `nextUpdate` so it is not cached. A CRL without `nextUpdate`
   * gets the freshness period itself as TTL, so its entry expires instead of being revalidated.
   */
  private static computeCacheTtlSeconds(
    nextUpdate: number | undefined,
    verificationDate: Date,
    crlCacheExpirySeconds: number
  ): number {
    if (nextUpdate === undefined) return crlCacheExpirySeconds

    return Math.max(0, Math.floor((nextUpdate - verificationDate.getTime()) / 1000))
  }

  /**
   * Handles errors during revocation checking based on the configured mode
   */
  private static handleRevocationError(error: unknown, mode: X509RevocationCheckMode): X509RevocationCheckResult {
    const errorMessage = error instanceof Error ? error.message : String(error)

    if (mode === X509RevocationCheckMode.Disabled) {
      return {
        isValid: true,
        details: 'Revocation checking disabled',
      }
    }

    // SoftFail only tolerates an availability failure (the CRL could not be obtained)
    if (mode === X509RevocationCheckMode.SoftFail && error instanceof X509CrlUnavailableError) {
      return {
        isValid: true,
        details: `CRL could not be obtained but SoftFail mode allowed it: ${errorMessage}`,
      }
    }

    // Remaining cases result in validation failure
    return {
      isValid: false,
      error: new X509Error(`Required revocation check failed: ${errorMessage}`, {
        cause: error instanceof Error ? error : undefined,
      }),
    }
  }

  /**
   * Fetch a CRL from a URL and parse it into an {@link X509CertificateRevocationList}.
   *
   * When `issuerCertificate` is provided, the CRL's signature, issuer name, issuer `cRLSign` key
   * usage, and validity window are verified, and an error is thrown on failure. When omitted, the CRL
   * is returned unverified.
   *
   * Note: this is a raw fetch+parse helper. Unlike {@link checkCertificateRevocation}, it does not
   * apply revocation-scope/applicability checks (delta/indirect/IDP scope), so it will return a delta
   * or scoped CRL as-is for inspection.
   */
  public static async fetchCertificateRevocationList(
    agentContext: AgentContext,
    {
      url,
      issuerCertificate,
      timeoutMs,
      maxCrlSizeBytes,
      verificationDate = new Date(),
      parseOptions,
    }: X509FetchCertificateRevocationListOptions
  ): Promise<X509CertificateRevocationList> {
    const config = agentContext.dependencyManager.resolve(X509ModuleConfig)
    const effectiveParseOptions = parseOptions ?? config.parseOptions
    const options = {
      timeoutMs: timeoutMs ?? config.revocationCheck.timeoutMs,
      maxCrlSizeBytes: maxCrlSizeBytes ?? config.revocationCheck.maxCrlSizeBytes,
      crlCacheExpirySeconds: config.revocationCheck.crlCacheExpirySeconds,
    }

    // Without an issuer certificate we cannot verify the CRL; just fetch and parse it.
    if (!issuerCertificate) {
      const crlData = await fetchCrl({
        url,
        timeoutMs: options.timeoutMs,
        maxSizeBytes: options.maxCrlSizeBytes,
        agentContext,
      })
      return X509CertificateRevocationList.fromRaw(crlData, effectiveParseOptions)
    }

    const parsedIssuerCertificate =
      issuerCertificate instanceof X509Certificate
        ? issuerCertificate
        : X509CertificateCache.parseCertificate(agentContext, issuerCertificate, effectiveParseOptions)

    const result = await X509RevocationService.fetchParseVerifyAndCacheCrl(
      agentContext,
      {
        url,
        issuerCertificate: parsedIssuerCertificate,
        verificationDate,
        options: { ...options, crlUnavailableCacheExpirySeconds: 0 },
        // This is an explicit, one-off fetch; don't read from or populate the revocation cache.
        useCache: false,
        parseOptions: effectiveParseOptions,
      },
      new CredoWebCrypto(agentContext)
    )

    if (!result.success) {
      // Distinguish an availability failure (could not download) from an integrity failure
      // (downloaded but rejected), mirroring the revocation engine's classification.
      throw result.reachable
        ? new X509Error(`CRL from ${url} could not be verified: ${result.error}`)
        : new X509CrlUnavailableError(result.error)
    }

    // Without `staleSummary` (and with `useCache: false`) the full path always returns the freshly
    // parsed CRL, never a cached-summary view.
    return result.crl as X509CertificateRevocationList
  }
}
