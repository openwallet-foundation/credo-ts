import type { AgentContext } from '../agent'
import type { EventEmitter } from '../agent/EventEmitter'
import { CredoError, RecordDuplicateError, RecordNotFoundError } from '../error'
import { CachedStorageService } from '../modules/cache/CachedStorageService'
import { CacheModuleConfig } from '../modules/cache/CacheModuleConfig'
import type { BaseRecord } from './BaseRecord'
import type {
  RecordDeletedEvent,
  RecordSavedEvent,
  RecordsDeletedByQueryEvent,
  RecordUpdatedEvent,
} from './RepositoryEvents'
import { RepositoryEventTypes } from './RepositoryEvents'
import type { BaseRecordConstructor, Query, QueryOptions, StorageService } from './StorageService'
import { deleteByQueryOneByOne } from './StorageService'

// biome-ignore lint/suspicious/noExplicitAny: no explanation
export class Repository<T extends BaseRecord<any, any, any>> {
  private storageService: StorageService<T>
  private recordClass: BaseRecordConstructor<T>
  private eventEmitter: EventEmitter

  public constructor(
    recordClass: BaseRecordConstructor<T>,
    storageService: StorageService<T>,
    eventEmitter: EventEmitter
  ) {
    this.recordClass = recordClass
    this.storageService = storageService
    this.eventEmitter = eventEmitter
  }

  private getStorageService(agentContext: AgentContext): StorageService<T> {
    try {
      if (agentContext.dependencyManager.isRegistered(CachedStorageService, true)) {
        return agentContext.resolve(CachedStorageService<T>)
      }

      return this.storageService
    } catch {
      return this.storageService
    }
  }

  public supportsLocking(agentContext: AgentContext): boolean {
    return this.getStorageService(agentContext).supportsLocking?.(agentContext) ?? false
  }

  /** @inheritDoc {StorageService#save} */
  public async save(agentContext: AgentContext, record: T): Promise<void> {
    await this.getStorageService(agentContext).save(agentContext, record)

    this.eventEmitter.emit<RecordSavedEvent<T>>(agentContext, {
      type: RepositoryEventTypes.RecordSaved,
      payload: {
        // Record in event should be static
        record: record.clone(),
      },
    })
  }

  /** @inheritDoc {StorageService#update} */
  public async update(agentContext: AgentContext, record: T): Promise<void> {
    await this.getStorageService(agentContext).update(agentContext, record)

    this.eventEmitter.emit<RecordUpdatedEvent<T>>(agentContext, {
      type: RepositoryEventTypes.RecordUpdated,
      payload: {
        // Record in event should be static
        record: record.clone(),
      },
    })
  }

  /**
   * @inheritDoc {StorageService#updateByIdWithLock}
   *
   * `updateCallback` can return `false` to skip the write. Returns `undefined` then.
   */
  public async updateByIdWithLock(
    agentContext: AgentContext,
    id: string,
    updateCallback: (record: T) => Promise<T>
  ): Promise<T>
  public async updateByIdWithLock(
    agentContext: AgentContext,
    id: string,
    updateCallback: (record: T) => Promise<T | false>
  ): Promise<T | undefined>
  public async updateByIdWithLock(
    agentContext: AgentContext,
    id: string,
    updateCallback: (record: T) => Promise<T | false>
  ): Promise<T | undefined> {
    const storageService = this.getStorageService(agentContext)

    // NOTE: we might want to not do this, to allow the caller to handle it, (e.g. they might already
    // have the record and this would just re-fetch it again). Then we could just return null?
    // If a backend does not implement this method, we fall back to two separate calls to
    // getById and update
    if (!storageService.updateByIdWithLock) {
      const record = await this.getById(agentContext, id)
      const updatedRecord = await updateCallback(record)
      if (updatedRecord === false) return undefined
      await this.update(agentContext, updatedRecord)
      return updatedRecord
    }

    let skipped = false
    let updatedRecord: T
    try {
      updatedRecord = await storageService.updateByIdWithLock(agentContext, this.recordClass, id, async (record) => {
        const callbackRecord = await updateCallback(record)
        if (callbackRecord === false) {
          skipped = true
          // Throwing skips the write
          throw new CredoError(`Update of record '${id}' skipped`)
        }
        return callbackRecord
      })
    } catch (error) {
      if (skipped) return undefined
      throw error
    }

    this.eventEmitter.emit<RecordUpdatedEvent<T>>(agentContext, {
      type: RepositoryEventTypes.RecordUpdated,
      payload: {
        // Record in event should be static
        record: updatedRecord.clone(),
      },
    })

    return updatedRecord
  }

  /** @inheritDoc {StorageService#delete} */
  public async delete(agentContext: AgentContext, record: T): Promise<void> {
    // Record in event should be static. Cloned before deleting, so an invalid record throws before it is deleted
    const deletedRecord = record.clone()
    await this.getStorageService(agentContext).delete(agentContext, record)

    this.eventEmitter.emit<RecordDeletedEvent<T>>(agentContext, {
      type: RepositoryEventTypes.RecordDeleted,
      payload: {
        record: deletedRecord,
      },
    })
  }

  /**
   * Delete record by id. Throws {RecordNotFoundError} if no record is found
   * @param id the id of the record to delete
   * @returns
   */
  public async deleteById(agentContext: AgentContext, id: string): Promise<void> {
    await this.getStorageService(agentContext).deleteById(agentContext, this.recordClass, id)

    this.eventEmitter.emit<RecordDeletedEvent<T>>(agentContext, {
      type: RepositoryEventTypes.RecordDeleted,
      payload: {
        record: { id, type: this.recordClass.type },
      },
    })
  }

  /**
   * Delete all records matching the query. Emits one {@link RecordsDeletedByQueryEvent}, and no
   * {@link RecordDeletedEvent} for the deleted records.
   * @param query the query to use for finding the records to delete
   * @returns the number of deleted records
   */
  public async deleteByQuery(agentContext: AgentContext, query: Query<T>): Promise<number> {
    const storageService = this.getStorageService(agentContext)
    const deletedCount = storageService.deleteByQuery
      ? await storageService.deleteByQuery(agentContext, this.recordClass, query)
      : await deleteByQueryOneByOne(agentContext, storageService, this.recordClass, query)

    this.eventEmitter.emit<RecordsDeletedByQueryEvent<T>>(agentContext, {
      type: RepositoryEventTypes.RecordsDeletedByQuery,
      payload: {
        recordType: this.recordClass.type,
        query,
        count: deletedCount,
      },
    })

    return deletedCount
  }

  /** @inheritDoc {StorageService#getById} */
  public async getById(agentContext: AgentContext, id: string): Promise<T> {
    return this.getStorageService(agentContext).getById(agentContext, this.recordClass, id)
  }

  /**
   * Find record by id. Returns null if no record is found
   * @param id the id of the record to retrieve
   * @returns
   */
  public async findById(agentContext: AgentContext, id: string): Promise<T | null> {
    try {
      return await this.getStorageService(agentContext).getById(agentContext, this.recordClass, id)
    } catch (error) {
      if (error instanceof RecordNotFoundError) return null

      throw error
    }
  }

  /** @inheritDoc {StorageService#getAll} */
  public async getAll(agentContext: AgentContext): Promise<T[]> {
    return this.getStorageService(agentContext).getAll(agentContext, this.recordClass)
  }

  /** @inheritDoc {StorageService#findByQuery} */
  public async findByQuery(agentContext: AgentContext, query: Query<T>, queryOptions?: QueryOptions): Promise<T[]> {
    return this.getStorageService(agentContext).findByQuery(agentContext, this.recordClass, query, queryOptions)
  }

  /**
   * Find a single record by query. Returns null if not found.
   * @param query the query
   * @param cacheKey optional cache key to use for caching. By default query results are not cached, but if a cache key is provided
   *                  as well as the record allows caching and the agent has a cached storage service enabled it will use the cache.
   * @returns the record, or null if not found
   * @throws {RecordDuplicateError} if multiple records are found for the given query
   */
  public async findSingleByQuery(
    agentContext: AgentContext,
    query: Query<T>,
    { cacheKey }: { cacheKey?: string } = {}
  ): Promise<T | null> {
    const cache = agentContext.resolve(CacheModuleConfig)
    const useCacheStorage = cache.useCachedStorageService && this.recordClass.allowCache

    if (useCacheStorage && cacheKey) {
      // Only the id is cached per cache key. The record comes from the cached storage service, which updates keep fresh
      const recordId = await cache.cache.get<string>(agentContext, cacheKey)
      const cachedRecord = recordId ? await this.findById(agentContext, recordId) : null
      if (cachedRecord) return cachedRecord
    }

    const records = await this.findByQuery(agentContext, query)
    if (records.length > 1) {
      throw new RecordDuplicateError(`Multiple records found for given query '${JSON.stringify(query)}'`, {
        recordType: this.recordClass.type,
      })
    }

    if (records.length < 1) {
      return null
    }

    if (useCacheStorage && cacheKey) {
      await cache.cache.set(agentContext, cacheKey, records[0].id)
    }

    return records[0]
  }

  /**
   * Find a single record by query. Throws if not found
   * @param query the query
   * @returns the record
   * @throws {RecordDuplicateError} if multiple records are found for the given query
   * @throws {RecordNotFoundError} if no record is found for the given query
   */
  public async getSingleByQuery(agentContext: AgentContext, query: Query<T>): Promise<T> {
    const record = await this.findSingleByQuery(agentContext, query)

    if (!record) {
      throw new RecordNotFoundError(`No record found for given query '${JSON.stringify(query)}'`, {
        recordType: this.recordClass.type,
      })
    }

    return record
  }
}
