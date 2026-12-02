import type { Constructor } from '@credo-ts/core'
import { JsonTransformer } from '@credo-ts/core'
import { Exclude } from 'class-transformer'
import { BaseDidCommMessage } from './BaseDidCommMessage'
import { AckDecorated } from './decorators/ack/AckDecoratorExtension'
import { AttachmentDecorated } from './decorators/attachment/AttachmentExtension'
import { L10nDecorated } from './decorators/l10n/L10nDecoratorExtension'
import { ServiceDecorated } from './decorators/service/ServiceDecoratorExtension'
import { ThreadDecorated } from './decorators/thread/ThreadDecoratorExtension'
import { TimingDecorated } from './decorators/timing/TimingDecoratorExtension'
import { TransportDecorated } from './decorators/transport/TransportDecoratorExtension'
import type { DidCommPlaintextMessage } from './types'
import type { DidCommVersion } from './util/didcommVersion'
import type { ParsedMessageType } from './util/messageType'

export type ConstructableAgentMessage = Constructor<DidCommMessage> & { type: ParsedMessageType }

const Decorated = ThreadDecorated(
  L10nDecorated(
    TransportDecorated(TimingDecorated(AckDecorated(AttachmentDecorated(ServiceDecorated(BaseDidCommMessage)))))
  )
)

export class DidCommMessage extends Decorated {
  /**
   * Whether to use Queue Transport in case the recipient of this message does not have a reliable
   * endpoint available
   *
   * @see https://github.com/decentralized-identity/didcomm-messaging/blob/main/extensions/return_route/main.md#queue-transport
   */
  @Exclude()
  public readonly allowQueueTransport: boolean = true

  /**
   * DIDComm versions this message type supports. undefined = both v1 and v2 allowed.
   * Set to ['v2'] for v2-only protocols (e.g. trust-ping/2.0) and to ['v1'] for v1-only protocols (e.g. didexchange/1.1).
   * A message is not sent or handled over a connection or in an envelope of another version.
   */
  @Exclude()
  public readonly supportedDidCommVersions?: readonly DidCommVersion[]

  public toJSON(): DidCommPlaintextMessage {
    return JsonTransformer.toJSON(this) as DidCommPlaintextMessage
  }

  public is<C extends typeof DidCommMessage>(Class: C): this is InstanceType<C> {
    return this.type === Class.type.messageTypeUri
  }
}
