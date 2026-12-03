import type { EnvelopeKeys } from '../DidCommEnvelopeService'
import type { DidCommMessage } from '../DidCommMessage'
import type { DidCommTransportSession } from '../DidCommTransportService'
import type { DidCommVersion } from '../util/didcommVersion'

export class DummyTransportSession implements DidCommTransportSession {
  public id: string
  public type = 'http'
  public keys?: EnvelopeKeys
  public didcommVersion?: DidCommVersion
  public inboundMessage?: DidCommMessage
  public connectionId?: string
  public isClosed?: boolean
  public isSingleResponse?: boolean

  public constructor(id: string) {
    this.id = id
  }

  public send(): Promise<void> {
    throw new Error('Method not implemented.')
  }

  public close(): Promise<void> {
    throw new Error('Method not implemented.')
  }
}
