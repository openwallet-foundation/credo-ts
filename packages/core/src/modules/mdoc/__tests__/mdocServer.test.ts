import { Buffer } from 'node:buffer'
import { RegisteredCwtHeaderClaimKey } from '@owf/cose'
import { MediaTypes, StatusType } from '@owf/token-status-list'
import nock from 'nock'
import { getAgentConfig, getAgentContext } from '../../../../tests'
import { KeyManagementApi, KnownJwaSignatureAlgorithms, P256PublicJwk, PublicJwk } from '../../kms'
import { TokenStatusListApi, TokenStatusListModuleConfig } from '../../token-status-list'
import { X509ExtendedKeyUsage, X509KeyUsage } from '../../x509/X509Certificate'
import { X509ModuleConfig } from '../../x509/X509ModuleConfig'
import { X509Service } from '../../x509/X509Service'
import type { X509CertificateExtensionsOptions } from '../../x509/X509ServiceOptions'
import { Mdoc } from '../Mdoc'
import { MdocDeviceResponse } from '../MdocDeviceResponse'
import { assertMdocStatusSignerKeyPurpose } from '../mdocUtil'
import { MdocRecord } from '../repository'
import { sprindFunkeTestVectorBase64Url, sprindFunkeX509TrustedCertificate } from './mdoc.fixtures'

const agentConfig = getAgentConfig('mdoc')
const agentContext = getAgentContext({
  registerInstances: [
    [X509ModuleConfig, new X509ModuleConfig()],
    [TokenStatusListModuleConfig, new TokenStatusListModuleConfig()],
  ],
  agentConfig,
})

const getNextMonth = () => {
  const now = new Date()
  let nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  if (now.getMonth() === 11) {
    nextMonth = new Date(now.getFullYear() + 1, 0, 1)
  }
  return nextMonth
}

const kms = agentContext.resolve(KeyManagementApi)
const tokenStatusList = agentContext.resolve(TokenStatusListApi)

const holderKey = await kms.createKey({
  type: {
    kty: 'EC',
    crv: 'P-256',
  },
})
const issuerKey = await kms.createKey({
  type: {
    kty: 'EC',
    crv: 'P-256',
  },
})

const currentDate = new Date()
currentDate.setDate(currentDate.getDate() - 1)
const nextDay = new Date(currentDate)
nextDay.setDate(currentDate.getDate() + 2)

const certificate = await X509Service.createCertificate(agentContext, {
  authorityKey: PublicJwk.fromPublicJwk(issuerKey.publicJwk),
  validity: {
    notBefore: currentDate,
    notAfter: nextDay,
  },
  issuer: 'C=DE',
})

certificate.keyId = issuerKey.keyId

describe('mdoc service test', () => {
  test('can get issuer-auth protected-header alg', async () => {
    const mdoc = Mdoc.fromBase64Url(sprindFunkeTestVectorBase64Url)
    expect(mdoc.alg).toBe('ES256')
  })

  test('can get doctype', async () => {
    const mdoc = Mdoc.fromBase64Url(sprindFunkeTestVectorBase64Url)
    expect(mdoc.docType).toBe('eu.europa.ec.eudi.pid.1')
  })

  test('can get device key', async () => {
    const mdoc = Mdoc.fromBase64Url(sprindFunkeTestVectorBase64Url)
    const deviceKey = mdoc.deviceKey
    expect(deviceKey?.is(P256PublicJwk)).toBe(true)
    expect(deviceKey?.fingerprint).toBe('zDnaeq8nbXthvXNTYAzxdyvdWXgm5ev5xLEUtjZpfj1YtQ5g2')
  })

  test('ignores the kid of the device key in the mso', async () => {
    const otherKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const signedMdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk({ ...holderKey.publicJwk, kid: otherKey.keyId }),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validUntil: nextDay },
    })

    const mdoc = Mdoc.fromBase64Url(signedMdoc.base64Url)
    expect(mdoc.issuerSigned.issuerAuth.mobileSecurityObject.deviceKeyInfo.deviceKey.jwk.kid).toEqual(otherKey.keyId)
    expect(mdoc.deviceKeyId).toBeUndefined()
    expect(mdoc.deviceKey.hasKeyId).toBe(false)
    expect(() => MdocRecord.fromMdoc(mdoc)).toThrow("Set 'deviceKeyId' on the mdoc")
    await expect(
      MdocDeviceResponse.createDeviceResponse(agentContext, {
        mdocs: [mdoc],
        documentRequests: [{ docType: mdoc.docType, nameSpaces: { hello: { world: true } } }],
        sessionTranscriptOptions: {
          type: 'openId4VpDraft18',
          mdocGeneratedNonce: 'something',
          verifierGeneratedNonce: 'something-else',
          clientId: 'something',
          responseUri: 'something',
        },
      })
    ).rejects.toThrow("Set 'deviceKeyId' on the mdoc")

    // A record stored before kmsKeyId existed still uses the legacy key id
    const recordWithoutKmsKeyId = new MdocRecord({ credentialInstances: [{ issuerSignedBase64Url: mdoc.base64Url }] })
    expect(recordWithoutKmsKeyId.firstCredential.deviceKeyId).toEqual(mdoc.deviceKey.legacyKeyId)

    mdoc.deviceKeyId = holderKey.keyId
    expect(mdoc.deviceKey.keyId).toEqual(holderKey.keyId)
    expect(MdocRecord.fromMdoc(mdoc).credentialInstances[0].kmsKeyId).toEqual(holderKey.keyId)
  })

  test('signs the IssuerAuth and DeviceSignature with the KMS key and backend, without a kid header', async () => {
    const issuerCertificate = certificate.clone()
    issuerCertificate.keyId = issuerKey.keyId
    issuerCertificate.kmsBackend = issuerKey.backend
    const sign = vi.spyOn(kms, 'sign')

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromKmsKey(holderKey),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate,
      validityInfo: { validUntil: nextDay },
    })
    expect(sign).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyId: issuerKey.keyId, backend: issuerKey.backend })
    )
    const { issuerAuth } = Mdoc.fromBase64Url(mdoc.base64Url).issuerSigned
    expect(issuerAuth.unprotectedHeaders.headers.get(RegisteredCwtHeaderClaimKey.X5Chain)).toBeDefined()
    expect(issuerAuth.unprotectedHeaders.headers.get(RegisteredCwtHeaderClaimKey.KeyId)).toBeUndefined()

    mdoc.deviceKeyId = holderKey.keyId
    mdoc.deviceKmsBackend = holderKey.backend

    const deviceResponse = await MdocDeviceResponse.createDeviceResponse(agentContext, {
      mdocs: [mdoc],
      documentRequests: [{ docType: 'org.iso.18013.5.1.mDL', nameSpaces: { hello: { world: false } } }],
      sessionTranscriptOptions: {
        type: 'openId4VpDraft18',
        mdocGeneratedNonce: 'something',
        verifierGeneratedNonce: 'something-else',
        clientId: 'something',
        responseUri: 'something',
      },
    })
    expect(sign).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyId: holderKey.keyId, backend: holderKey.backend })
    )
    const [document] = MdocDeviceResponse.fromBase64Url(deviceResponse.encoded).deviceResponse.documents ?? []
    const { deviceSignature } = document.deviceSigned.deviceAuth
    if (!deviceSignature) throw new Error('Expected a device signature')
    expect(deviceSignature.unprotectedHeaders.headers.get(RegisteredCwtHeaderClaimKey.KeyId)).toBeUndefined()

    sign.mockRestore()
  })

  test('can create and verify mdoc', async () => {
    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: {
        hello: {
          world: 'world',
          nicer: 'dicer',
        },
      },
      issuerCertificate: certificate,
      validityInfo: {
        validUntil: nextDay,
      },
    })

    expect(mdoc.alg).toBe('ES256')
    expect(mdoc.docType).toBe('org.iso.18013.5.1.mDL')
    expect(mdoc.issuerSignedNamespaces).toStrictEqual({
      hello: {
        world: 'world',
        nicer: 'dicer',
      },
    })

    const { isValid } = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64')] }],
    })
    expect(isValid).toBeTruthy()
  })

  test('applies the configured validitySkewSeconds when verifying the mdoc validity', async () => {
    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validFrom: new Date(Date.now() + 60_000), validUntil: nextDay },
    })
    const verifyOptions = { trustedCertificates: [{ issuance: [certificate.toString('base64')] }] }

    expect((await mdoc.verify(agentContext, verifyOptions)).isValid).toBe(false)

    const skew = vi.spyOn(agentContext.config, 'validitySkewSeconds', 'get').mockReturnValue(120)
    expect((await mdoc.verify(agentContext, verifyOptions)).isValid).toBe(true)
    skew.mockRestore()
  })

  test('can create and verify mdoc with status', async () => {
    const statusListUri = 'https://example.org/token-status-list/8'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: {
        method: 'x5c',
        x5c: [certificate],
      },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: {
        statusListLength: 10,
        bitsPerStatus: 1,
      },
      statusListUri,
      // ISO 18013-5 12.3.6.3 requires the status list token to have an expiration time
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    const { statusList: updatedStatusList } = await tokenStatusList.updateTokenStatusList({
      format: 'cwt',
      status: { status: StatusType.Valid, index: 1 },
      token: statusList as Uint8Array,
      signer: {
        method: 'x5c',
        x5c: [certificate],
      },
      alg: KnownJwaSignatureAlgorithms.ES256,
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/8')
      .reply(200, Buffer.from(updatedStatusList), { 'Content-Type': MediaTypes.StatusListCwt })

    const currentDate = new Date()
    currentDate.setDate(currentDate.getDate() - 1)
    const nextDay = new Date(currentDate)
    nextDay.setDate(currentDate.getDate() + 2)

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: {
        hello: {
          world: 'world',
          nicer: 'dicer',
        },
      },
      issuerCertificate: certificate,
      validityInfo: {
        validUntil: nextDay,
      },
      statusInfo: { index: 1, uri: statusListUri },
    })

    expect(mdoc.alg).toBe('ES256')
    expect(mdoc.docType).toBe('org.iso.18013.5.1.mDL')
    expect(mdoc.issuerSignedNamespaces).toStrictEqual({
      hello: {
        world: 'world',
        nicer: 'dicer',
      },
    })

    const x = await mdoc.verify(agentContext, {
      trustedIssuers: [
        { method: 'x509', issuance: [certificate.toString('base64')], status: [certificate.toString('base64')] },
      ],
    })

    expect(x.isValid).toBeTruthy()
  })

  test('can create and verify mdoc with legacy certificate format', async () => {
    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: {
        hello: {
          world: 'world',
          nicer: 'dicer',
        },
      },
      issuerCertificate: certificate,
      validityInfo: {
        validUntil: nextDay,
      },
    })

    expect(mdoc.alg).toBe('ES256')
    expect(mdoc.docType).toBe('org.iso.18013.5.1.mDL')
    expect(mdoc.issuerSignedNamespaces).toStrictEqual({
      hello: {
        world: 'world',
        nicer: 'dicer',
      },
    })

    const { isValid } = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64')] }],
    })
    expect(isValid).toBeTruthy()
  })

  test('throws error when mdoc is invalid (missing C= in cert)', async () => {
    const holderKey = await kms.createKey({
      type: {
        kty: 'EC',
        crv: 'P-256',
      },
    })
    const issuerKey = await kms.createKey({
      type: {
        kty: 'EC',
        crv: 'P-256',
      },
    })

    const currentDate = new Date()
    currentDate.setDate(currentDate.getDate() - 1)
    const nextDay = new Date(currentDate)
    nextDay.setDate(currentDate.getDate() + 2)

    const certificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuerKey.publicJwk),
      validity: {
        notBefore: currentDate,
        notAfter: nextDay,
      },
      issuer: { commonName: 'hello' },
    })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      validityInfo: { validUntil: getNextMonth() },
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: {
        hello: {
          world: 'world',
          nicer: 'dicer',
        },
      },
      issuerCertificate: certificate,
    })
    mdoc.deviceKeyId = holderKey.keyId

    expect(mdoc.alg).toBe('ES256')
    expect(mdoc.docType).toBe('org.iso.18013.5.1.mDL')
    expect(mdoc.issuerSignedNamespaces).toStrictEqual({
      hello: {
        world: 'world',
        nicer: 'dicer',
      },
    })

    const verifyResult = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64')] }],
    })
    expect(verifyResult).toEqual({
      error: "Country name (C) must be present in the issuer certificate's subject distinguished name",
      isValid: false,
    })

    const deviceResponse = await MdocDeviceResponse.createDeviceResponseWithPresentationDefinition(agentContext, {
      mdocs: [mdoc],
      presentationDefinition: {
        id: 'something',
        input_descriptors: [
          {
            id: 'org.iso.18013.5.1.mDL',
            format: {
              mso_mdoc: {
                alg: ['EdDSA', 'ES256'],
              },
            },
            constraints: {
              limit_disclosure: 'required',
              fields: [
                {
                  path: ["$['hello']['world']"],
                  intent_to_retain: false,
                },
              ],
            },
          },
        ],
      },
      sessionTranscriptOptions: {
        type: 'openId4VpDraft18',
        mdocGeneratedNonce: 'something',
        verifierGeneratedNonce: 'something-else',
        clientId: 'something',
        responseUri: 'something',
      },
    })

    const dr = MdocDeviceResponse.fromBase64Url(deviceResponse.encoded)
    await expect(
      dr.verify(agentContext, {
        sessionTranscriptOptions: {
          type: 'openId4VpDraft18',
          mdocGeneratedNonce: 'something',
          verifierGeneratedNonce: 'something-else',
          clientId: 'something',
          responseUri: 'something',
        },
        trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('pem')] }],
      })
    ).rejects.toThrow('Mdoc with doctype org.iso.18013.5.1.mDL is not valid')
  })

  test('can decode claims from namespaces', async () => {
    const mdoc = Mdoc.fromBase64Url(sprindFunkeTestVectorBase64Url)
    const namespaces = mdoc.issuerSignedNamespaces
    expect(Object.entries(namespaces)).toHaveLength(1)

    expect(namespaces).toBeDefined()
    const eudiPidNamespace = namespaces['eu.europa.ec.eudi.pid.1']
    expect(eudiPidNamespace).toBeDefined()
    expect(eudiPidNamespace).toStrictEqual({
      resident_country: 'DE',
      age_over_12: true,
      family_name_birth: 'GABLER',
      given_name: 'ERIKA',
      age_birth_year: 1984,
      age_over_18: true,
      age_over_21: true,
      resident_city: 'KÖLN',
      family_name: 'MUSTERMANN',
      birth_place: 'BERLIN',
      expiry_date: new Date('2024-08-26T14:49:42.124Z'),
      issuing_country: 'DE',
      age_over_65: false,
      issuance_date: new Date('2024-08-12T14:49:42.124Z'),
      resident_street: 'HEIDESTRASSE 17',
      age_over_16: true,
      resident_postal_code: '51147',
      birth_date: '1984-01-26',
      issuing_authority: 'DE',
      age_over_14: true,
      age_in_years: 40,
      nationality: new Map([
        ['value', 'DE'],
        ['countryName', 'Germany'],
      ]),
    })
  })

  test('verify succeeds when status list is signed with the same certificate as the issuance certificate', async () => {
    const statusListUri = 'https://example.org/token-status-list/same-cert'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [certificate] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/same-cert')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [
        { method: 'x509', issuance: [certificate.toString('base64')], status: [certificate.toString('base64')] },
      ],
    })

    expect(result.isValid).toBe(true)
  })

  test('verify succeeds when status list is signed with a different certificate than the issuance certificate and dedicated status certificates are configured', async () => {
    const issuerKey2 = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate2 = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuerKey2.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE',
    })
    certificate2.keyId = issuerKey2.keyId

    const statusListUri = 'https://example.org/token-status-list/different-cert'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [certificate2] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/different-cert')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [
        { method: 'x509', issuance: [certificate.toString('base64')], status: [certificate2.toString('base64')] },
      ],
    })

    expect(result.isValid).toBe(true)
  })

  test('verify fails when status list is signed with a different certificate than the issuance certificate and no dedicated status certificates are configured', async () => {
    const issuerKey2 = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const certificate2 = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuerKey2.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE',
    })
    certificate2.keyId = issuerKey2.keyId

    const statusListUri = 'https://example.org/token-status-list/different-cert-no-status'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [certificate2] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/different-cert-no-status')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64'), certificate2.toString('base64')] }],
    })

    expect(result).toEqual({
      isValid: false,
      error:
        'Trusted status list chain does not match the trusted issuance chain, and no trusted status certificates were provided for the trusted issuance certificate',
    })
  })

  test('verify fails when an empty status certificates array is configured', async () => {
    const statusListUri = 'https://example.org/token-status-list/empty-status-config'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [certificate] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/empty-status-config')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64')], status: [] }],
    })

    expect(result.isValid).toBe(false)
  })

  test('verify succeeds when status list is signed with the same certificate as the issuance certificate and no dedicated status certificates are configured', async () => {
    const statusListUri = 'https://example.org/token-status-list/same-cert-no-status-config'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [certificate] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/same-cert-no-status-config')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: certificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64')] }],
    })

    expect(result.isValid).toBe(true)
  })

  test('verify succeeds when the trusted certificate is the root CA of the issuance chain', async () => {
    const rootKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const leafKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })

    const rootCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(rootKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=Root',
      extensions: { basicConstraints: { ca: true } },
    })
    rootCertificate.keyId = rootKey.keyId

    const leafCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(rootKey.publicJwk),
      subjectPublicKey: PublicJwk.fromPublicJwk(leafKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=Root',
      subject: 'C=DE,CN=Leaf',
    })
    leafCertificate.keyId = leafKey.keyId

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: leafCertificate,
      validityInfo: { validUntil: nextDay },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [rootCertificate.toString('base64')] }],
    })

    expect(result.isValid).toBe(true)
  })

  test('verify succeeds when trusted root CA is shared between the issuance and status list chains', async () => {
    const rootKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const leafKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })

    const rootCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(rootKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=Root',
      extensions: { basicConstraints: { ca: true } },
    })
    rootCertificate.keyId = rootKey.keyId

    const leafCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(rootKey.publicJwk),
      subjectPublicKey: PublicJwk.fromPublicJwk(leafKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=Root',
      subject: 'C=DE,CN=Leaf',
    })
    leafCertificate.keyId = leafKey.keyId

    const statusListUri = 'https://example.org/token-status-list/root-same'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [leafCertificate] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/root-same')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: leafCertificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [rootCertificate.toString('base64')] }],
    })

    expect(result.isValid).toBe(true)
  })

  test('verify succeeds when issuance and status list chains are anchored to different trusted root CAs', async () => {
    const issuanceRootKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const issuanceLeafKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const statusRootKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const statusLeafKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })

    const issuanceRootCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuanceRootKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=IssuanceRoot',
      extensions: { basicConstraints: { ca: true } },
    })
    issuanceRootCertificate.keyId = issuanceRootKey.keyId

    const issuanceLeafCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuanceRootKey.publicJwk),
      subjectPublicKey: PublicJwk.fromPublicJwk(issuanceLeafKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=IssuanceRoot',
      subject: 'C=DE,CN=IssuanceLeaf',
    })
    issuanceLeafCertificate.keyId = issuanceLeafKey.keyId

    const statusRootCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(statusRootKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=StatusRoot',
      extensions: { basicConstraints: { ca: true } },
    })
    statusRootCertificate.keyId = statusRootKey.keyId

    const statusLeafCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(statusRootKey.publicJwk),
      subjectPublicKey: PublicJwk.fromPublicJwk(statusLeafKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=StatusRoot',
      subject: 'C=DE,CN=StatusLeaf',
    })
    statusLeafCertificate.keyId = statusLeafKey.keyId

    const statusListUri = 'https://example.org/token-status-list/root-different'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [statusLeafCertificate] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/root-different')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: issuanceLeafCertificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [
        {
          method: 'x509',
          issuance: [issuanceRootCertificate.toString('base64')],
          status: [statusRootCertificate.toString('base64')],
        },
      ],
    })

    expect(result.isValid).toBe(true)
  })

  test('verify fails when status list chain is anchored to a different root CA than the issuance chain and no dedicated status certificates are configured', async () => {
    const issuanceRootKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const issuanceLeafKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const statusRootKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
    const statusLeafKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })

    const issuanceRootCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuanceRootKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=IssuanceRoot',
      extensions: { basicConstraints: { ca: true } },
    })
    issuanceRootCertificate.keyId = issuanceRootKey.keyId

    const issuanceLeafCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(issuanceRootKey.publicJwk),
      subjectPublicKey: PublicJwk.fromPublicJwk(issuanceLeafKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=IssuanceRoot',
      subject: 'C=DE,CN=IssuanceLeaf',
    })
    issuanceLeafCertificate.keyId = issuanceLeafKey.keyId

    const statusRootCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(statusRootKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=StatusRoot',
      extensions: { basicConstraints: { ca: true } },
    })
    statusRootCertificate.keyId = statusRootKey.keyId

    const statusLeafCertificate = await X509Service.createCertificate(agentContext, {
      authorityKey: PublicJwk.fromPublicJwk(statusRootKey.publicJwk),
      subjectPublicKey: PublicJwk.fromPublicJwk(statusLeafKey.publicJwk),
      validity: { notBefore: currentDate, notAfter: nextDay },
      issuer: 'C=DE,CN=StatusRoot',
      subject: 'C=DE,CN=StatusLeaf',
    })
    statusLeafCertificate.keyId = statusLeafKey.keyId

    const statusListUri = 'https://example.org/token-status-list/root-different-no-status'
    const { statusList } = await tokenStatusList.createTokenStatusList({
      format: 'cwt',
      signer: { method: 'x5c', x5c: [statusLeafCertificate] },
      alg: KnownJwaSignatureAlgorithms.ES256,
      statusList: { statusListLength: 10, bitsPerStatus: 1 },
      statusListUri,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    nock('https://example.org')
      .persist()
      .get('/token-status-list/root-different-no-status')
      .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

    const mdoc = await Mdoc.sign(agentContext, {
      docType: 'org.iso.18013.5.1.mDL',
      holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
      namespaces: { hello: { world: 'world' } },
      issuerCertificate: issuanceLeafCertificate,
      validityInfo: { validUntil: nextDay },
      statusInfo: { index: 1, uri: statusListUri },
    })

    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [
        {
          method: 'x509',
          issuance: [issuanceRootCertificate.toString('base64'), statusRootCertificate.toString('base64')],
        },
      ],
    })

    expect(result).toEqual({
      isValid: false,
      error:
        'Trusted status list chain does not match the trusted issuance chain, and no trusted status certificates were provided for the trusted issuance certificate',
    })
  })

  describe('with the status signing key purpose required', () => {
    const signMdocWithStatusListSigner = async (statusCertificate: typeof certificate, path: string) => {
      const statusListUri = `https://example.org/token-status-list/${path}`
      const { statusList } = await tokenStatusList.createTokenStatusList({
        format: 'cwt',
        signer: { method: 'x5c', x5c: [statusCertificate] },
        alg: KnownJwaSignatureAlgorithms.ES256,
        statusList: { statusListLength: 10, bitsPerStatus: 1 },
        statusListUri,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      })

      nock('https://example.org')
        .persist()
        .get(`/token-status-list/${path}`)
        .reply(200, Buffer.from(statusList as Uint8Array), { 'Content-Type': MediaTypes.StatusListCwt })

      return Mdoc.sign(agentContext, {
        docType: 'org.iso.18013.5.1.mDL',
        holderKey: PublicJwk.fromPublicJwk(holderKey.publicJwk),
        namespaces: { hello: { world: 'world' } },
        issuerCertificate: certificate,
        validityInfo: { validUntil: nextDay },
        statusInfo: { index: 1, uri: statusListUri },
      })
    }

    const createStatusCertificate = async (extensions?: X509CertificateExtensionsOptions) => {
      const statusKey = await kms.createKey({ type: { kty: 'EC', crv: 'P-256' } })
      const statusCertificate = await X509Service.createCertificate(agentContext, {
        authorityKey: PublicJwk.fromPublicJwk(statusKey.publicJwk),
        validity: { notBefore: currentDate, notAfter: nextDay },
        issuer: 'C=DE',
        extensions,
      })
      statusCertificate.keyId = statusKey.keyId
      return statusCertificate
    }

    beforeEach(() => {
      agentContext.dependencyManager.registerInstance(
        TokenStatusListModuleConfig,
        new TokenStatusListModuleConfig({ requireStatusSigningKeyPurpose: true })
      )
    })

    afterEach(() => {
      agentContext.dependencyManager.registerInstance(TokenStatusListModuleConfig, new TokenStatusListModuleConfig())
    })

    test('verify succeeds when the status list signer has the extended key usage', async () => {
      const statusCertificate = await createStatusCertificate({
        extendedKeyUsage: { usages: [X509ExtendedKeyUsage.OauthStatusSigning] },
      })
      const mdoc = await signMdocWithStatusListSigner(statusCertificate, 'key-purpose-allowed')

      const result = await mdoc.verify(agentContext, {
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [certificate.toString('base64')],
            status: [statusCertificate.toString('base64')],
          },
        ],
      })

      expect(result.isValid).toBe(true)
    })

    test('verify fails when the status list signer does not have the extended key usage', async () => {
      const statusCertificate = await createStatusCertificate()
      const mdoc = await signMdocWithStatusListSigner(statusCertificate, 'key-purpose-rejected')

      const result = await mdoc.verify(agentContext, {
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [certificate.toString('base64')],
            status: [statusCertificate.toString('base64')],
          },
        ],
      })

      expect(result).toEqual({
        isValid: false,
        error:
          "The status list signer certificate does not have the required key purpose. Certificate 'C=DE' does not have the required extended key usages: OauthStatusSigning (1.3.6.1.5.5.7.3.45)",
      })
    })

    test('verify fails when the key usage of the status list signer excludes signing', async () => {
      const statusCertificate = await createStatusCertificate({
        extendedKeyUsage: { usages: [X509ExtendedKeyUsage.OauthStatusSigning] },
        keyUsage: { usages: [X509KeyUsage.KeyEncipherment] },
      })
      const mdoc = await signMdocWithStatusListSigner(statusCertificate, 'key-purpose-key-usage')

      const result = await mdoc.verify(agentContext, {
        trustedIssuers: [
          {
            method: 'x509',
            issuance: [certificate.toString('base64')],
            status: [statusCertificate.toString('base64')],
          },
        ],
      })

      expect(result).toEqual({
        isValid: false,
        error:
          "The status list signer certificate does not have the required key purpose. Certificate 'C=DE' does not have the required key usages: DigitalSignature",
      })
    })

    test('the identifier list signer needs the extended key usage', async () => {
      const withoutKeyPurpose = await createStatusCertificate()
      const withKeyPurpose = await createStatusCertificate({
        extendedKeyUsage: { usages: [X509ExtendedKeyUsage.OauthStatusSigning] },
      })

      const assertIdentifierListSigner = (signer: typeof certificate) =>
        assertMdocStatusSignerKeyPurpose(agentContext, {
          trustedIssuanceChain: [certificate.rawCertificate],
          trustedIdentifierListChain: [signer.rawCertificate],
        })

      expect(() => assertIdentifierListSigner(withoutKeyPurpose)).toThrow(
        "The identifier list signer certificate does not have the required key purpose. Certificate 'C=DE' does not have the required extended key usages: OauthStatusSigning (1.3.6.1.5.5.7.3.45)"
      )
      expect(() => assertIdentifierListSigner(withKeyPurpose)).not.toThrow()
    })

    test('verify succeeds without the extended key usage when signed with the issuance certificate', async () => {
      const mdoc = await signMdocWithStatusListSigner(certificate, 'key-purpose-same-certificate')

      const result = await mdoc.verify(agentContext, {
        trustedIssuers: [{ method: 'x509', issuance: [certificate.toString('base64')] }],
      })

      expect(result.isValid).toBe(true)
    })
  })

  // FIXME: test is skipped due to a breaking change in mdoc library that prevents us to
  // specify a custom verification date (it does not take the parameter into account)
  // This is needed in this test because the certificate is only valid from 2024-08-12 and 2024-08-24
  test.skip('can verify sprindFunkeTestVector Issuer Signed', async () => {
    const mdoc = Mdoc.fromBase64Url(sprindFunkeTestVectorBase64Url)
    const now = new Date('2024-08-12T14:50:42.124Z')
    const result = await mdoc.verify(agentContext, {
      trustedIssuers: [{ method: 'x509', issuance: [sprindFunkeX509TrustedCertificate] }],
      now,
    })

    // FIXME: now should be passed to the certificate validation
    // method as well, so that we can check it at a previous point in
    // time: https://github.com/animo/mdoc/issues/83
    expect(result).toEqual({
      isValid: false,
      error:
        "Certificate: 'C=DE, O=Bundesdruckerei GmbH, OU=I, CN=SPRIND Funke EUDI Wallet Prototype Issuer' used after it is allowed",
    })
  })
})
