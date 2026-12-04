import { Expose, Type } from 'class-transformer'
import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator'
import { CredoError } from '../../../error'
import { TypedArrayEncoder } from '../../../utils'
import { JsonTransformer } from '../../../utils/JsonTransformer'
import { areObjectsEqual } from '../../../utils/objectEquality'
import { IsStringOrStringArray } from '../../../utils/transformers'
import { Ed25519PublicJwk, P256PublicJwk, P384PublicJwk, PublicJwk, X25519PublicJwk } from '../../kms'
import { findMatchingEd25519Key } from '../findMatchingEd25519Key'
import { getPublicJwkFromVerificationMethod } from './key-type'
import { resolveDidUrlReference } from './parse'
import type { DidDocumentService } from './service'
import { DidCommV1Service, DidCommV2Service, IndyAgentService, NewDidCommV2Service } from './service'
import { ServiceTransformer } from './service/ServiceTransformer'
import { IsStringOrVerificationMethod, VerificationMethod, VerificationMethodTransformer } from './verificationMethod'

export type DidPurpose =
  | 'authentication'
  | 'keyAgreement'
  | 'assertionMethod'
  | 'capabilityInvocation'
  | 'capabilityDelegation'

type DidVerificationMethods = DidPurpose | 'verificationMethod'

interface DidDocumentOptions {
  context?: string | string[]
  id: string
  alsoKnownAs?: string[]
  controller?: string | string[]
  verificationMethod?: VerificationMethod[]
  service?: DidDocumentService[]
  authentication?: Array<string | VerificationMethod>
  assertionMethod?: Array<string | VerificationMethod>
  keyAgreement?: Array<string | VerificationMethod>
  capabilityInvocation?: Array<string | VerificationMethod>
  capabilityDelegation?: Array<string | VerificationMethod>
}

export class DidDocument {
  @Expose({ name: '@context' })
  @IsStringOrStringArray()
  public context: string | string[] = ['https://www.w3.org/ns/did/v1']

  @IsString()
  public id!: string

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  public alsoKnownAs?: string[]

  @IsStringOrStringArray()
  @IsOptional()
  public controller?: string | string[]

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VerificationMethod)
  @IsOptional()
  public verificationMethod?: VerificationMethod[]

  @IsArray()
  @ServiceTransformer()
  @IsOptional()
  public service?: DidDocumentService[]

  @IsArray()
  @VerificationMethodTransformer()
  @IsStringOrVerificationMethod({ each: true })
  @IsOptional()
  public authentication?: Array<string | VerificationMethod>

  @IsArray()
  @VerificationMethodTransformer()
  @IsStringOrVerificationMethod({ each: true })
  @IsOptional()
  public assertionMethod?: Array<string | VerificationMethod>

  @IsArray()
  @VerificationMethodTransformer()
  @IsStringOrVerificationMethod({ each: true })
  @IsOptional()
  public keyAgreement?: Array<string | VerificationMethod>

  @IsArray()
  @VerificationMethodTransformer()
  @IsStringOrVerificationMethod({ each: true })
  @IsOptional()
  public capabilityInvocation?: Array<string | VerificationMethod>

  @IsArray()
  @VerificationMethodTransformer()
  @IsStringOrVerificationMethod({ each: true })
  @IsOptional()
  public capabilityDelegation?: Array<string | VerificationMethod>

  public constructor(options: DidDocumentOptions) {
    if (options) {
      this.context = options.context ?? this.context
      this.id = options.id
      this.alsoKnownAs = options.alsoKnownAs
      this.controller = options.controller
      this.verificationMethod = options.verificationMethod
      this.service = options.service
      this.authentication = options.authentication
      this.assertionMethod = options.assertionMethod
      this.keyAgreement = options.keyAgreement
      this.capabilityInvocation = options.capabilityInvocation
      this.capabilityDelegation = options.capabilityDelegation
    }
  }

  /**
   * Finds the verification method or service with this id, which may be relative to the document.
   * Throws when two services have the id, or the document gives it to definitions with different content.
   */
  public findResourceById(id: string): VerificationMethod | DidDocumentService | undefined {
    const absoluteId = resolveDidUrlReference(this.id, id)
    const hasId = (entry: string | VerificationMethod | DidDocumentService) =>
      typeof entry !== 'string' && resolveDidUrlReference(this.id, entry.id) === absoluteId

    const verificationMethods = [
      ...(this.verificationMethod ?? []),
      ...(this.authentication ?? []),
      ...(this.keyAgreement ?? []),
      ...(this.assertionMethod ?? []),
      ...(this.capabilityInvocation ?? []),
      ...(this.capabilityDelegation ?? []),
    ].filter(hasId) as VerificationMethod[]
    const services = this.service?.filter(hasId) ?? []
    const [definition, ...repeats] = [...verificationMethods, ...services]

    const content = (resource: unknown) => ({ ...JsonTransformer.toJSON(resource), id: absoluteId })
    // Repeated service ids must be an error even when identical: https://www.w3.org/TR/did-1.0/#services
    if (services.length > 1 || repeats.some((repeat) => !areObjectsEqual(content(definition), content(repeat)))) {
      throw new CredoError(`Conflicting definitions of '${id}' in did document '${this.id}'`)
    }

    return definition
  }

  public dereferenceVerificationMethod(keyId: string) {
    const resource = this.findResourceById(keyId)

    if (!resource || this.service?.includes(resource as DidDocumentService)) {
      throw new CredoError(`Unable to locate verification method with id '${keyId}'`)
    }

    return resource as VerificationMethod
  }

  public dereferenceKey(keyId: string, allowedPurposes?: DidVerificationMethods[]) {
    const allPurposes: DidVerificationMethods[] = [
      'authentication',
      'keyAgreement',
      'assertionMethod',
      'capabilityInvocation',
      'capabilityDelegation',
      'verificationMethod',
    ]

    const purposes = allowedPurposes ?? allPurposes
    const absoluteKeyId = resolveDidUrlReference(this.id, keyId)

    for (const purpose of purposes) {
      for (const entry of this[purpose] ?? []) {
        const entryId = typeof entry === 'string' ? entry : entry.id
        if (resolveDidUrlReference(this.id, entryId) === absoluteKeyId) return this.dereferenceEntry(entry)
      }
    }

    throw new CredoError(`Unable to locate verification method with id '${keyId}' in purposes ${purposes}`)
  }

  public findVerificationMethodsByPurpose(allowedPurposes: readonly DidVerificationMethods[]): VerificationMethod[] {
    const methods: VerificationMethod[] = []

    for (const purpose of allowedPurposes) {
      for (const entry of this[purpose] ?? []) {
        methods.push(this.dereferenceEntry(entry))
      }
    }

    return methods
  }

  public findVerificationMethodsByTypeAndPurpose(
    verificationMethodTypes: string | readonly string[],
    allowedPurposes: readonly DidVerificationMethods[]
  ): VerificationMethod[] {
    const acceptedTypes = new Set(
      typeof verificationMethodTypes === 'string' ? [verificationMethodTypes] : verificationMethodTypes
    )

    return this.findVerificationMethodsByPurpose(allowedPurposes).filter((method) => acceptedTypes.has(method.type))
  }

  /** An embedded method is returned as listed, but still looked up so a conflicting definition is rejected. */
  private dereferenceEntry(entry: string | VerificationMethod) {
    if (typeof entry === 'string') return this.dereferenceVerificationMethod(entry)

    this.dereferenceVerificationMethod(entry.id)
    return entry
  }

  public findVerificationMethodByPublicKey(publicJwk: PublicJwk, allowedPurposes?: DidVerificationMethods[]) {
    const allPurposes: DidVerificationMethods[] = [
      'authentication',
      'keyAgreement',
      'assertionMethod',
      'capabilityInvocation',
      'capabilityDelegation',
      'verificationMethod',
    ]

    const purposes = allowedPurposes ?? allPurposes

    for (const purpose of purposes) {
      for (const key of this[purpose] ?? []) {
        const verificationMethod = typeof key === 'string' ? this.dereferenceVerificationMethod(key) : key
        if (getPublicJwkFromVerificationMethod(verificationMethod).equals(publicJwk)) return verificationMethod
      }
    }

    throw new CredoError(
      `Unable to locate verification method with public key ${publicJwk.jwkTypeHumanDescription} in purposes ${purposes}`
    )
  }

  /**
   * Returns all of the service endpoints matching the given type.
   *
   * @param type The type of service(s) to query.
   */
  public getServicesByType<S extends DidDocumentService = DidDocumentService>(type: string): S[] {
    return (this.service?.filter((service) => service.type === type) ?? []) as S[]
  }

  /**
   * Returns all of the service endpoints matching the given class
   *
   * @param classType The class to query services.
   */
  public getServicesByClassType<S extends DidDocumentService = DidDocumentService>(
    classType: new (...args: never[]) => S
  ): S[] {
    return (this.service?.filter((service) => service instanceof classType) ?? []) as S[]
  }

  /**
   * Get all DIDComm services ordered by priority descending. This means the highest
   * priority will be the first entry.
   */
  public get didCommServices(): Array<IndyAgentService | DidCommV1Service> {
    const didCommServiceTypes = [IndyAgentService.type, DidCommV1Service.type]
    const services = (this.service?.filter((service) => didCommServiceTypes.includes(service.type)) ?? []) as Array<
      IndyAgentService | DidCommV1Service
    >

    // Sort services based on indicated priority
    return services.sort((a, b) => a.priority - b.priority)
  }

  /**
   * Get all DIDComm v2 services (`DIDCommMessaging`) in document order. They carry no priority.
   */
  public get didCommV2Services(): Array<DidCommV2Service | NewDidCommV2Service> {
    const didCommV2ServiceTypes = [DidCommV2Service.type, NewDidCommV2Service.type]
    return (this.service?.filter((service) => didCommV2ServiceTypes.includes(service.type)) ?? []) as Array<
      DidCommV2Service | NewDidCommV2Service
    >
  }

  /**
   * The keys a DIDComm peer of either version encrypts to: the recipient keys of the DIDComm v1
   * services and, when the document has a DIDComm v2 service, its keyAgreement keys.
   */
  public get allDidCommRecipientKeys(): PublicJwk<
    Ed25519PublicJwk | X25519PublicJwk | P256PublicJwk | P384PublicJwk
  >[] {
    const keys: PublicJwk<Ed25519PublicJwk | X25519PublicJwk | P256PublicJwk | P384PublicJwk>[] = [
      ...this.recipientKeys,
    ]
    for (const { publicJwk } of this.getKeyAgreementRecipientKeysWithVerificationMethod()) {
      if (!keys.some((key) => key.fingerprint === publicJwk.fingerprint)) keys.push(publicJwk)
    }
    return keys
  }

  /**
   * The keyAgreement keys that DIDComm v2 peers encrypt to, with their verification methods.
   * Empty when the document has no DIDComm v2 service.
   */
  public getKeyAgreementRecipientKeysWithVerificationMethod(): Array<{
    verificationMethod: VerificationMethod
    publicJwk: PublicJwk<Ed25519PublicJwk | X25519PublicJwk | P256PublicJwk | P384PublicJwk>
  }> {
    if (this.didCommV2Services.length === 0) return []

    const recipientKeys: Array<{
      verificationMethod: VerificationMethod
      publicJwk: PublicJwk<Ed25519PublicJwk | X25519PublicJwk | P256PublicJwk | P384PublicJwk>
    }> = []
    const seenVerificationMethodIds: string[] = []
    for (const keyRef of this.keyAgreement ?? []) {
      const verificationMethod = typeof keyRef === 'string' ? this.dereferenceVerificationMethod(keyRef) : keyRef
      if (seenVerificationMethodIds.includes(verificationMethod.id)) continue

      const publicJwk = getPublicJwkFromVerificationMethod(verificationMethod)
      if (!publicJwk.is(Ed25519PublicJwk, X25519PublicJwk, P256PublicJwk, P384PublicJwk)) continue

      recipientKeys.push({ publicJwk, verificationMethod })
      seenVerificationMethodIds.push(verificationMethod.id)
    }
    return recipientKeys
  }

  // TODO: it would probably be easier if we add a utility to each service so we don't have to handle logic for all service types here
  public get recipientKeys(): PublicJwk<Ed25519PublicJwk | X25519PublicJwk>[] {
    return this.getRecipientKeysWithVerificationMethod({
      // False for now to avoid breaking changes
      mapX25519ToEd25519: false,
    }).map(({ publicJwk }) => publicJwk)
  }

  /**
   * Returns the recipient keys with their verification method matches
   *
   * We should probably deprecate recipientKeys in favour of this one
   */
  public getRecipientKeysWithVerificationMethod<MapX25519ToEd25519 extends boolean>({
    mapX25519ToEd25519,
  }: {
    mapX25519ToEd25519: MapX25519ToEd25519
  }): Array<{
    verificationMethod: VerificationMethod
    publicJwk: PublicJwk<MapX25519ToEd25519 extends true ? Ed25519PublicJwk : Ed25519PublicJwk | X25519PublicJwk>
  }> {
    const recipientKeys: Array<{
      verificationMethod: VerificationMethod
      publicJwk: PublicJwk<Ed25519PublicJwk | X25519PublicJwk>
    }> = []

    // A key is one recipient key, no matter how many services reference it or how many
    // verification methods carry it. The first verification method that carries it is kept.
    const seenFingerprints: string[] = []
    for (const service of this.didCommServices) {
      if (service instanceof IndyAgentService) {
        for (const publicKeyBase58 of service.recipientKeys) {
          const publicJwk = PublicJwk.fromPublicKey({
            kty: 'OKP',
            crv: 'Ed25519',
            publicKey: TypedArrayEncoder.fromBase58(publicKeyBase58),
          })
          if (seenFingerprints.includes(publicJwk.fingerprint)) continue

          const verificationMethod = [...(this.verificationMethod ?? []), ...(this.authentication ?? [])]
            .map((v) => (typeof v === 'string' ? this.dereferenceVerificationMethod(v) : v))
            .find((v) => {
              const vPublicJwk = getPublicJwkFromVerificationMethod(v)
              return vPublicJwk.equals(publicJwk)
            })

          if (!verificationMethod) {
            throw new CredoError('Could not find verification method for IndyAgentService recipient key')
          }

          seenFingerprints.push(publicJwk.fingerprint)
          recipientKeys.push({
            publicJwk,
            verificationMethod,
          })
        }
      } else if (service instanceof DidCommV1Service) {
        for (const recipientKey of service.recipientKeys) {
          const verificationMethod = this.dereferenceKey(recipientKey, ['authentication', 'keyAgreement'])
          const publicJwk = getPublicJwkFromVerificationMethod(verificationMethod)

          if (!publicJwk.is(Ed25519PublicJwk, X25519PublicJwk)) {
            throw new CredoError(
              'Expected either Ed25519PublicJwk or X25519PublicJwk for DidcommV1Service recipient key'
            )
          }
          if (seenFingerprints.includes(publicJwk.fingerprint)) continue

          seenFingerprints.push(publicJwk.fingerprint)
          recipientKeys.push({
            publicJwk,
            verificationMethod,
          })
        }
      }
    }

    if (!mapX25519ToEd25519) {
      return recipientKeys as Array<{
        verificationMethod: VerificationMethod
        publicJwk: PublicJwk<MapX25519ToEd25519 extends true ? Ed25519PublicJwk : Ed25519PublicJwk | X25519PublicJwk>
      }>
    }

    // An X25519 key maps to the Ed25519 key it was derived from. When the document lists both,
    // the mapped entry is the same key as the Ed25519 entry, so it is dropped as well.
    const mappedFingerprints: string[] = []
    const mappedRecipientKeys: Array<{
      verificationMethod: VerificationMethod
      publicJwk: PublicJwk<Ed25519PublicJwk>
    }> = []
    for (const { publicJwk, verificationMethod } of recipientKeys) {
      let mapped: { verificationMethod: VerificationMethod; publicJwk: PublicJwk<Ed25519PublicJwk> }
      if (publicJwk.is(Ed25519PublicJwk)) {
        mapped = { publicJwk, verificationMethod }
      } else {
        const matchingEd25519Key = findMatchingEd25519Key(publicJwk as PublicJwk<X25519PublicJwk>, this)

        // For DIDcomm v1 if you use X25519 you MUST also include the Ed25519 key
        if (!matchingEd25519Key) {
          throw new CredoError(
            `Unable to find matching Ed25519 key for X25519 verification method with id ${verificationMethod.id}`
          )
        }
        mapped = matchingEd25519Key
      }

      if (mappedFingerprints.includes(mapped.publicJwk.fingerprint)) continue
      mappedFingerprints.push(mapped.publicJwk.fingerprint)
      mappedRecipientKeys.push(mapped)
    }

    return mappedRecipientKeys as Array<{
      verificationMethod: VerificationMethod
      publicJwk: PublicJwk<MapX25519ToEd25519 extends true ? Ed25519PublicJwk : Ed25519PublicJwk | X25519PublicJwk>
    }>
  }

  public toJSON() {
    return JsonTransformer.toJSON(this)
  }

  public static fromJSON(didDocument: unknown) {
    return JsonTransformer.fromJSON(didDocument, DidDocument)
  }
}
