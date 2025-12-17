import { ipcMain } from 'electron'
import { MongoClient, Db } from 'mongodb'
import { InfluxDB, QueryApi } from '@influxdata/influxdb-client'
import { getLogger } from '../util'

const log = getLogger('database-query')

// ============ Configuration ============
// Update these with your actual database connection details

interface DatabaseConfig {
  mongodb: {
    uri: string
    database: string
    enabled: boolean
  }
  influxdb: {
    url: string
    token: string
    org: string
    bucket: string
    enabled: boolean
  }
  companyId: string // Company ID for filtering all queries
}

// Default configuration - you can update these or load from settings
const config: DatabaseConfig = {
  mongodb: {
    uri:
      process.env.MONGODB_URI ||
      'mongodb+srv://cmms:arzr5IaiTrqZAsWo@cluster0.kgz8fmg.mongodb.net/devTestDB?retryWrites=true&w=majority&appName=Cluster0',
    database: process.env.MONGODB_DATABASE || 'devTestDB',
    enabled: true,
  },
  influxdb: {
    url: process.env.INFLUXDB_URL || 'http://34.131.142.198:8086',
    token:
      process.env.INFLUXDB_TOKEN ||
      'urenrWHn_HwwhZr2HIpl1T_M1r8xqzTIb8wG5mNapNW4kQgu6qCvb6zFbVzemwrKSpBPY4NtNBg89XwZX_A8Yw==',
    org: process.env.INFLUXDB_ORG || 'Swayatt',
    bucket: process.env.INFLUXDB_BUCKET || 'machine_data',
    enabled: true,
  },
  // Default company ID - automatically filters all database queries
  companyId: process.env.COMPANY_ID || '69158471b2cd8098891d7228',
}

// ============ MongoDB Connection ============
let mongoClient: MongoClient | null = null
let mongoDb: Db | null = null

async function getMongoDb(): Promise<Db> {
  if (!mongoDb) {
    mongoClient = new MongoClient(config.mongodb.uri)
    await mongoClient.connect()
    mongoDb = mongoClient.db(config.mongodb.database)
    log.info(`Connected to MongoDB: ${config.mongodb.database}`)
  }
  return mongoDb
}

// ============ InfluxDB Connection ============
let influxClient: InfluxDB | null = null
let influxQueryApi: QueryApi | null = null

function getInfluxQueryApi(): QueryApi {
  if (!influxQueryApi) {
    influxClient = new InfluxDB({
      url: config.influxdb.url,
      token: config.influxdb.token,
    })
    influxQueryApi = influxClient.getQueryApi(config.influxdb.org)
    log.info(`Connected to InfluxDB: ${config.influxdb.url}`)
  }
  return influxQueryApi
}

// ============ Database Schema Discovery ============
// This helps the AI understand what data is available

export interface DatabaseSchema {
  mongodb: {
    collections: Array<{
      name: string
      sampleFields: string[]
      description?: string
    }>
  }
  influxdb: {
    measurements: Array<{
      name: string
      tags: string[]
      fields: string[]
      description?: string
    }>
  }
}

async function discoverMongoSchema(): Promise<DatabaseSchema['mongodb']> {
  try {
    const db = await getMongoDb()
    const collections = await db.listCollections().toArray()

    const collectionSchemas = await Promise.all(
      collections.map(async (col) => {
        const collection = db.collection(col.name)
        const sample = await collection.findOne({})
        const sampleFields = sample ? Object.keys(sample) : []
        return {
          name: col.name,
          sampleFields,
        }
      })
    )

    return { collections: collectionSchemas }
  } catch (error) {
    log.error('Failed to discover MongoDB schema:', error)
    return { collections: [] }
  }
}

async function discoverInfluxSchema(): Promise<DatabaseSchema['influxdb']> {
  // For InfluxDB, you may need to customize this based on your schema
  // This is a placeholder that returns predefined measurements
  return {
    measurements: [
      {
        name: 'machine_metrics',
        tags: ['machine_id', 'location', 'type'],
        fields: ['temperature', 'pressure', 'vibration', 'power_consumption'],
        description: 'Real-time machine sensor data',
      },
      {
        name: 'machine_status',
        tags: ['machine_id', 'location'],
        fields: ['status', 'uptime', 'error_code'],
        description: 'Machine operational status',
      },
      // Add more measurements as per your schema
    ],
  }
}

// ============ Query Execution ============

export interface QueryResult {
  success: boolean
  data: any[]
  error?: string
  queryType: 'mongodb' | 'influxdb'
  query: string
  executionTime: number
}

async function executeMongoQuery(query: {
  collection: string
  operation: 'find' | 'aggregate' | 'count'
  filter?: Record<string, any>
  pipeline?: Record<string, any>[]
  projection?: Record<string, any>
  sort?: Record<string, any>
  limit?: number
}): Promise<QueryResult> {
  const startTime = Date.now()

  try {
    const db = await getMongoDb()
    const collection = db.collection(query.collection)

    // Automatically inject companyId filter for all queries
    let effectiveFilter = query.filter || {}
    if (config.companyId) {
      effectiveFilter = {
        ...effectiveFilter,
        companyId: config.companyId,
      }
    }

    let result: any[]

    switch (query.operation) {
      case 'find':
        let cursor = collection.find(effectiveFilter)
        if (query.projection) cursor = cursor.project(query.projection)
        if (query.sort) cursor = cursor.sort(query.sort)
        if (query.limit) cursor = cursor.limit(query.limit)
        result = await cursor.toArray()
        break

      case 'aggregate':
        // Inject companyId match at the beginning of pipeline
        let effectivePipeline = query.pipeline || []
        if (config.companyId) {
          effectivePipeline = [{ $match: { companyId: config.companyId } }, ...effectivePipeline]
        }
        result = await collection.aggregate(effectivePipeline).toArray()
        break

      case 'count':
        const count = await collection.countDocuments(effectiveFilter)
        result = [{ count }]
        break

      default:
        throw new Error(`Unsupported operation: ${query.operation}`)
    }

    log.info(`MongoDB query executed with companyId filter: ${config.companyId}`)

    return {
      success: true,
      data: result,
      queryType: 'mongodb',
      query: JSON.stringify({ ...query, appliedCompanyId: config.companyId }),
      executionTime: Date.now() - startTime,
    }
  } catch (error: any) {
    log.error('MongoDB query failed:', error)
    return {
      success: false,
      data: [],
      error: error.message,
      queryType: 'mongodb',
      query: JSON.stringify(query),
      executionTime: Date.now() - startTime,
    }
  }
}

async function executeInfluxQuery(fluxQuery: string): Promise<QueryResult> {
  const startTime = Date.now()

  try {
    const queryApi = getInfluxQueryApi()
    const result: any[] = []

    // Inject companyId filter into Flux query if configured
    let effectiveQuery = fluxQuery
    if (config.companyId && !fluxQuery.includes('companyId')) {
      // Insert companyId filter after the range statement
      effectiveQuery = fluxQuery.replace(
        /(\|>\s*range\([^)]+\))/,
        `$1\n  |> filter(fn: (r) => r["companyId"] == "${config.companyId}")`
      )
    }

    log.info(`InfluxDB query with companyId filter: ${config.companyId}`)

    await new Promise<void>((resolve, reject) => {
      queryApi.queryRows(effectiveQuery, {
        next(row, tableMeta) {
          const record = tableMeta.toObject(row)
          result.push(record)
        },
        error(error) {
          reject(error)
        },
        complete() {
          resolve()
        },
      })
    })

    return {
      success: true,
      data: result,
      queryType: 'influxdb',
      query: effectiveQuery,
      executionTime: Date.now() - startTime,
    }
  } catch (error: any) {
    log.error('InfluxDB query failed:', error)
    return {
      success: false,
      data: [],
      error: error.message,
      queryType: 'influxdb',
      query: fluxQuery,
      executionTime: Date.now() - startTime,
    }
  }
}

// ============ Natural Language Query Processing ============
// Helper to convert natural language hints to actual queries

export interface NLQueryRequest {
  userQuery: string
  targetDatabase: 'mongodb' | 'influxdb' | 'auto'
  context?: string
}

// ============ IPC Handlers Registration ============

export function registerDatabaseQueryHandlers() {
  // Get database schema for AI context
  ipcMain.handle('db:getSchema', async () => {
    try {
      const [mongoSchema, influxSchema] = await Promise.all([
        config.mongodb.enabled ? discoverMongoSchema() : { collections: [] },
        config.influxdb.enabled ? discoverInfluxSchema() : { measurements: [] },
      ])

      return {
        mongodb: mongoSchema,
        influxdb: influxSchema,
        config: {
          mongodbEnabled: config.mongodb.enabled,
          influxdbEnabled: config.influxdb.enabled,
          companyId: config.companyId, // Include companyId for AI context
        },
      }
    } catch (error: any) {
      log.error('Failed to get database schema:', error)
      throw error
    }
  })

  // Set company ID filter
  ipcMain.handle('db:setCompanyId', async (_event, companyId: string) => {
    config.companyId = companyId
    log.info(`Company ID updated to: ${companyId}`)
    return { success: true, companyId }
  })

  // Get current company ID
  ipcMain.handle('db:getCompanyId', async () => {
    return config.companyId
  })

  // Execute MongoDB query
  ipcMain.handle('db:mongoQuery', async (_event, query) => {
    if (!config.mongodb.enabled) {
      throw new Error('MongoDB is not enabled')
    }
    return executeMongoQuery(query)
  })

  // Execute InfluxDB query
  ipcMain.handle('db:influxQuery', async (_event, fluxQuery: string) => {
    if (!config.influxdb.enabled) {
      throw new Error('InfluxDB is not enabled')
    }
    return executeInfluxQuery(fluxQuery)
  })

  // Update database configuration
  ipcMain.handle('db:updateConfig', async (_event, newConfig: Partial<DatabaseConfig>) => {
    if (newConfig.mongodb) {
      Object.assign(config.mongodb, newConfig.mongodb)
      // Reset connection to use new config
      if (mongoClient) {
        await mongoClient.close()
        mongoClient = null
        mongoDb = null
      }
    }
    if (newConfig.influxdb) {
      Object.assign(config.influxdb, newConfig.influxdb)
      // Reset connection
      influxClient = null
      influxQueryApi = null
    }
    return { success: true }
  })

  // Get current configuration (without sensitive data)
  ipcMain.handle('db:getConfig', async () => {
    return {
      mongodb: {
        uri: config.mongodb.uri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@'), // Hide credentials
        database: config.mongodb.database,
        enabled: config.mongodb.enabled,
      },
      influxdb: {
        url: config.influxdb.url,
        org: config.influxdb.org,
        bucket: config.influxdb.bucket,
        enabled: config.influxdb.enabled,
        // Token is hidden
      },
    }
  })

  // Test database connections
  ipcMain.handle('db:testConnection', async (_event, dbType: 'mongodb' | 'influxdb') => {
    try {
      if (dbType === 'mongodb') {
        const db = await getMongoDb()
        await db.command({ ping: 1 })
        return { success: true, message: 'MongoDB connection successful' }
      } else {
        const queryApi = getInfluxQueryApi()
        // Simple health check query
        await new Promise<void>((resolve, reject) => {
          queryApi.queryRows('buckets()', {
            next() {},
            error(e) {
              reject(e)
            },
            complete() {
              resolve()
            },
          })
        })
        return { success: true, message: 'InfluxDB connection successful' }
      }
    } catch (error: any) {
      return { success: false, message: error.message }
    }
  })

  log.info('Database query handlers registered')
}

// Cleanup on app exit
export async function closeDatabaseConnections() {
  if (mongoClient) {
    await mongoClient.close()
    log.info('MongoDB connection closed')
  }
}
