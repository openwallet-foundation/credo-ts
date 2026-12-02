import { CoseKey, type HpkeSuiteId, type MdocContext } from '@owf/mdoc'
import { AgentContext } from '../../agent'
import { CredoWebCrypto } from '../../crypto'
import { CredoError } from '../../error'
import { KeyManagementApi, type KmsJwkPublicEcdh, type KnownJwaHpkeAlgorithm, PublicJwk } from '../../modules/kms'
import { type FetchedMdocStatusLists, fetchMdocStatusList } from '../../modules/mdoc/mdocStatusListCache'
import { mdocRawToTrustedCertificate } from '../../modules/mdoc/mdocUtil'
import { fetchStatusListResponse } from '../../modules/token-status-list/fetchStatusListResponse'
import { X509Service } from '../../modules/x509/X509Service'
import { getMac0Context } from './mac0Context'
import { getKmsKeyForCoseKey, getSign1Context } from './sign1Context'

/**
 * HPKE suites the mdoc library can request, mapped to the JOSE-HPKE style algorithm identifiers the
 * KMS uses. ISO 18013-7 Annex C only uses the first entry.
 */
const hpkeSuiteToJwaAlgorithm = {
  'dhkem-p256-hkdf-sha256/hkdf-sha256/aes-128-gcm': 'HPKE-0',
  'dhkem-p256-hkdf-sha256/hkdf-sha256/aes-256-gcm': 'HPKE-7',
  'dhkem-x25519-hkdf-sha256/hkdf-sha256/aes-128-gcm': 'HPKE-3',
} as const satisfies Record<HpkeSuiteId, KnownJwaHpkeAlgorithm>

function jwaAlgorithmForHpkeSuite(suite: HpkeSuiteId) {
  const algorithm = hpkeSuiteToJwaAlgorithm[suite]
  if (!algorithm) throw new CredoError(`Unsupported HPKE suite '${suite}'`)

  return algorithm
}

/**
 * @param keys the keys the context signs or decrypts with, from `PublicJwk.fromKmsKey`, found by their public key.
 */
export const getMdocContext = (
  agentContext: AgentContext,
  {
    now,
    keys = [],
    fetchedStatusLists,
  }: { now?: Date; keys?: PublicJwk[]; fetchedStatusLists?: FetchedMdocStatusLists } = {}
): MdocContext => {
  const crypto = new CredoWebCrypto(agentContext)
  const kms = agentContext.resolve(KeyManagementApi)

  return {
    // Only used for the status and identifier lists that an mdoc references
    fetch: (url, init, context) => {
      const fetch = () => fetchStatusListResponse(agentContext, url, init)

      // The library fetches lists by their uri string
      return typeof url === 'string'
        ? fetchMdocStatusList(agentContext, url, context, fetch, fetchedStatusLists)
        : fetch()
    },
    crypto: {
      digest: async (input) => {
        const { bytes, digestAlgorithm } = input

        return new Uint8Array(
          crypto.digest(
            digestAlgorithm,
            // NOTE:  extra Uint8Array wrapping is needed here, somehow if we use `bytes.buffer` directly
            // it's not working. Maybe due to Uint8array length
            new Uint8Array(bytes).buffer
          )
        )
      },
      random: (length) => {
        return crypto.getRandomValues(new Uint8Array(length))
      },
      hdkf: async () => {
        // Only invoked for mdoc device MAC authentication (ISO/IEC 18013-5), which Credo does not
        // implement (device signature authentication only). Guarded because the callback contract
        // takes the raw device private key, which is incompatible with a non-exportable, KMS-held key.
        //
        // TODO: implement via a KMS key-agreement operation (ECDH-ES derive-to-secret or KMS-native
        // EMacKey/HMAC) so the key never leaves the KMS — see `keyDeriveEcdhEs` in the askar backend.
        // No new transport needed: the reader ephemeral key is already in the SessionTranscript; the
        // outstanding work is that KMS primitive plus a device-auth mode option on MdocDeviceResponseOptions.
        throw new CredoError(
          'mdoc device MAC authentication is not supported. Only device signature authentication is currently implemented.'
        )
      },
      hpke: {
        suites: Object.keys(hpkeSuiteToJwaAlgorithm) as HpkeSuiteId[],
        seal: async (input) => {
          const { encrypted, encapsulatedKey } = await kms.encrypt({
            key: {
              keyAgreement: {
                algorithm: jwaAlgorithmForHpkeSuite(input.suite),
                externalPublicJwk: PublicJwk.fromUnknown(input.recipientPublicKey.jwk).toJson() as KmsJwkPublicEcdh,
                info: input.info,
              },
            },
            encryption: { algorithm: 'HPKE', aad: input.aad },
            data: input.plaintext,
          })

          if (!encapsulatedKey) {
            throw new CredoError('Key management service did not return an encapsulated key for HPKE seal')
          }

          return { enc: encapsulatedKey, ciphertext: encrypted }
        },
        open: async (input) => {
          const { keyId, kmsBackend } = getKmsKeyForCoseKey(keys, input.recipientKey)

          const { data } = await kms.decrypt({
            backend: kmsBackend,
            key: {
              keyAgreement: {
                algorithm: jwaAlgorithmForHpkeSuite(input.suite),
                keyId,
                encapsulatedKey: input.enc,
                info: input.info,
              },
            },
            decryption: { algorithm: 'HPKE', aad: input.aad },
            encrypted: input.ciphertext,
          })

          return data
        },
      },
    },

    cose: {
      mac0: getMac0Context(agentContext, keys),
      sign1: getSign1Context(agentContext, keys),
    },

    x509: {
      getSubjectNameField: (input) => {
        const x509Certificate = X509Service.parseCertificate(agentContext, { encodedCertificate: input.certificate })
        return x509Certificate.getSubjectNameField(input.field)
      },
      getPublicKey: async (input) => {
        const certificate = X509Service.parseCertificate(agentContext, { encodedCertificate: input.certificate })
        return CoseKey.fromJwk(certificate.publicJwk.toJson())
      },
      verifyCertificateChain: async (input) => {
        const validatedChain = await X509Service.validateCertificateChain(agentContext, {
          certificateChain: input.x5chain,
          trustedCertificates: input.trustedCertificates.map(mdocRawToTrustedCertificate),
          verificationDate: input.now ?? now,
        })

        // X509Service.validateCertificateChain returns the chain root-first. The mdoc context contract
        // requires the chain to be leaf-first with the trust anchor (root) as the last entry, so reverse here.
        return {
          chain: validatedChain.map((cert) => cert.rawCertificate).reverse(),
        }
      },
      getCertificateData: async (input) => {
        const x509Certificate = X509Service.parseCertificate(agentContext, { encodedCertificate: input.certificate })
        return {
          ...x509Certificate.data,
          thumbprint: await x509Certificate.getThumbprintInHex(agentContext),
        }
      },
    },
  } satisfies MdocContext
}
