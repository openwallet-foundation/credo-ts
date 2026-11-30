import { Expose, Transform } from 'class-transformer'
import { IsDate, IsString } from 'class-validator'

import { DidCommMessage } from '../../../../../DidCommMessage'
import type { DidCommVersion } from '../../../../../util/didcommVersion'
import { IsValidMessageType, parseMessageType } from '../../../../../util/messageType'
import { DateParser } from '../../../../../util/transformers'

export class DidCommBasicMessage extends DidCommMessage {
  public readonly supportedDidCommVersions: DidCommVersion[] = ['v1']

  /**
   * Create new DidCommBasicMessage instance.
   * sentTime will be assigned to new Date if not passed, id will be assigned to uuid/v4 if not passed
   * @param options
   */
  public constructor(options: { content: string; sentTime?: Date; id?: string; locale?: string }) {
    super()

    if (options) {
      this.id = options.id || this.generateId()
      this.sentTime = options.sentTime || new Date()
      this.content = options.content
      this.addLocale(options.locale || 'en')
    }
  }

  @IsValidMessageType(DidCommBasicMessage.type)
  public readonly type = DidCommBasicMessage.type.messageTypeUri
  public static readonly type = parseMessageType('https://didcomm.org/basicmessage/1.0/message')

  @Expose({ name: 'sent_time' })
  @Transform(({ value }) => DateParser(value))
  @IsDate()
  public sentTime!: Date

  @Expose({ name: 'content' })
  @IsString()
  public content!: string
}
