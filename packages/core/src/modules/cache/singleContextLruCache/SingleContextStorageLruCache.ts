import type { AgentContext } from '../../../agent/context'
import { CredoError, RecordDuplicateError } from '../../../error'
import type { Cache, CacheOptions } from '../Cache'
import { LruCache } from '../LruCache'
import type { SingleContextLruCacheItem } from './SingleContextLruCacheRecord'

import { SingleContextLruCacheRecord } from './SingleContextLruCacheRecord'
import { SingleContextLruCacheRepository } from './SingleContextLruCacheRepository'

const CONTEXT_STORAGE_LRU_CACHE_ID = 'CONTEXT_STORAGE_LRU_CACHE_ID'

export interface SingleContextStorageLruCacheOptions {
  /** The maximum number of entries allowed in the cache */
  limit: number
}

/**
 * Cache that leverages the storage associated with the agent context to store cache records.
 * It will keep an in-memory cache of the records to avoid hitting the storage on every read request.
 * Therefore this cache is meant to be used with a single instance of the agent.
 *
 * Due to keeping an in-memory copy of the cache, it is also not meant to be used with multiple
 * agent context instances (meaning multi-tenancy), as they will overwrite the in-memory cache.
 *
 * However, this means the cache is not meant for usage with multiple instances.
 *
 * This cache does not honor {@link CacheOptions.scope}: as it must only ever be used with a single
 * agent context (enforced at runtime), the context and global scopes are equivalent within it.
 */
export class SingleContextStorageLruCache implements Cache {
  private limit: number
  private _cache?: LruCache<SingleContextLruCacheItem>
  private _contextCorrelationId?: string

  public constructor({ limit }: SingleContextStorageLruCacheOptions) {
    this.limit = limit
  }

  public async get<CacheValue>(agentContext: AgentContext, key: string, _options?: CacheOptions) {
    this.assertContextCorrelationId(agentContext)

    try {
      const cache = await this.getCache(agentContext)
      this.removeExpiredItems(cache)

      const item = cache.get(key)

      // Does not exist
      if (!item) return null

      // Expired
      if (item.expiresAt && Date.now() > item.expiresAt) {
        cache.delete(key)
        await this.persistCache(agentContext)
        return null
      }

      return item.value as CacheValue
    } catch (error) {
      agentContext.config.logger.warn(`Error getting key '${key}' from the cache. Treating it as not cached.`, {
        error,
      })
      return null
    }
  }

  public async set<CacheValue>(
    agentContext: AgentContext,
    key: string,
    value: CacheValue,
    expiresInSeconds?: number,
    _options?: CacheOptions
  ): Promise<void> {
    this.assertContextCorrelationId(agentContext)

    let expiresDate: Date | undefined

    if (expiresInSeconds) {
      expiresDate = new Date()
      expiresDate.setSeconds(expiresDate.getSeconds() + expiresInSeconds)
    }

    try {
      const cache = await this.getCache(agentContext)
      this.removeExpiredItems(cache)

      cache.set(key, {
        expiresAt: expiresDate?.getTime(),
        value,
      })
      await this.persistCache(agentContext)
    } catch (error) {
      agentContext.config.logger.warn(`Error setting key '${key}' in the cache. The value is not stored.`, { error })
    }
  }

  public async remove(agentContext: AgentContext, key: string | string[], _options?: CacheOptions): Promise<void> {
    this.assertContextCorrelationId(agentContext)
    const keys = Array.isArray(key) ? key : [key]
    // A caller error, so it is thrown rather than logged like a storage failure
    if (keys.length === 0) throw new CredoError('Removing from the cache requires at least one key')

    try {
      const cache = await this.getCache(agentContext)
      this.removeExpiredItems(cache)
      for (const keyToRemove of keys) {
        cache.delete(keyToRemove)
      }

      await this.persistCache(agentContext)
    } catch (error) {
      agentContext.config.logger.error(
        `Error removing key '${key}' from the cache. It can be served outdated until it expires.`,
        { error }
      )
    }
  }

  private async getCache(agentContext: AgentContext) {
    if (!this._cache) {
      const cacheRecord = await this.fetchCacheRecord(agentContext)
      this._cache = this.lruFromRecord(cacheRecord)
    }

    return this._cache
  }

  private lruFromRecord(cacheRecord: SingleContextLruCacheRecord) {
    const cache = new LruCache<SingleContextLruCacheItem>({ limit: this.limit })
    for (const [key, value] of cacheRecord.entries) cache.set(key, value)
    return cache
  }

  private async fetchCacheRecord(agentContext: AgentContext) {
    const cacheRepository = agentContext.dependencyManager.resolve(SingleContextLruCacheRepository)
    let cacheRecord = await cacheRepository.findById(agentContext, CONTEXT_STORAGE_LRU_CACHE_ID)

    if (!cacheRecord) {
      cacheRecord = new SingleContextLruCacheRecord({
        id: CONTEXT_STORAGE_LRU_CACHE_ID,
        entries: new Map(),
      })

      try {
        await cacheRepository.save(agentContext, cacheRecord)
      } catch (error) {
        // This addresses some race conditions issues where we first check if the record exists
        // then we create one if it doesn't, but another process has created one in the meantime
        // Although not the most elegant solution, it addresses the issues
        if (error instanceof RecordDuplicateError) {
          // the record already exists, which is our intended end state
          // we can ignore this error and fetch the existing record
          return cacheRepository.getById(agentContext, CONTEXT_STORAGE_LRU_CACHE_ID)
        }
        throw error
      }
    }

    return cacheRecord
  }

  private removeExpiredItems(cache: LruCache<SingleContextLruCacheItem>) {
    for (const [key, value] of cache.entries()) {
      if (value.expiresAt && Date.now() > value.expiresAt) {
        cache.delete(key)
      }
    }
  }

  private async persistCache(agentContext: AgentContext) {
    const cacheRepository = agentContext.dependencyManager.resolve(SingleContextLruCacheRepository)
    const cache = await this.getCache(agentContext)

    await cacheRepository.update(
      agentContext,
      new SingleContextLruCacheRecord({
        entries: new Map(cache.entries()),
        id: CONTEXT_STORAGE_LRU_CACHE_ID,
      })
    )
  }

  /**
   * Asserts this class is not used with multiple agent context instances.
   */
  private assertContextCorrelationId(agentContext: AgentContext) {
    if (!this._contextCorrelationId) {
      this._contextCorrelationId = agentContext.contextCorrelationId
    }

    if (this._contextCorrelationId !== agentContext.contextCorrelationId) {
      throw new CredoError(
        'SingleContextStorageLruCache can not be used with multiple agent context instances. Register a custom cache implementation in the CacheModule.'
      )
    }
  }
}
