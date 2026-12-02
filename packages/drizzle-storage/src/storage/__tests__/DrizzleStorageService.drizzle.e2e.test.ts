import {
  Agent,
  AgentContext,
  GenericRecord,
  RecordDecodingError,
  RecordDuplicateError,
  RecordNotFoundError,
  type TagsBase,
} from '@credo-ts/core'
import { agentDependencies } from '@credo-ts/node'
import { GenericRecordsRepository } from '../../../../core/src/modules/generic-records/repository/GenericRecordsRepository'
import {
  createDrizzlePostgresTestDatabase,
  type DrizzlePostgresTestDatabase,
  inMemoryDrizzleSqliteDatabase,
  pushDrizzleSchema,
} from '../../../tests/testDatabase'
import { coreBundle } from '../../core/bundle'
import { genericRecord as postgresGenericRecord } from '../../core/generic-record/postgres'
import { genericRecord as sqliteGenericRecord } from '../../core/generic-record/sqlite'
import { type DrizzleDatabase, isDrizzlePostgresDatabase } from '../../DrizzleDatabase'
import { DrizzleStorageModule } from '../../DrizzleStorageModule'

describe.each(['postgres', 'sqlite'] as const)('DrizzleStorageService with %s', (drizzleDialect) => {
  let postgresDatabase: DrizzlePostgresTestDatabase | undefined
  let database: DrizzleDatabase
  let agent: Agent
  let drizzleModule: DrizzleStorageModule

  beforeAll(async () => {
    if (drizzleDialect === 'postgres') {
      postgresDatabase = await createDrizzlePostgresTestDatabase()
    }

    database = postgresDatabase?.drizzle ?? (await inMemoryDrizzleSqliteDatabase())
    drizzleModule = new DrizzleStorageModule({
      database,
      bundles: [coreBundle],
    })

    agent = new Agent({
      dependencies: agentDependencies,
      modules: {
        storage: drizzleModule,
      },
    })

    await pushDrizzleSchema(drizzleModule)
    await agent.initialize()
  })

  afterAll(async () => {
    await postgresDatabase?.teardown()
  })

  test('throws RecordDuplicateError when record already exists', async () => {
    const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

    await genericRecordsRepository.save(
      agent.context,
      new GenericRecord({
        content: { hey: 'there' },
        id: 'one',
      })
    )

    await expect(
      genericRecordsRepository.save(
        agent.context,
        new GenericRecord({
          content: { hey: 'there' },
          id: 'one',
        })
      )
    ).rejects.toThrow(RecordDuplicateError)
  })

  test('throws RecordNotFound when record does not exist', async () => {
    const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

    await expect(genericRecordsRepository.getById(agent.context, 'not-existent')).rejects.toThrow(RecordNotFoundError)
    await expect(genericRecordsRepository.deleteById(agent.context, 'not-existent')).rejects.toThrow(
      RecordNotFoundError
    )
    await expect(
      genericRecordsRepository.update(agent.context, new GenericRecord({ id: 'not-existent', content: {} }))
    ).rejects.toThrow(RecordNotFoundError)
  })

  test('does not store a record that fails to encode', async () => {
    const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

    await expect(
      genericRecordsRepository.save(
        agent.context,
        new GenericRecord({ id: 'invalid-save', content: 'not-an-object' as unknown as Record<string, unknown> })
      )
    ).rejects.toThrow()
    await expect(genericRecordsRepository.findById(agent.context, 'invalid-save')).resolves.toBeNull()
  })

  test('throws RecordDecodingError when a stored record fails to decode', async () => {
    const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

    // Inserted directly, as the storage service doesn't store invalid records
    const values = {
      contextCorrelationId: agent.context.contextCorrelationId,
      id: 'invalid',
      createdAt: new Date(),
      updatedAt: new Date(),
      content: 'not-an-object' as unknown as Record<string, unknown>,
    }
    if (isDrizzlePostgresDatabase(database)) {
      await database.insert(postgresGenericRecord).values(values)
    } else {
      await database.insert(sqliteGenericRecord).values(values)
    }

    const error = await genericRecordsRepository.getById(agent.context, 'invalid').catch((error) => error)
    expect(error).toBeInstanceOf(RecordDecodingError)
    expect(error).toMatchObject({ recordType: 'GenericRecord', recordId: 'invalid' })
  })

  describe('deleteByQuery', () => {
    const save = async (tags: TagsBase, agentContext = agent.context) => {
      const record = new GenericRecord({ content: {}, tags })
      await agent.context.resolve(GenericRecordsRepository).save(agentContext, record)
      return record
    }

    const remainingIds = async (test: string) =>
      (await agent.context.resolve(GenericRecordsRepository).findByQuery(agent.context, { test }))
        .map((record) => record.id)
        .sort()

    test('only deletes the records that match the query', async () => {
      await save({ test: 'simple', myTag: 'foo' })
      await save({ test: 'simple', myTag: 'foo' })
      const kept = await save({ test: 'simple', myTag: 'bar' })

      expect(
        await agent.context
          .resolve(GenericRecordsRepository)
          .deleteByQuery(agent.context, { test: 'simple', myTag: 'foo' })
      ).toBe(2)

      expect(await remainingIds('simple')).toEqual([kept.id])
    })

    test('deletes records using $and statements', async () => {
      await save({ test: 'and', myTag: 'foo', anotherTag: 'bar' })
      const kept = await save({ test: 'and', myTag: 'foo', anotherTag: 'notbar' })

      expect(
        await agent.context
          .resolve(GenericRecordsRepository)
          .deleteByQuery(agent.context, { $and: [{ test: 'and' }, { myTag: 'foo' }, { anotherTag: 'bar' }] })
      ).toBe(1)

      expect(await remainingIds('and')).toEqual([kept.id])
    })

    test('deletes records using $or statements', async () => {
      await save({ test: 'or', myTag: 'foo' })
      await save({ test: 'or', anotherTag: 'bar' })
      const kept = await save({ test: 'or', myTag: 'notfoo' })

      expect(
        await agent.context
          .resolve(GenericRecordsRepository)
          .deleteByQuery(agent.context, { test: 'or', $or: [{ myTag: 'foo' }, { anotherTag: 'bar' }] })
      ).toBe(2)

      expect(await remainingIds('or')).toEqual([kept.id])
    })

    test('does not delete matching records of another agent context', async () => {
      const otherContext = new AgentContext({
        dependencyManager: agent.dependencyManager,
        contextCorrelationId: 'other-context',
      })
      await drizzleModule.onProvisionContext(otherContext)
      const kept = await save({ test: 'context' }, otherContext)
      await save({ test: 'context' })

      expect(
        await agent.context.resolve(GenericRecordsRepository).deleteByQuery(agent.context, { test: 'context' })
      ).toBe(1)

      expect(await remainingIds('context')).toEqual([])
      expect(
        (await agent.context.resolve(GenericRecordsRepository).findByQuery(otherContext, { test: 'context' })).map(
          (record) => record.id
        )
      ).toEqual([kept.id])
    })
  })

  describe('updateByIdWithLock', () => {
    test('successfully updates a record using the callback', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

      const originalRecord = new GenericRecord({
        content: { counter: 0 },
        id: 'update-with-lock-1',
      })
      await genericRecordsRepository.save(agent.context, originalRecord)

      const originalUpdatedAt = originalRecord.updatedAt

      const updatedRecord = await genericRecordsRepository.updateByIdWithLock(
        agent.context,
        'update-with-lock-1',
        async (record) => {
          record.content = { counter: 1 }
          return record
        }
      )

      expect(updatedRecord.content).toEqual({ counter: 1 })
      expect(updatedRecord.updatedAt?.getTime()).toBeGreaterThanOrEqual(originalUpdatedAt?.getTime() ?? 0)
    })

    test('returns the updated record with new updatedAt timestamp', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

      const originalRecord = new GenericRecord({
        content: { value: 'original' },
        id: 'update-with-lock-2',
      })
      await genericRecordsRepository.save(agent.context, originalRecord)

      const originalUpdatedAt = originalRecord.updatedAt

      const updatedRecord = await genericRecordsRepository.updateByIdWithLock(
        agent.context,
        'update-with-lock-2',
        async (record) => {
          record.content = { value: 'modified' }
          return record
        }
      )

      expect(updatedRecord.id).toBe('update-with-lock-2')
      expect(updatedRecord.content).toEqual({ value: 'modified' })
      expect(updatedRecord.updatedAt?.getTime()).toBeGreaterThanOrEqual(originalUpdatedAt?.getTime() ?? 0)
    })

    test('throws RecordNotFoundError when record does not exist', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

      await expect(
        genericRecordsRepository.updateByIdWithLock(agent.context, 'non-existent-id', async (record) => {
          record.content = { modified: true }
          return record
        })
      ).rejects.toThrow(RecordNotFoundError)
    })

    test('rethrows an error from the callback as is, without updating the record', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)
      await genericRecordsRepository.save(
        agent.context,
        new GenericRecord({ content: { value: 'original' }, id: 'update-with-lock-error' })
      )
      const error = new Error('Not allowed')

      await expect(
        genericRecordsRepository.updateByIdWithLock(agent.context, 'update-with-lock-error', async (record) => {
          record.content = { value: 'not-stored' }
          throw error
        })
      ).rejects.toBe(error)

      const record = await genericRecordsRepository.getById(agent.context, 'update-with-lock-error')
      expect(record.content).toEqual({ value: 'original' })
    })

    test('handles complex update operations in callback', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

      const originalRecord = new GenericRecord({
        content: { items: ['a', 'b'], count: 2 },
        id: 'update-with-lock-3',
      })
      await genericRecordsRepository.save(agent.context, originalRecord)

      const updatedRecord = await genericRecordsRepository.updateByIdWithLock(
        agent.context,
        'update-with-lock-3',
        async (record) => {
          record.content = {
            items: ['a', 'b', 'c'],
            count: 3,
          }
          return record
        }
      )

      expect(updatedRecord.content).toEqual({ items: ['a', 'b', 'c'], count: 3 })
    })

    test('updates updatedAt timestamp', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

      const originalRecord = new GenericRecord({
        content: { data: 'test' },
        id: 'update-with-lock-5',
        // In the past, so the update always gets a later updatedAt
        createdAt: new Date('2020-01-01T00:00:00Z'),
      })
      await genericRecordsRepository.save(agent.context, originalRecord)

      const originalUpdatedAt = originalRecord.updatedAt?.getTime()

      const updatedRecord = await genericRecordsRepository.updateByIdWithLock(
        agent.context,
        'update-with-lock-5',
        async (record) => {
          record.content = { data: 'modified' }
          return record
        }
      )

      expect(updatedRecord.updatedAt?.getTime()).toBeGreaterThan(originalUpdatedAt ?? Infinity)
    })

    test('callback receives current record state', async () => {
      const genericRecordsRepository = agent.context.resolve(GenericRecordsRepository)

      const originalRecord = new GenericRecord({
        content: { counter: 5, name: 'test' },
        id: 'update-with-lock-6',
      })
      await genericRecordsRepository.save(agent.context, originalRecord)

      let receivedContent: unknown

      const updatedRecord = await genericRecordsRepository.updateByIdWithLock(
        agent.context,
        'update-with-lock-6',
        async (record) => {
          receivedContent = record.content
          record.content = { ...record.content, counter: 10 }
          return record
        }
      )

      expect(receivedContent).toEqual({ counter: 5, name: 'test' })
      expect(updatedRecord.content).toEqual({ counter: 10, name: 'test' })
    })
  })
})
