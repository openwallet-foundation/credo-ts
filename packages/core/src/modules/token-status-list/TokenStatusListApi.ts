import { AgentContext } from '../../agent'
import { injectable } from '../../plugins'
import type {
  CreateTokenStatusListOptions,
  FetchTokenStatusListOptions,
  RemoveCachedTokenStatusListOptions,
  TokenStatusListFormat,
  TokenStatusListResult,
  TokenStatusListResultFor,
  UpdateTokenStatusListOptions,
} from './TokenStatusListOptions'
import { TokenStatusListService } from './TokenStatusListService'

/**
 * @public
 */
@injectable()
export class TokenStatusListApi {
  private agentContext: AgentContext
  private tokenStatusListService: TokenStatusListService

  public constructor(agentContext: AgentContext, tokenStatusListService: TokenStatusListService) {
    this.agentContext = agentContext
    this.tokenStatusListService = tokenStatusListService
  }

  public async createTokenStatusList<Format extends TokenStatusListFormat>(
    options: CreateTokenStatusListOptions
  ): Promise<Extract<TokenStatusListResult, { format: Format }>> {
    return this.tokenStatusListService.createTokenStatusList(this.agentContext, options)
  }

  public async updateTokenStatusList<Format extends TokenStatusListFormat>(
    options: UpdateTokenStatusListOptions
  ): Promise<Extract<TokenStatusListResult, { format: Format }>> {
    return this.tokenStatusListService.updateTokenStatusList(this.agentContext, options)
  }

  public async fetchTokenStatusList<AcceptedFormats extends TokenStatusListFormat>(
    options: FetchTokenStatusListOptions<AcceptedFormats>
  ): Promise<TokenStatusListResultFor<AcceptedFormats>> {
    return this.tokenStatusListService.fetchTokenStatusList(this.agentContext, options)
  }

  /**
   * Remove the cached status list for a uri, so the next verification fetches it. Call it after publishing a new
   * version of a list this agent also verifies.
   */
  public async removeCachedTokenStatusList(options: RemoveCachedTokenStatusListOptions): Promise<void> {
    await this.tokenStatusListService.removeCachedTokenStatusList(this.agentContext, options)
  }
}
