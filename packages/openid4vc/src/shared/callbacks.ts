import {
  AgentContext,
  CredoError,
  type EncodedX509Certificate,
  Hasher,
  JsonEncoder,
  JweService,
  JwsService,
  type JwsSignerWithJwk,
  JwtPayload,
  Kms,
  parseX5c,
  TrustedIssuerContext,
  TypedArrayEncoder,
  type X509Certificate,
  X509ModuleConfig,
  X509Service,
  type X509VerificationContext,
  type X509VerificationTrustedCertificates,
} from '@credo-ts/core'
import type {
  CallbackContext,
  ClientAuthenticationCallback,
  DecryptJweCallback,
  EncryptJweCallback,
  Jwk,
  SignJwtCallback,
  VerifyJwtCallback,
} from '@openid4vc/oauth2'
import { clientAuthenticationDynamic, decodeJwtHeader } from '@openid4vc/oauth2'
import type {
  OpenId4VcIssuanceSessionRecord,
  OpenId4VcIssuerRecordWithOptionalClientSecrets,
} from '../openid4vc-issuer/repository'
import { OpenId4VcIssuerRepository } from '../openid4vc-issuer/repository/OpenId4VcIssuerRepository'
import type { OpenId4VcVerificationTypes } from './OpenId4VcTrustedIssuersVerificationTypes'

import {
  type CredoJwtSigner,
  getPublicJwkFromDid,
  supportedResponseEncryptionContentAlgorithms,
  supportedResponseEncryptionKeyAgreementAlgorithms,
} from './utils'

/**
 * Normalizes a jwt `typ` header value so it can be compared to the type without the `application/` prefix.
 * Media types are case-insensitive, and RFC 7515 allows omitting the `application/` prefix in `typ`.
 */
function normalizeJwtTyp(typ?: string) {
  const lowerCaseTyp = typ?.toLowerCase()
  return lowerCaseTyp?.startsWith('application/') ? lowerCaseTyp.slice('application/'.length) : lowerCaseTyp
}

/**
 * Maps the `typ` header of a jwt verified by oid4vc-ts to the trust verification context.
 *
 * Two shapes are returned, as the deprecated x509 callback only carries the issuance session id.
 * Returns `undefined` for jwts that are not bound to a trusted issuer (proofs, dpop, access tokens, ...),
 * for which only the signature is verified.
 */
function getOid4vcJwtVerificationContext(options: {
  /** normalized with {@link normalizeJwtTyp} */
  typ?: string
  compact: string
  payload: Record<string, unknown>
  issuanceSession?: OpenId4VcIssuanceSessionRecord
  isAuthorizationRequestJwt?: boolean
}):
  | { verification: OpenId4VcVerificationTypes; legacyVerification: X509VerificationContext['verification'] }
  | undefined {
  const { typ, compact, issuanceSession, isAuthorizationRequestJwt } = options
  const payload = JwtPayload.fromJson(options.payload)

  // oauth2 secured authorization request (JAR)
  if (typ === 'oauth-authz-req+jwt' || isAuthorizationRequestJwt) {
    const authorizationRequest = { jwt: compact, payload }
    return {
      verification: { type: 'oauth2SecuredAuthorizationRequest', authorizationRequest },
      legacyVerification: { type: 'oauth2SecuredAuthorizationRequest', authorizationRequest },
    }
  }

  // OID4VCI key attestation
  if ((typ === 'keyattestation+jwt' || typ === 'key-attestation+jwt') && issuanceSession) {
    const keyAttestation = { jwt: compact, payload }
    return {
      verification: {
        type: 'openId4VciKeyAttestation',
        openId4VcIssuanceSessionRecord: issuanceSession,
        keyAttestation,
      },
      legacyVerification: {
        type: 'openId4VciKeyAttestation',
        openId4VcIssuanceSessionId: issuanceSession.id,
        keyAttestation,
      },
    }
  }

  // OID4VCI credential issuer metadata
  if (typ === 'openidvci-issuer-metadata+jwt') {
    const credentialIssuerMetadata = { jwt: compact, payload }
    return {
      verification: { type: 'openId4VciCredentialIssuerMetadata', credentialIssuerMetadata },
      legacyVerification: { type: 'openId4VciCredentialIssuerMetadata', credentialIssuerMetadata },
    }
  }

  // OAuth2 client attestation
  if (typ === 'oauth-client-attestation+jwt' && issuanceSession) {
    const clientAttestation = { jwt: compact, payload }
    return {
      verification: {
        type: 'oauth2ClientAttestation',
        openId4VcIssuanceSessionRecord: issuanceSession,
        clientAttestation,
      },
      legacyVerification: {
        type: 'oauth2ClientAttestation',
        openId4VcIssuanceSessionId: issuanceSession.id,
        clientAttestation,
      },
    }
  }

  return undefined
}

export function getOid4vcJwtVerifyCallback(
  agentContext: AgentContext,
  options?: {
    trustedCertificates?: Array<EncodedX509Certificate | X509Certificate> | X509VerificationTrustedCertificates[]

    issuanceSession?: OpenId4VcIssuanceSessionRecord

    /**
     * Whether this verification callback should assume a JAR authorization is verified
     * Starting from OID4VP draft 24 the JAR must use oauth-authz-req+jwt header typ
     * but for backwards compatiblity we need to also handle the case where the header typ is different
     * @default false
     */
    isAuthorizationRequestJwt?: boolean
  }
): VerifyJwtCallback {
  const jwsService = agentContext.dependencyManager.resolve(JwsService)

  return async (signer, { compact, header, payload }) => {
    let trustedCertificates = options?.trustedCertificates
    const typ = normalizeJwtTyp(header.typ)

    // Wallet attestations, key attestations and signed issuer metadata signed with a bare `jwk` can't be checked
    // against the trusted issuers (there is no `jwk` variant of `VerificationSigner`/`TrustedIssuer`), so anyone
    // could sign their own. This is checked regardless of the issuance session, so it applies to every endpoint.
    if (signer.method === 'jwk') {
      if (typ === 'oauth-client-attestation+jwt') {
        throw new CredoError(
          `Wallet attestations signed with a 'jwk' header are not supported. Use 'x5c' or 'did' to sign the wallet attestation.`
        )
      }

      if (typ === 'keyattestation+jwt' || typ === 'key-attestation+jwt') {
        throw new CredoError(
          `Key attestations signed with a 'jwk' header are not supported. Use 'x5c' or 'did' to sign the key attestation.`
        )
      }

      if (typ === 'openidvci-issuer-metadata+jwt') {
        throw new CredoError(
          `Credential issuer metadata signed with a 'jwk' header is not supported. Use 'x5c' or 'did' to sign the credential issuer metadata.`
        )
      }
    }

    const verificationContext = getOid4vcJwtVerificationContext({
      typ,
      compact,
      payload,
      issuanceSession: options?.issuanceSession,
      isAuthorizationRequestJwt: options?.isAuthorizationRequestJwt,
    })

    // Parsed once, for both resolving the trusted certificates and the key of the signer
    const certificateChain = signer.method === 'x5c' ? parseX5c(agentContext, signer.x5c) : undefined

    if (verificationContext) {
      if (certificateChain && !trustedCertificates) {
        const x509Config = agentContext.dependencyManager.resolve(X509ModuleConfig)

        // NOTE: we can't use `ensureTrustedSigner` here (unlike the did branch below), as `JwsService`
        // already validates the certificate chain, and falls back to the globally configured trusted
        // certificates when nothing is resolved here.
        trustedCertificates =
          (
            await TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, {
              signer: { method: 'x509', certificateChain },
              verification: verificationContext.verification,
            })
          )?.trustedIssuers ??
          (await x509Config.getTrustedCertificatesForVerification?.(agentContext, {
            certificateChain,
            verification: verificationContext.legacyVerification,
          }))
      } else if (signer.method === 'did') {
        // Consistent with did signed credentials, this allows the did when no trusted issuers are
        // returned, and throws when the signer did is not in the returned list.
        await TrustedIssuerContext.ensureTrustedSigner(agentContext, {
          signer: { method: 'did', didUrl: signer.didUrl },
          verification: verificationContext.verification,
        })
      }

      // NOTE: other jwts signed with a bare `jwk` are not checked against a trust list, as there is no
      // `jwk` variant of `VerificationSigner`/`TrustedIssuer`. Wallet and key attestations and signed issuer
      // metadata are rejected above.
    }

    const alg = signer.alg as Kms.KnownJwaSignatureAlgorithm
    if (!Object.values(Kms.KnownJwaSignatureAlgorithms).includes(alg)) {
      throw new CredoError(`Unsupported jwa signatre algorithm '${alg}'`)
    }

    let jwsSigner: JwsSignerWithJwk | undefined

    if (signer.method === 'did') {
      const didPublicJwk = await getPublicJwkFromDid(agentContext, signer.didUrl)
      jwsSigner = {
        method: 'did',
        didUrl: signer.didUrl,
        jwk: didPublicJwk,
      }
    } else if (signer.method === 'jwk') {
      jwsSigner = {
        method: 'jwk',
        jwk: Kms.PublicJwk.fromUnknown(signer.publicJwk),
      }
    } else if (signer.method === 'x5c' && certificateChain) {
      jwsSigner = {
        method: 'x5c',
        x5c: signer.x5c,
        jwk: certificateChain[0].publicJwk,
      }
    }

    if (!jwsSigner) {
      throw new CredoError(`Unable to verify jws with unsupported jws signer method '${signer.method}'`)
    }

    const { isValid, jwsSigners } = await jwsService.verifyJws(agentContext, {
      jws: compact,
      trustedCertificates,
      jwsSigner,
    })

    if (!isValid) {
      return { verified: false, signerJwk: undefined }
    }

    const signerJwk = jwsSigners[0].jwk.toJson() as Jwk
    return { verified: true, signerJwk }
  }
}

export function getOid4vcEncryptJweCallback(agentContext: AgentContext): EncryptJweCallback {
  return async (jweEncryptor, compact) => {
    if (jweEncryptor.method !== 'jwk') {
      throw new CredoError(
        `Jwt encryption method '${jweEncryptor.method}' is not supported for jwt signer. Only 'jwk' is supported.`
      )
    }

    // TODO: we should probably add a key id or ference to the jweEncryptor/jwsSigner in
    // oid4vc-ts so we can keep a reference to the key
    const jwk = Kms.PublicJwk.fromUnknown(jweEncryptor.publicJwk)
    if (!jwk.hasKeyId) {
      throw new CredoError('Expected kid to be defined on the JWK')
    }

    if (
      !supportedResponseEncryptionKeyAgreementAlgorithms.includes(
        jweEncryptor.alg as (typeof supportedResponseEncryptionKeyAgreementAlgorithms)[number]
      )
    ) {
      throw new CredoError(
        `Only ${supportedResponseEncryptionKeyAgreementAlgorithms.map((alg) => `'${alg}'`).join(', ')} are supported as 'alg' value for response encryption`
      )
    }

    if (
      !supportedResponseEncryptionContentAlgorithms.includes(
        jweEncryptor.enc as (typeof supportedResponseEncryptionContentAlgorithms)[number]
      )
    ) {
      throw new CredoError(
        `Only ${supportedResponseEncryptionContentAlgorithms.map((alg) => `'${alg}'`).join(', ')} are supported as 'enc' value for response encryption`
      )
    }
    const enc = jweEncryptor.enc as (typeof supportedResponseEncryptionContentAlgorithms)[number]

    const jweService = agentContext.dependencyManager.resolve(JweService)
    const compactJwe = await jweService.encryptJweCompact(agentContext, {
      keyAgreement: { algorithm: 'ECDH-ES', recipient: { publicJwk: jwk } },
      enc,
      apu: jweEncryptor.apu ? TypedArrayEncoder.fromBase64Url(jweEncryptor.apu) : undefined,
      apv: jweEncryptor.apv ? TypedArrayEncoder.fromBase64Url(jweEncryptor.apv) : undefined,
      protectedHeaderOptions: { kid: jweEncryptor.publicJwk.kid },
      data: TypedArrayEncoder.fromUtf8String(compact),
    })

    return { encryptionJwk: jweEncryptor.publicJwk, jwe: compactJwe }
  }
}

/**
 * @param decryptionKeys the KMS key for each published `kid` that decrypts. Another `kid` is used as the KMS key id.
 */
export function getOid4vcDecryptJweCallback(
  agentContext: AgentContext,
  decryptionKeys: Record<string, Kms.KmsKeyReference> = {}
): DecryptJweCallback {
  return async (jwe, options) => {
    // TODO: use custom header zod schema to limit which algorithms can be used
    const { header } = decodeJwtHeader({ jwt: jwe })

    // The header kid is chosen by the sender, so only decrypt with the key the caller bound to the session or request
    const decryptionJwk = options?.jwk
    let kid = decryptionJwk?.kid
    if (!decryptionJwk || !kid) {
      agentContext.config.logger.error('Unable to decrypt JWE. No jwk with kid was provided to decrypt with')
      return {
        decrypted: false,
        encryptionJwk: options?.jwk,
        payload: undefined,
        header,
      }
    }

    const kmsKey = decryptionKeys[kid]
    if (kmsKey) kid = kmsKey.keyId

    // Previously we used the fingerprint as the kid for JARM
    // We try to parse it as fingerprint if it starts with z (base58 encoding)
    // It's not 100%
    if (!kmsKey && kid.startsWith('z')) {
      try {
        const publicJwk = Kms.PublicJwk.fromFingerprint(kid)
        if (publicJwk) kid = publicJwk.legacyKeyId
      } catch {
        // no-op
      }
    }

    if (header.alg !== 'ECDH-ES') {
      throw new CredoError("Only 'ECDH-ES' is supported as 'alg' value for JARM response decryption")
    }

    if (header.enc !== 'A256GCM' && header.enc !== 'A128GCM' && header.enc !== 'A128CBC-HS256') {
      throw new CredoError(
        "Only 'A256GCM', 'A128GCM', and 'A128CBC-HS256' is supported as 'enc' value for JARM response decryption"
      )
    }

    let decryptedPayload: string

    try {
      const jweService = agentContext.dependencyManager.resolve(JweService)
      const recipientKey = Kms.PublicJwk.fromUnknown({ ...decryptionJwk, kid })
      recipientKey.kmsBackend = kmsKey?.kmsBackend
      const decrypted = await jweService.decryptJwe(agentContext, { jwe, recipientKey })

      decryptedPayload = TypedArrayEncoder.toUtf8String(decrypted.data)
    } catch (error) {
      agentContext.config.logger.warn('Error decrypting JWE', {
        error,
      })
      return {
        decrypted: false,
        encryptionJwk: options?.jwk,
        payload: undefined,
        header,
      }
    }

    return {
      decrypted: true,
      // The key that was decrypted with, without reading it from the kms again
      decryptionJwk,
      payload: decryptedPayload,
      header,
    }
  }
}

export function getOid4vcJwtSignCallback(agentContext: AgentContext): SignJwtCallback {
  const jwsService = agentContext.dependencyManager.resolve(JwsService)

  return async (signer, { payload, header }) => {
    if (signer.method === 'custom' || signer.method === 'federation') {
      throw new CredoError(`Jwt signer method 'custom' and 'federation' are not supported for jwt signer.`)
    }
    // The signer is the object Credo created, which carries the backend (see `CredoJwtSigner`)
    const { kmsBackend } = signer as CredoJwtSigner

    if (signer.method === 'x5c') {
      const leafCertificate = X509Service.getLeafCertificate(agentContext, { certificateChain: signer.x5c })

      const jws = await jwsService.createJwsCompact(agentContext, {
        protectedHeaderOptions: { ...header, alg: signer.alg as Kms.KnownJwaSignatureAlgorithm, jwk: undefined },
        payload: JwtPayload.fromJson(payload),
        key: { keyId: signer.kid ?? leafCertificate.publicJwk.keyId, kmsBackend },
      })

      return { jwt: jws, signerJwk: leafCertificate.publicJwk.toJson() as Jwk }
    }

    // TOOD: createJwsCompact should return the Jwk, so we don't have to reoslve it here
    const publicJwk =
      signer.method === 'did'
        ? await getPublicJwkFromDid(agentContext, signer.didUrl)
        : Kms.PublicJwk.fromUnknown(signer.publicJwk)
    // A `kid` on the signer is the kms key id, which the jwk in the header doesn't include
    const signingKey = signer.kid ? Kms.PublicJwk.fromUnknown({ ...publicJwk.toJson(), kid: signer.kid }) : publicJwk
    signingKey.kmsBackend = kmsBackend ?? publicJwk.kmsBackend

    // shortcut: oauth2 puts the signer jwk in the access token header, Credo replaces it with the `kid` of the signer
    // `publicJwk`, as in the JWKS. Remove once identity-common sets the `kid` itself.
    const isAccessToken = header.typ === 'at+jwt'

    // The KMS checks the alg against the key
    const jwt = await jwsService.createJwsCompact(agentContext, {
      protectedHeaderOptions: {
        ...header,
        // A `kid` on the jwk would be the KMS key id
        jwk: header.jwk && !isAccessToken ? publicJwk.toJson({ includeKid: false }) : undefined,
        kid: isAccessToken ? publicJwk.keyId : header.kid,
        alg: signer.alg as Kms.KnownJwaSignatureAlgorithm,
      },
      payload: JsonEncoder.toUint8Array(payload),
      key: signingKey,
    })

    return { jwt, signerJwk: publicJwk.toJson() as Jwk }
  }
}

export function getOid4vcCallbacks(
  agentContext: AgentContext,
  options?: {
    trustedCertificates?: Array<EncodedX509Certificate | X509Certificate>
    isVerifyOpenId4VpAuthorizationRequest?: boolean
    issuanceSession?: OpenId4VcIssuanceSessionRecord
    /**
     * The KMS key for each published `kid` that decrypts. Signers carry their own key id and backend.
     */
    decryptionKeys?: Record<string, Kms.KmsKeyReference>
  }
) {
  const kms = agentContext.resolve(Kms.KeyManagementApi)

  return {
    hash: (data, alg) => Hasher.hash(data, alg.toLowerCase()),
    generateRandom: (length) => kms.randomBytes({ length }),
    signJwt: getOid4vcJwtSignCallback(agentContext),
    clientAuthentication: () => {
      throw new CredoError('Did not expect client authentication to be called.')
    },
    verifyJwt: getOid4vcJwtVerifyCallback(agentContext, {
      trustedCertificates: options?.trustedCertificates,
      isAuthorizationRequestJwt: options?.isVerifyOpenId4VpAuthorizationRequest,
      issuanceSession: options?.issuanceSession,
    }),
    fetch: (url, init) => agentContext.config.fetch(url, init),
    encryptJwe: getOid4vcEncryptJweCallback(agentContext),
    decryptJwe: getOid4vcDecryptJweCallback(agentContext, options?.decryptionKeys),
    getX509CertificateMetadata: (certificate: string) => {
      const leafCertificate = X509Service.getLeafCertificate(agentContext, { certificateChain: [certificate] })
      return {
        sanDnsNames: leafCertificate.sanDnsNames,
        sanUriNames: leafCertificate.sanUriNames,
      }
    },
  } satisfies Partial<CallbackContext>
}

/**
 * Allows us to authenticate when making requests to an external
 * authorization server
 */
export function dynamicOid4vciClientAuthentication(
  agentContext: AgentContext,
  issuerRecord: OpenId4VcIssuerRecordWithOptionalClientSecrets
): ClientAuthenticationCallback {
  return async (callbackOptions) => {
    const isAuthorizationServer = (config: { issuer: string }) =>
      config.issuer === callbackOptions.authorizationServerMetadata.issuer
    const authorizationServer = issuerRecord.authorizationServerConfigs?.find(isAuthorizationServer)

    if (!authorizationServer) {
      // No client authentication if authorization server is not configured
      agentContext.config.logger.debug(
        `Unknown authorization server '${callbackOptions.authorizationServerMetadata.issuer}' for issuer '${issuerRecord.issuerId}' for request to '${callbackOptions.url}'`
      )
      return
    }

    if (!authorizationServer.clientAuthentication) {
      throw new CredoError(
        `Unable to authenticate to authorization server '${authorizationServer.issuer}' for issuer '${issuerRecord.issuerId}' for request to '${callbackOptions.url}'. Make sure to configure a 'clientId' and 'clientSecret' for the authorization server on the issuer record.`
      )
    }

    const { clientAuthentication } = authorizationServer
    // An issuer record from the request context cache has no client secret, so it is read from storage
    const clientSecret =
      clientAuthentication.clientSecret ??
      (
        await agentContext.resolve(OpenId4VcIssuerRepository).getByIssuerId(agentContext, issuerRecord.issuerId)
      ).authorizationServerConfigs?.find(isAuthorizationServer)?.clientAuthentication?.clientSecret

    if (!clientSecret) {
      throw new CredoError(
        `Unable to authenticate to authorization server '${authorizationServer.issuer}' for issuer '${issuerRecord.issuerId}' for request to '${callbackOptions.url}'. No 'clientSecret' is stored for the authorization server on the issuer record.`
      )
    }

    return clientAuthenticationDynamic({ clientId: clientAuthentication.clientId, clientSecret })(callbackOptions)
  }
}
