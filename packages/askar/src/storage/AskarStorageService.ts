import type {
  AgentContext,
  BaseRecord,
  BaseRecordConstructor,
  Query,
  QueryOptions,
  StorageService,
} from '@credo-ts/core'
import {
  CredoError,
  injectable,
  JsonTransformer,
  RecordDecodingError,
  RecordDuplicateError,
  RecordNotFoundError,
} from '@credo-ts/core'
import { Scan, Session } from '@openwallet-foundation/askar-shared'

import { AskarModuleConfig } from '../AskarModuleConfig'
import { AskarStoreManager } from '../AskarStoreManager'
import { AskarError } from '../error'
import { AskarErrorCode, isAskarError } from '../utils/askarError'
import { askarQueryFromSearchQuery, recordToInstance, transformFromRecordTagValues } from './utils'

@injectable()
export class AskarStorageService<T extends BaseRecord> implements StorageService<T> {
  public readonly supportsCursorPagination = false

  public constructor(private askarStoreManager: AskarStoreManager) {}

  private withSession<Return>(agentContext: AgentContext, callback: (session: Session) => Return) {
    return this.askarStoreManager.withSession(agentContext, callback)
  }

  private withTransaction<Return>(agentContext: AgentContext, callback: (session: Session) => Return) {
    return this.askarStoreManager.withTransaction(agentContext, callback)
  }

  /** @inheritDoc */
  public async save(agentContext: AgentContext, record: T) {
    record.updatedAt = new Date()

    const value = JsonTransformer.serialize(record)
    const tags = transformFromRecordTagValues(record.getTags()) as Record<string, string>

    try {
      await this.withSession(agentContext, (session) =>
        session.insert({ category: record.type, name: record.id, value, tags })
      )
    } catch (error) {
      if (isAskarError(error, AskarErrorCode.Duplicate)) {
        throw new RecordDuplicateError(`Record with id ${record.id} already exists`, { recordType: record.type })
      }

      throw new AskarError('Error saving record', { cause: error })
    }
  }

  /** @inheritDoc */
  public async update(agentContext: AgentContext, record: T): Promise<void> {
    record.updatedAt = new Date()

    const value = JsonTransformer.serialize(record)
    const tags = transformFromRecordTagValues(record.getTags()) as Record<string, string>

    try {
      await this.withSession(agentContext, (session) =>
        session.replace({ category: record.type, name: record.id, value, tags })
      )
    } catch (error) {
      if (isAskarError(error, AskarErrorCode.NotFound)) {
        throw new RecordNotFoundError(`record with id ${record.id} not found.`, {
          recordType: record.type,
          cause: error,
        })
      }

      throw new AskarError('Error updating record', { cause: error })
    }
  }

  /**
   * Update the record by id with a lock based on the value returned in `updateCallback`.
   *
   * NOTE that this has no effect when SQLite is used, as SQLite does not support row level
   * locking
   */
  public async updateByIdWithLock(
    agentContext: AgentContext,
    recordClass: BaseRecordConstructor<T>,
    id: string,
    updateCallback: (record: T) => Promise<T>
  ): Promise<T> {
    let callbackError: unknown
    try {
      const updatedRecord = await this.withTransaction(agentContext, async (session) => {
        const record = await session.fetch({ category: recordClass.type, name: id, forUpdate: true })

        if (!record) {
          throw new RecordNotFoundError(`record with id ${id} not found.`, {
            recordType: recordClass.type,
          })
        }

        const recordInstance = recordToInstance(record, recordClass)
        let updatedRecord: T
        try {
          updatedRecord = await updateCallback(recordInstance)
        } catch (error) {
          callbackError = error
          throw error
        }

        updatedRecord.updatedAt = new Date()
        const value = JsonTransformer.serialize(updatedRecord)
        const tags = transformFromRecordTagValues(updatedRecord.getTags()) as Record<string, string>

        await session.replace({ category: updatedRecord.type, name: updatedRecord.id, value, tags })

        return updatedRecord
      })
      return updatedRecord
    } catch (error) {
      if (error instanceof CredoError || error === callbackError) throw error
      throw new AskarError('Error updating record', { cause: error })
    }
  }

  /** @inheritDoc */
  public async delete(agentContext: AgentContext, record: T) {
    try {
      await this.withSession(agentContext, (session) => session.remove({ category: record.type, name: record.id }))
    } catch (error) {
      if (isAskarError(error, AskarErrorCode.NotFound)) {
        throw new RecordNotFoundError(`record with id ${record.id} not found.`, {
          recordType: record.type,
          cause: error,
        })
      }
      throw new AskarError('Error deleting record', { cause: error })
    }
  }

  /** @inheritDoc */
  public async deleteById(
    agentContext: AgentContext,
    recordClass: BaseRecordConstructor<T>,
    id: string
  ): Promise<void> {
    try {
      await this.withSession(agentContext, (session) => session.remove({ category: recordClass.type, name: id }))
    } catch (error) {
      if (isAskarError(error, AskarErrorCode.NotFound)) {
        throw new RecordNotFoundError(`record with id ${id} not found.`, {
          recordType: recordClass.type,
          cause: error,
        })
      }
      throw new AskarError('Error deleting record', { cause: error })
    }
  }

  /** @inheritDoc */
  public async deleteByQuery(
    agentContext: AgentContext,
    recordClass: BaseRecordConstructor<T>,
    query: Query<T>
  ): Promise<number> {
    const askarQuery = askarQueryFromSearchQuery(query)

    try {
      // Calls askar directly, as Session.removeAll drops the number of removed records
      return await this.withSession(agentContext, (session) => {
        if (!session.handle) throw new CredoError('Cannot delete records by query with a closed session')

        return agentContext.resolve(AskarModuleConfig).askar.sessionRemoveAll({
          sessionHandle: session.handle,
          category: recordClass.type,
          tagFilter: askarQuery,
        })
      })
    } catch (error) {
      throw new AskarError(`Error deleting records ${recordClass.name} by query`, { cause: error })
    }
  }

  /** @inheritDoc */
  public async getById(agentContext: AgentContext, recordClass: BaseRecordConstructor<T>, id: string): Promise<T> {
    try {
      const record = await this.withSession(agentContext, (session) =>
        session.fetch({ category: recordClass.type, name: id })
      )
      if (!record) {
        throw new RecordNotFoundError(`record with id ${id} not found.`, {
          recordType: recordClass.type,
        })
      }
      return recordToInstance(record, recordClass)
    } catch (error) {
      if (error instanceof RecordNotFoundError || error instanceof RecordDecodingError) throw error
      throw new AskarError(`Error getting record ${recordClass.name}`, { cause: error })
    }
  }

  /** @inheritDoc */
  public async getAll(agentContext: AgentContext, recordClass: BaseRecordConstructor<T>): Promise<T[]> {
    try {
      const records = await this.withSession(agentContext, (session) =>
        session.fetchAll({ category: recordClass.type })
      )

      const instances = []
      for (const record of records) {
        instances.push(recordToInstance(record, recordClass))
      }
      return instances
    } catch (error) {
      if (error instanceof RecordDecodingError) throw error
      throw new AskarError(`Error getting all records ${recordClass.name}. ${error.message}`, { cause: error })
    }
  }

  /** @inheritDoc */
  public async findByQuery(
    agentContext: AgentContext,
    recordClass: BaseRecordConstructor<T>,
    query: Query<T>,
    queryOptions?: QueryOptions
  ): Promise<T[]> {
    const askarQuery = askarQueryFromSearchQuery(query)

    const { store, profile } = await this.askarStoreManager.getInitializedStoreWithProfile(agentContext)
    const isPaginated = queryOptions?.offset !== undefined || queryOptions?.limit !== undefined
    const scan = new Scan({
      category: recordClass.type,
      store,
      tagFilter: askarQuery,
      profile,
      offset: queryOptions?.offset,
      limit: queryOptions?.limit,
      // Unordered rows let pages skip or repeat records. Askar's row id follows insertion order.
      orderBy: isPaginated ? 'id' : undefined,
    })

    const instances = []
    try {
      const records = await scan.fetchAll()
      for (const record of records) {
        instances.push(recordToInstance(record, recordClass))
      }
      return instances
    } catch (error) {
      if (error instanceof RecordDecodingError) throw error
      // The scan runs outside the session, which logs the other store failures
      agentContext.config.logger.error('Error executing query', { error })
      throw new AskarError(`Error executing query. ${error.message}`, { cause: error })
    }
  }
}
