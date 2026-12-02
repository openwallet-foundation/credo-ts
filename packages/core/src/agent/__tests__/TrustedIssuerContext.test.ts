import { getAgentConfig, getAgentContext } from '../../../tests/helpers'
import { simpleX509 } from '../../modules/sd-jwt-vc/__tests__/sdjwtvc.fixtures'
import { X509Certificate } from '../../modules/x509/X509Certificate'
import { TrustedIssuerContext } from '../TrustedIssuerContext'

const agentContext = getAgentContext({ agentConfig: getAgentConfig('TrustedIssuerContext') })

const issuerDid = 'did:key:z6MkpGR4gs4Rc3Zph4vj8wRnjnAxgAPSxcR8MAVKutWspQzc'
const didContext = {
  signer: { method: 'did', didUrl: `${issuerDid}#key-1` },
  verification: { type: 'test' },
} as const

describe('TrustedIssuerContext', () => {
  afterEach(() => {
    agentContext.config.setTrustedIssuersForVerification(undefined)
    agentContext.config.setTrustedIssuers(undefined)
  })

  describe('getTrustedIssuersForVerification', () => {
    test('returns the trusted issuers of the callback', async () => {
      agentContext.config.setTrustedIssuersForVerification(async () => ({
        trustedIssuers: [{ method: 'did', issuance: issuerDid }],
      }))

      await expect(TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, didContext)).resolves.toEqual({
        trustedIssuers: [{ method: 'did', issuance: issuerDid }],
      })
    })

    test('falls back to the trusted issuers of the agent config with the method of the signer', async () => {
      agentContext.config.setTrustedIssuers([
        { method: 'did', issuance: issuerDid },
        { method: 'x509', issuance: [simpleX509.trustedCertificate] },
      ])
      agentContext.config.setTrustedIssuersForVerification(async () => undefined)

      await expect(TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, didContext)).resolves.toEqual({
        trustedIssuers: [{ method: 'did', issuance: issuerDid }],
      })
    })

    test('does not fall back to the trusted issuers of the agent config when the callback returns a result', async () => {
      agentContext.config.setTrustedIssuers([{ method: 'did', issuance: issuerDid }])
      agentContext.config.setTrustedIssuersForVerification(async () => ({ trustedIssuers: [] }))

      await expect(TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, didContext)).resolves.toEqual({
        trustedIssuers: [],
      })
    })

    test('returns undefined when the trusted issuers of the agent config have none with the method of the signer', async () => {
      agentContext.config.setTrustedIssuers([{ method: 'x509', issuance: [simpleX509.trustedCertificate] }])

      await expect(
        TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, didContext)
      ).resolves.toBeUndefined()
    })

    test('parses the certificates of the agent config once', async () => {
      agentContext.config.setTrustedIssuers([{ method: 'x509', issuance: [simpleX509.trustedCertificate] }])
      const x509Context = {
        signer: { method: 'x509' as const, certificateChain: [] as X509Certificate[] },
        verification: { type: 'test' as const },
      }

      const first = await TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, x509Context)
      const second = await TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, x509Context)

      expect(first?.trustedIssuers[0].issuance[0]).toBeInstanceOf(X509Certificate)
      expect(second?.trustedIssuers[0].issuance[0]).toBe(first?.trustedIssuers[0].issuance[0])
    })

    test('returns undefined when nothing is configured', async () => {
      await expect(
        TrustedIssuerContext.getTrustedIssuersForVerification(agentContext, didContext)
      ).resolves.toBeUndefined()
    })
  })
})
