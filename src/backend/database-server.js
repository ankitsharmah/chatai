// Database Query Backend Server
// Run with: node src/backend/database-server.js

const express = require('express')
const cors = require('cors')
const { MongoClient } = require('mongodb')
const { InfluxDB } = require('@influxdata/influxdb-client')

const app = express()
app.use(cors())
app.use(express.json())

// ============ Configuration ============
const config = {
  mongodb: {
    uri:
      process.env.MONGODB_URI ||
      'mongodb+srv://cmms:arzr5IaiTrqZAsWo@cluster0.kgz8fmg.mongodb.net/devTestDB?retryWrites=true&w=majority&appName=Cluster0',
    database: process.env.MONGODB_DATABASE || 'devTestDB',
  },
  influxdb: {
    url: process.env.INFLUXDB_URL || 'http://34.131.142.198:8086',
    token:
      process.env.INFLUXDB_TOKEN ||
      'urenrWHn_HwwhZr2HIpl1T_M1r8xqzTIb8wG5mNapNW4kQgu6qCvb6zFbVzemwrKSpBPY4NtNBg89XwZX_A8Yw==',
    org: process.env.INFLUXDB_ORG || 'Swayatt',
    bucket: process.env.INFLUXDB_BUCKET || 'machine_data',
  },
  port: process.env.DB_SERVER_PORT || 3456,
  // Default company ID - automatically filters all database queries
  companyId: process.env.COMPANY_ID || '69158471b2cd8098891d7228',
}

// ============ MongoDB Connection ============
let mongoClient = null
let mongoDb = null

async function getMongoDb() {
  if (!mongoDb) {
    mongoClient = new MongoClient(config.mongodb.uri)
    await mongoClient.connect()
    mongoDb = mongoClient.db(config.mongodb.database)
    console.log(`✅ Connected to MongoDB: ${config.mongodb.database}`)
  }
  return mongoDb
}

// ============ InfluxDB Connection ============
let influxClient = null
let influxQueryApi = null

function getInfluxQueryApi() {
  if (!influxQueryApi) {
    influxClient = new InfluxDB({
      url: config.influxdb.url,
      token: config.influxdb.token,
    })
    influxQueryApi = influxClient.getQueryApi(config.influxdb.org)
    console.log(`✅ Connected to InfluxDB: ${config.influxdb.url}`)
  }
  return influxQueryApi
}

// ============ API Routes ============

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

// Get configuration (without sensitive data)
app.get('/api/config', (req, res) => {
  res.json({
    mongodb: {
      uri: config.mongodb.uri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@'),
      database: config.mongodb.database,
    },
    influxdb: {
      url: config.influxdb.url,
      org: config.influxdb.org,
      bucket: config.influxdb.bucket,
    },
    companyId: config.companyId,
  })
})

// Set company ID filter
app.post('/api/config/companyId', (req, res) => {
  const { companyId } = req.body
  if (companyId) {
    config.companyId = companyId
    console.log(`✅ Company ID updated to: ${companyId}`)
    res.json({ success: true, companyId })
  } else {
    res.json({ success: false, message: 'companyId is required' })
  }
})

// Get current company ID
app.get('/api/config/companyId', (req, res) => {
  res.json({ companyId: config.companyId })
})

// Test MongoDB connection
app.get('/api/test/mongodb', async (req, res) => {
  try {
    const db = await getMongoDb()
    await db.command({ ping: 1 })

    // Get list of collections
    const collections = await db.listCollections().toArray()

    res.json({
      success: true,
      message: 'MongoDB connection successful',
      database: config.mongodb.database,
      collections: collections.map((c) => c.name),
      companyId: config.companyId,
    })
  } catch (error) {
    console.error('MongoDB connection test failed:', error)
    res.json({
      success: false,
      message: error.message,
    })
  }
})

// Test InfluxDB connection
app.get('/api/test/influxdb', async (req, res) => {
  try {
    const queryApi = getInfluxQueryApi()

    // Simple query to test connection
    const results = []
    await new Promise((resolve, reject) => {
      queryApi.queryRows(`buckets()`, {
        next(row, tableMeta) {
          results.push(tableMeta.toObject(row))
        },
        error(error) {
          reject(error)
        },
        complete() {
          resolve()
        },
      })
    })

    res.json({
      success: true,
      message: 'InfluxDB connection successful',
      org: config.influxdb.org,
      buckets: results.map((r) => r.name),
    })
  } catch (error) {
    console.error('InfluxDB connection test failed:', error)
    res.json({
      success: false,
      message: error.message,
    })
  }
})

// Get MongoDB schema (collections and sample fields)
app.get('/api/schema/mongodb', async (req, res) => {
  try {
    const db = await getMongoDb()
    const collections = await db.listCollections().toArray()

    const schema = await Promise.all(
      collections.map(async (col) => {
        const collection = db.collection(col.name)
        const sample = await collection.findOne({})
        const count = await collection.countDocuments()
        return {
          name: col.name,
          fields: sample ? Object.keys(sample) : [],
          documentCount: count,
        }
      })
    )

    res.json({ success: true, collections: schema })
  } catch (error) {
    console.error('Failed to get MongoDB schema:', error)
    res.json({ success: false, message: error.message, collections: [] })
  }
})

// Get InfluxDB schema (measurements)
app.get('/api/schema/influxdb', async (req, res) => {
  try {
    const queryApi = getInfluxQueryApi()

    // Get measurements
    const measurements = []
    await new Promise((resolve, reject) => {
      queryApi.queryRows(
        `import "influxdata/influxdb/schema"
         schema.measurements(bucket: "${config.influxdb.bucket}")`,
        {
          next(row, tableMeta) {
            measurements.push(tableMeta.toObject(row)._value)
          },
          error(error) {
            reject(error)
          },
          complete() {
            resolve()
          },
        }
      )
    })

    res.json({
      success: true,
      bucket: config.influxdb.bucket,
      measurements,
    })
  } catch (error) {
    console.error('Failed to get InfluxDB schema:', error)
    res.json({
      success: false,
      message: error.message,
      measurements: [],
    })
  }
})

// Query MongoDB
app.post('/api/query/mongodb', async (req, res) => {
  const startTime = Date.now()
  const { collection, operation, filter, pipeline, projection, sort, limit } = req.body

  try {
    const db = await getMongoDb()
    const col = db.collection(collection)

    // Automatically inject companyId filter
    let effectiveFilter = filter || {}
    if (config.companyId) {
      effectiveFilter = {
        ...effectiveFilter,
        companyId: config.companyId,
      }
    }

    let result

    switch (operation) {
      case 'find':
        let cursor = col.find(effectiveFilter)
        if (projection) cursor = cursor.project(projection)
        if (sort) cursor = cursor.sort(sort)
        if (limit) cursor = cursor.limit(limit)
        result = await cursor.toArray()
        break

      case 'aggregate':
        // Inject companyId match at the beginning of pipeline
        let effectivePipeline = pipeline || []
        if (config.companyId) {
          effectivePipeline = [{ $match: { companyId: config.companyId } }, ...effectivePipeline]
        }
        result = await col.aggregate(effectivePipeline).toArray()
        break

      case 'count':
        const count = await col.countDocuments(effectiveFilter)
        result = [{ count }]
        break

      default:
        throw new Error(`Unsupported operation: ${operation}`)
    }

    console.log(`✅ MongoDB query with companyId: ${config.companyId}, results: ${result.length}`)

    res.json({
      success: true,
      data: result,
      queryType: 'mongodb',
      collection,
      operation,
      appliedCompanyId: config.companyId,
      executionTime: Date.now() - startTime,
    })
  } catch (error) {
    console.error('MongoDB query failed:', error)
    res.json({
      success: false,
      data: [],
      error: error.message,
      queryType: 'mongodb',
      executionTime: Date.now() - startTime,
    })
  }
})

// Query InfluxDB
app.post('/api/query/influxdb', async (req, res) => {
  const startTime = Date.now()
  const { fluxQuery } = req.body

  try {
    const queryApi = getInfluxQueryApi()
    const result = []

    // Inject companyId filter into Flux query if configured
    let effectiveQuery = fluxQuery
    if (config.companyId && !fluxQuery.includes('companyId')) {
      // Insert companyId filter after the range statement
      effectiveQuery = fluxQuery.replace(
        /(\|>\s*range\([^)]+\))/,
        `$1\n  |> filter(fn: (r) => r["companyId"] == "${config.companyId}")`
      )
    }

    console.log(`✅ InfluxDB query with companyId: ${config.companyId}`)

    await new Promise((resolve, reject) => {
      queryApi.queryRows(effectiveQuery, {
        next(row, tableMeta) {
          result.push(tableMeta.toObject(row))
        },
        error(error) {
          reject(error)
        },
        complete() {
          resolve()
        },
      })
    })

    res.json({
      success: true,
      data: result,
      queryType: 'influxdb',
      appliedCompanyId: config.companyId,
      executionTime: Date.now() - startTime,
    })
  } catch (error) {
    console.error('InfluxDB query failed:', error)
    res.json({
      success: false,
      data: [],
      error: error.message,
      queryType: 'influxdb',
      executionTime: Date.now() - startTime,
    })
  }
})

// Natural language query endpoint - AI decides which DB to query
app.post('/api/query/natural', async (req, res) => {
  const { question, context } = req.body

  // Return schema info to help AI decide
  try {
    const db = await getMongoDb()
    const collections = await db.listCollections().toArray()

    const mongoSchema = await Promise.all(
      collections.slice(0, 10).map(async (col) => {
        const collection = db.collection(col.name)
        const sample = await collection.findOne({})
        return {
          name: col.name,
          fields: sample ? Object.keys(sample).slice(0, 20) : [],
        }
      })
    )

    res.json({
      success: true,
      question,
      availableData: {
        mongodb: {
          database: config.mongodb.database,
          collections: mongoSchema,
        },
        influxdb: {
          bucket: config.influxdb.bucket,
          org: config.influxdb.org,
        },
      },
      suggestion: determineDatabaseSuggestion(question),
    })
  } catch (error) {
    res.json({
      success: false,
      message: error.message,
    })
  }
})

// Helper to suggest which database based on question keywords
function determineDatabaseSuggestion(question) {
  const q = question.toLowerCase()

  // Time-series indicators -> InfluxDB
  const timeSeriesKeywords = [
    'temperature',
    'pressure',
    'sensor',
    'reading',
    'metric',
    'last hour',
    'last day',
    'trend',
    'average',
    'over time',
    'time series',
    'real-time',
    'current value',
    'history',
  ]

  // Document/config indicators -> MongoDB
  const documentKeywords = [
    'configuration',
    'config',
    'settings',
    'machine info',
    'list all',
    'details',
    'status',
    'error log',
    'event',
    'user',
    'account',
    'record',
  ]

  const hasTimeSeries = timeSeriesKeywords.some((kw) => q.includes(kw))
  const hasDocument = documentKeywords.some((kw) => q.includes(kw))

  if (hasTimeSeries && !hasDocument) {
    return { database: 'influxdb', confidence: 'high' }
  } else if (hasDocument && !hasTimeSeries) {
    return { database: 'mongodb', confidence: 'high' }
  } else if (hasTimeSeries && hasDocument) {
    return { database: 'both', confidence: 'medium' }
  }

  return { database: 'mongodb', confidence: 'low' }
}

// ============ Start Server ============
app.listen(config.port, () => {
  console.log(`
🚀 Database Query Server running on http://localhost:${config.port}

Available endpoints:
  GET  /api/health          - Health check
  GET  /api/config          - Get configuration
  GET  /api/test/mongodb    - Test MongoDB connection
  GET  /api/test/influxdb   - Test InfluxDB connection
  GET  /api/schema/mongodb  - Get MongoDB collections schema
  GET  /api/schema/influxdb - Get InfluxDB measurements
  POST /api/query/mongodb   - Execute MongoDB query
  POST /api/query/influxdb  - Execute InfluxDB query
  POST /api/query/natural   - Natural language query helper
  `)

  // Test connections on startup
  getMongoDb().catch((err) => console.error('❌ MongoDB connection failed:', err.message))
  try {
    getInfluxQueryApi()
  } catch (err) {
    console.error('❌ InfluxDB connection failed:', err.message)
  }
})

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\nShutting down...')
  if (mongoClient) {
    await mongoClient.close()
    console.log('MongoDB connection closed')
  }
  process.exit(0)
})

module.exports = app
