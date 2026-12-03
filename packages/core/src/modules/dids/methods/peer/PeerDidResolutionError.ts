import { CredoError } from '../../../../error'

export type PeerDidResolutionErrorCode = 'invalidDid' | 'invalidDidDocument' | 'notFound'

/**
 * A did:peer that cannot be resolved, with the DID resolution error that says why.
 *
 * @see https://w3c.github.io/did-resolution/#errors
 */
export class PeerDidResolutionError extends CredoError {
  public constructor(
    message: string,
    public readonly code: PeerDidResolutionErrorCode,
    options?: { cause?: Error }
  ) {
    super(message, options)
  }
}
