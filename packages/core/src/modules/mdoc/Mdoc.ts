import {
  DeviceKey,
  DeviceKeyInfo,
  Holder,
  Issuer,
  IssuerSigned,
  KeyAuthorizations,
  SignatureAlgorithm,
} from '@owf/mdoc'
import type { AgentContext } from '../../agent'
import { TrustedIssuerContext } from '../../agent/TrustedIssuerContext'
import { getMdocContext } from '../../crypto/contexts/mdocContext'
import { type KnownJwaSignatureAlgorithm, PublicJwk } from '../kms'
import { isKnownJwaSignatureAlgorithm } from '../kms/jwk/jwa'
import { ClaimFormat } from '../vc/index'
import { X509Service } from '../x509'
import { X509ModuleConfig } from '../x509/X509ModuleConfig'
import { MdocError } from './MdocError'
import type { MdocNameSpaces, MdocSignOptions, MdocVerifyOptions } from './MdocOptions'
import { cacheVerifiedMdocStatusLists, type FetchedMdocStatusLists } from './mdocStatusListCache'
import { isMdocSupportedSignatureAlgorithm, mdocSupportedSignatureAlgorithms } from './mdocSupportedAlgs'
import {
  assertMdocStatusListChainsMatchIssuanceChain,
  assertMdocStatusSignerKeyPurpose,
  convertMdocTrustedCertificates,
  mdocTrustedCertificatesToRaw,
} from './mdocUtil'

/**
 * This class represents a IssuerSigned Mdoc Document,
 * which are the actual credentials being issued to holders.
 */
export class Mdoc {
  public get base64Url() {
    return this.issuerSigned.encodedForOid4Vci
  }

  #deviceKeyId?: string

  /**
   * The kms backend that holds the device key.
   */
  public deviceKmsBackend?: string

  public constructor(public issuerSigned: IssuerSigned) {}

  /**
   * claim format is convenience method added to all credential instances
   */
  public get claimFormat() {
    return ClaimFormat.MsoMdoc as const
  }

  /**
   * Encoded is convenience method added to all credential instances
   */
  public get encoded() {
    return this.issuerSigned.encodedForOid4Vci
  }

  /**
   * Get the device key to which the mdoc is bound
   */
  public get deviceKey(): PublicJwk {
    // The issuer chooses the COSE `kid`, so it must not select the key we sign with.
    const { kid: _kid, ...deviceKeyJwk } = this.issuerSigned.issuerAuth.mobileSecurityObject.deviceKeyInfo.deviceKey.jwk
    const publicJwk = PublicJwk.fromUnknown(deviceKeyJwk)

    if (this.#deviceKeyId) publicJwk.keyId = this.#deviceKeyId
    publicJwk.kmsBackend = this.deviceKmsBackend
    return publicJwk
  }

  public set deviceKeyId(keyId: string | undefined) {
    this.#deviceKeyId = keyId
  }

  public get deviceKeyId() {
    return this.#deviceKeyId
  }

  public static fromBase64Url(mdocBase64Url: string): Mdoc {
    const issuerSigned = IssuerSigned.fromEncodedForOid4Vci(mdocBase64Url)
    return new Mdoc(issuerSigned)
  }

  public get docType(): string {
    return this.issuerSigned.issuerAuth.mobileSecurityObject.docType
  }

  public get alg(): KnownJwaSignatureAlgorithm {
    const jwaAlg = this.issuerSigned.issuerAuth.jwaAlgorithm

    if (!jwaAlg) {
      throw new MdocError('The IssuerAuth does not have a valid signature algorithm in the header')
    }

    if (isKnownJwaSignatureAlgorithm(jwaAlg)) {
      return jwaAlg
    }

    throw new MdocError(`Cannot parse mdoc. The signature algorithm '${jwaAlg}' is not supported.`)
  }

  public get validityInfo() {
    const { signed, validFrom, validUntil } = this.issuerSigned.issuerAuth.mobileSecurityObject.validityInfo
    return {
      signed,
      validFrom,
      validUntil,
    }
  }

  public get issuerSignedCertificateChain() {
    return this.issuerSigned.issuerAuth.certificateChain
  }

  public get signingCertificate() {
    return this.issuerSigned.issuerAuth.certificate
  }

  public get issuerSignedNamespaces(): MdocNameSpaces {
    if (!this.issuerSigned.issuerNamespaces?.issuerNamespaces) return {}

    return Object.fromEntries(
      Array.from(this.issuerSigned.issuerNamespaces.issuerNamespaces.entries()).map(([namespace, value]) => [
        namespace,
        Object.fromEntries(Array.from(value.values()).map((v) => [v.elementIdentifier, v.elementValue])),
      ])
    )
  }

  public static async sign(agentContext: AgentContext, options: MdocSignOptions) {
    const { docType, validityInfo, namespaces, holderKey, issuerCertificate, keyAuthorizations } = options
    const issuerKey = Array.isArray(issuerCertificate) ? issuerCertificate[0].publicJwk : issuerCertificate.publicJwk
    const mdocContext = getMdocContext(agentContext, { keys: [issuerKey] })

    const issuer = new Issuer(docType, mdocContext)

    for (const [namespace, namespaceRecord] of Object.entries(namespaces)) {
      issuer.addIssuerNamespace(namespace, namespaceRecord)
    }

    const alg = issuerKey.supportedSignatureAlgorithms.find(isMdocSupportedSignatureAlgorithm)
    if (!alg) {
      throw new MdocError(
        `Unable to create sign mdoc. No supported signature algorithm found to sign mdoc for jwk with key ${
          issuerKey.jwkTypeHumanDescription
        }. Key supports algs ${issuerKey.supportedSignatureAlgorithms.join(
          ', '
        )}. mdoc supports algs ${mdocSupportedSignatureAlgorithms.join(', ')}`
      )
    }

    const now = new Date()
    const issuerSigned = await issuer.sign({
      digestAlgorithm: 'SHA-256',
      validityInfo: {
        ...validityInfo,
        signed: validityInfo.signed ?? now,
        validFrom: validityInfo.validFrom ?? now,
      },
      algorithm: SignatureAlgorithm[alg],
      certificates: Array.isArray(issuerCertificate)
        ? issuerCertificate.map((c) => c.rawCertificate)
        : [issuerCertificate.rawCertificate],
      deviceKeyInfo: DeviceKeyInfo.create({
        deviceKey: DeviceKey.fromJwk(holderKey.toJson()),
        keyAuthorizations: keyAuthorizations
          ? KeyAuthorizations.create({
              namespaces: keyAuthorizations.namespaces,
              dataElements: keyAuthorizations.dataElements
                ? new Map(Object.entries(keyAuthorizations.dataElements))
                : undefined,
            })
          : undefined,
      }),
      // Without a key id, so the IssuerAuth has no `kid` header. The mdoc context finds the KMS key in `keys`.
      signingKey: issuerKey.toJson({ includeKid: false }),
      status: options.statusInfo
        ? {
            statusList: {
              idx: options.statusInfo.index,
              uri: options.statusInfo.uri,
              certificate: options.statusInfo.certificate?.rawCertificate,
            },
          }
        : undefined,
    })

    return new Mdoc(issuerSigned)
  }

  public async verify(
    agentContext: AgentContext,
    options?: MdocVerifyOptions
  ): Promise<{ isValid: true } | { isValid: false; error: string }> {
    const x509ModuleConfig = agentContext.dependencyManager.resolve(X509ModuleConfig)
    const certificateChain = this.issuerSigned.issuerAuth.certificateChain.map((certificate) =>
      X509Service.parseCertificate(agentContext, { encodedCertificate: certificate })
    )

    let trustedCertificates = options?.trustedCertificates
    if (!trustedCertificates) {
      const trustedIssuers = await TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, {
        verification: { type: 'credential', credential: this },
        signer: {
          certificateChain,
          method: 'x509',
        },
      })

      trustedCertificates =
        trustedIssuers?.trustedIssuers ??
        (await x509ModuleConfig.getTrustedCertificatesForVerification?.(agentContext, {
          verification: {
            type: 'credential',
            credential: this,
          },
          certificateChain,
        })) ??
        x509ModuleConfig.trustedCertificates
    }

    if (!trustedCertificates) {
      throw new MdocError('No trusted certificates found. Cannot verify mdoc.')
    }

    const fetchedStatusLists: FetchedMdocStatusLists = new Map()
    const mdocContext = getMdocContext(agentContext, {
      now: options?.now,
      fetchedStatusLists,
    })

    try {
      const convertedTrustedCertificates = convertMdocTrustedCertificates(agentContext, trustedCertificates)

      const { trustedIssuanceChain, trustedStatusListChain, trustedIdentifierListChain, statusList, identifierList } =
        await Holder.verifyIssuerSigned(
          {
            trustedCertificates: mdocTrustedCertificatesToRaw(convertedTrustedCertificates),
            issuerSigned: this.issuerSigned,
            disableCertificateChainValidation: false,
            disableStatusValidation: false,
            now: options?.now,
            skewSeconds: agentContext.config.validitySkewSeconds,
          },
          mdocContext
        )

      // Only undefined without chain validation, which is never disabled here.
      if (!trustedIssuanceChain) {
        throw new MdocError('Unable to determine a trusted issuance chain')
      }

      const issuanceChain = trustedIssuanceChain.map((c) =>
        X509Service.parseCertificate(agentContext, { encodedCertificate: c })
      )

      // The mdoc x5chain is leaf-first and does not include the trust anchor. The validated chain returned by
      // the library is leaf-first with the resolved trust anchor appended, so the mdoc chain must equal its leaf-end prefix.
      const certificateChainMatchesIssuanceChain =
        certificateChain.length <= issuanceChain.length &&
        certificateChain.every((cert, i) => cert.equal(issuanceChain[i]))
      if (!certificateChainMatchesIssuanceChain) {
        throw new MdocError('Certificate chain does not match the trusted issuance chain')
      }

      assertMdocStatusListChainsMatchIssuanceChain(agentContext, convertedTrustedCertificates, {
        trustedIssuanceChain,
        trustedStatusListChain,
        trustedIdentifierListChain,
      })
      assertMdocStatusSignerKeyPurpose(agentContext, {
        trustedIssuanceChain,
        trustedStatusListChain,
        trustedIdentifierListChain,
      })

      await cacheVerifiedMdocStatusLists(agentContext, fetchedStatusLists, this.issuerSigned.issuerAuth, {
        statusList,
        trustedStatusListChain,
        identifierList,
      })

      return { isValid: true }
    } catch (error) {
      return { isValid: false, error: error.message }
    }
  }
}
