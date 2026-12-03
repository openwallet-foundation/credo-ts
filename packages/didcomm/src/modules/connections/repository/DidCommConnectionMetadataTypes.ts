export enum DidCommConnectionMetadataKeys {
  UseDidKeysForProtocol = '_internal/useDidKeysForProtocol',
  DidRotate = '_internal/didRotate',
  DidRotateV2 = '_internal/didRotateV2',
  OutOfBandV2ParentThreadId = '_internal/outOfBandV2ParentThreadId',
  SharedDid = '_internal/sharedDid',
  DidPeer4ShortForm = '_internal/didPeer4ShortForm',
}

export type DidCommConnectionMetadata = {
  [DidCommConnectionMetadataKeys.UseDidKeysForProtocol]: {
    [protocolUri: string]: boolean
  }
  [DidCommConnectionMetadataKeys.DidRotate]: {
    did: string
    threadId: string
    mediatorId?: string
  }
  [DidCommConnectionMetadataKeys.DidRotateV2]: {
    fromPriorJwt: string
    priorDid: string
    newDid: string
  }
  [DidCommConnectionMetadataKeys.OutOfBandV2ParentThreadId]: {
    parentThreadId: string
  }
  [DidCommConnectionMetadataKeys.SharedDid]: {
    dids: string[]
  }
  [DidCommConnectionMetadataKeys.DidPeer4ShortForm]: {
    /** The long form did:peer:4 of the peer that we have stored, so that its short form resolves */
    theirDid?: string
    /** Our long form did:peer:4 that the peer named by its short form, so the peer has stored it */
    ourDid?: string
  }
}
