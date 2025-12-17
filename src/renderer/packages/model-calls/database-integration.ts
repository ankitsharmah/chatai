/**
 * Database Query Integration for Stream Text
 *
 * This module provides integration between the chat interface and
 * MongoDB/InfluxDB databases for machine data queries.
 *
 * Features:
 * - Automatic companyId filtering for all queries
 * - Intelligent database selection based on user query
 * - Multi-step reasoning for accurate data retrieval
 */

import type { Message, MessageToolCallPart } from 'src/shared/types'
import type { ModelInterface } from '../../../shared/models/types'
import { generateText } from '.'
import { sequenceMessages, getMessageText } from '@/utils/message'
import * as settingActions from '@/stores/settingActions'
import {
  getDatabaseSchema,
  executeMongoQuery,
  executeInfluxQuery,
  constructDatabaseSearchAction,
  constructDatabaseQuerySystemPrompt,
  formatDatabaseResults,
  answerWithDatabaseResults,
  type DatabaseSchema,
  type QueryResult,
} from '../database-query'

// Cache for database schema
let cachedSchema: DatabaseSchema | null = null
let schemaCacheTime = 0
const SCHEMA_CACHE_TTL = 5 * 60 * 1000 // 5 minutes

async function getCachedDatabaseSchema(): Promise<DatabaseSchema | null> {
  const now = Date.now()
  if (!cachedSchema || now - schemaCacheTime > SCHEMA_CACHE_TTL) {
    cachedSchema = await getDatabaseSchema()
    schemaCacheTime = now
  }
  return cachedSchema
}

/**
 * Check if database querying is available
 */
export async function isDatabaseQueryAvailable(): Promise<boolean> {
  const schema = await getCachedDatabaseSchema()
  return !!(schema?.config?.mongodbEnabled || schema?.config?.influxdbEnabled)
}

/**
 * Determine if a user query needs database access using AI
 * Uses multi-step reasoning to accurately classify the query
 */
export async function databaseSearchByPromptEngineering(
  model: ModelInterface,
  messages: Message[],
  schema: DatabaseSchema
): Promise<{
  action: 'proceed' | 'query_mongodb' | 'query_influxdb' | 'query_both'
  reason?: string
  suggestedQuery?: string
  mongoCollections?: string[]
  influxMeasurements?: string[]
} | null> {
  const language = settingActions.getLanguage()

  // Enhanced system prompt for better decision making
  const systemPrompt = `You are an intelligent database query analyzer. Your job is to analyze user queries and determine if they require database access.

**Available Databases:**

MongoDB Collections (for documents, configurations, records):
${schema.mongodb.collections.map((c) => `- ${c.name}: [${c.sampleFields.join(', ')}]`).join('\n')}

InfluxDB Measurements (for time-series, metrics, sensor data):
${schema.influxdb.measurements
  .map((m) => `- ${m.name}: tags [${m.tags.join(', ')}], fields [${m.fields.join(', ')}]`)
  .join('\n')}

**Company ID Filter Active:** ${schema.config?.companyId || 'Not set'}
All queries are automatically filtered by this company.

**Decision Guidelines:**

1. "query_mongodb" - Use when user asks about:
   - Machine information, configurations, settings
   - Work orders, maintenance records, service history
   - User accounts, permissions, roles
   - Assets, equipment details, specifications
   - Logs, events, audit trails
   - Any document-based or structured data

2. "query_influxdb" - Use when user asks about:
   - Real-time sensor readings (temperature, pressure, vibration)
   - Metrics over time, trends, averages
   - Time-series data, historical measurements
   - Performance metrics, utilization rates
   - Any data that changes frequently over time

3. "query_both" - Use when user needs data from both:
   - Correlating machine details with sensor readings
   - Combining asset info with performance metrics

4. "proceed" - Use when:
   - User asks general questions not about company data
   - Greeting, help requests, or non-data queries
   - Questions that cannot be answered from the databases

**Think step by step:**
1. What is the user asking for?
2. What type of data would answer this question?
3. Which database contains this type of data?
4. What specific collections/measurements would be needed?

Respond with JSON only:
{
  "action": "proceed|query_mongodb|query_influxdb|query_both",
  "reason": "brief explanation of why this action was chosen",
  "suggestedQuery": "natural language description of what to fetch",
  "mongoCollections": ["collection1", "collection2"],
  "influxMeasurements": ["measurement1"]
}`

  const result = await generateText(
    model,
    sequenceMessages([
      {
        id: 'db-decision-system',
        role: 'system',
        contentParts: [{ type: 'text', text: systemPrompt }],
      },
      ...messages,
    ])
  )

  // Extract JSON from response
  const textPart = result.contentParts.find((part) => part.type === 'text')
  if (!textPart || !textPart.text) {
    return null
  }

  const regex = /{(?:[^{}]|{(?:[^{}]|{[^{}]*})*})*}/g
  const match = textPart.text.match(regex)

  if (match) {
    for (const jsonString of match) {
      try {
        return JSON.parse(jsonString)
      } catch {
        continue
      }
    }
  }

  return null
}

/**
 * Execute database query based on natural language
 * Uses AI to generate precise queries and can execute multiple queries
 */
export async function executeDatabaseQuery(
  model: ModelInterface,
  userQuery: string,
  targetDatabase: 'mongodb' | 'influxdb' | 'both',
  schema: DatabaseSchema,
  suggestedCollections?: string[],
  suggestedMeasurements?: string[]
): Promise<QueryResult[]> {
  const results: QueryResult[] = []

  const companyIdNote = schema.config?.companyId
    ? `\n\nIMPORTANT: All queries are automatically filtered by companyId: "${schema.config.companyId}". Do NOT include companyId in your filters.`
    : ''

  // Use AI to generate the actual query with step-by-step reasoning
  const queryPrompt = `You are a database query expert. Generate precise database queries to answer the user's question.
${companyIdNote}

User Question: "${userQuery}"

${
  targetDatabase === 'mongodb' || targetDatabase === 'both'
    ? `
**MongoDB Schema (available collections):**
${schema.mongodb.collections
  .map(
    (c) => `- ${c.name}: fields [${c.sampleFields.slice(0, 15).join(', ')}${c.sampleFields.length > 15 ? '...' : ''}]`
  )
  .join('\n')}
${suggestedCollections?.length ? `\nSuggested collections to query: ${suggestedCollections.join(', ')}` : ''}

For MongoDB, respond with JSON objects like:
{"type": "mongodb", "collection": "collectionName", "operation": "find", "filter": {}, "projection": {"field1": 1, "field2": 1}, "limit": 20}
or for aggregations:
{"type": "mongodb", "collection": "collectionName", "operation": "aggregate", "pipeline": [{"$match": {}}, {"$group": {...}}]}
`
    : ''
}

${
  targetDatabase === 'influxdb' || targetDatabase === 'both'
    ? `
**InfluxDB Schema (bucket: ${schema.config?.influxdbEnabled ? 'machine_data' : 'N/A'}):**
${schema.influxdb.measurements
  .map((m) => `- ${m.name}: tags [${m.tags.join(', ')}], fields [${m.fields.join(', ')}]`)
  .join('\n')}
${suggestedMeasurements?.length ? `\nSuggested measurements to query: ${suggestedMeasurements.join(', ')}` : ''}

For InfluxDB, respond with JSON objects like:
{"type": "influxdb", "fluxQuery": "from(bucket: \\"machine_data\\") |> range(start: -1h) |> filter(fn: (r) => r._measurement == \\"measurement_name\\")"}
`
    : ''
}

**Instructions:**
1. Think about what data would answer the user's question
2. Generate queries that will fetch relevant data
3. Use appropriate limits to avoid too much data
4. Include only necessary fields in projections
5. You can generate multiple queries if needed (one JSON per line)

Respond with ONLY valid JSON query objects, one per line. No explanations.`

  const queryResult = await generateText(
    model,
    sequenceMessages([
      {
        id: 'query-gen-system',
        role: 'system',
        contentParts: [{ type: 'text', text: queryPrompt }],
      },
    ])
  )

  const textPart = queryResult.contentParts.find((part) => part.type === 'text')
  if (!textPart?.text) {
    return results
  }

  console.log('Generated query response:', textPart.text)

  // Extract all JSON objects from response
  const jsonRegex = /{(?:[^{}]|{(?:[^{}]|{[^{}]*})*})*}/g
  const matches = textPart.text.match(jsonRegex) || []

  for (const jsonStr of matches) {
    try {
      const query = JSON.parse(jsonStr)

      if (query.type === 'mongodb' && (targetDatabase === 'mongodb' || targetDatabase === 'both')) {
        console.log('Executing MongoDB query:', query)
        const result = await executeMongoQuery({
          collection: query.collection,
          operation: query.operation || 'find',
          filter: query.filter,
          pipeline: query.pipeline,
          projection: query.projection,
          sort: query.sort,
          limit: query.limit || 50,
        })
        results.push(result)
      } else if (query.type === 'influxdb' && (targetDatabase === 'influxdb' || targetDatabase === 'both')) {
        console.log('Executing InfluxDB query:', query)
        const result = await executeInfluxQuery(query.fluxQuery)
        results.push(result)
      }
    } catch (e) {
      console.error('Failed to parse or execute query:', jsonStr, e)
      continue
    }
  }

  return results
}

/**
 * Construct messages with database query results for the model
 */
export function constructMessagesWithDatabaseResults(messages: Message[], queryResults: QueryResult[]): Message[] {
  const systemPrompt = answerWithDatabaseResults()
  const formattedResults = formatDatabaseResults(queryResults)

  return sequenceMessages([
    {
      id: '',
      role: 'system',
      contentParts: [{ type: 'text', text: systemPrompt }],
    },
    ...messages.slice(0, -1),
    {
      id: '',
      role: 'user',
      contentParts: [
        {
          type: 'text',
          text: `${getMessageText(messages[messages.length - 1])}\n\nDatabase Query Results:\n${formattedResults}`,
        },
      ],
    },
  ])
}

/**
 * Main integration function to handle database queries in stream-text
 *
 * This function:
 * 1. Gets the database schema (with companyId)
 * 2. Uses AI to determine if database access is needed
 * 3. Generates and executes appropriate queries
 * 4. Returns formatted results for the AI to answer
 *
 * Usage in stream-text.ts:
 *
 * ```typescript
 * import { handleDatabaseQuery, isDatabaseQueryAvailable } from './database-integration'
 *
 * // In streamText function, after knowledge base check:
 * if (await isDatabaseQueryAvailable()) {
 *   const dbResult = await handleDatabaseQuery(model, messages)
 *   if (dbResult) {
 *     return handleSearchResult(
 *       dbResult,
 *       'query_machine_database',
 *       model,
 *       messages,
 *       coreMessages,
 *       controller,
 *       onResultChange,
 *       params
 *     )
 *   }
 * }
 * ```
 */
export async function handleDatabaseQuery(
  model: ModelInterface,
  messages: Message[]
): Promise<{
  query: string
  searchResults: QueryResult[]
  type: 'database'
} | null> {
  console.log('[Database Integration] Starting database query handling...')

  // Check if database is available
  const schema = await getCachedDatabaseSchema()
  if (!schema?.config?.mongodbEnabled && !schema?.config?.influxdbEnabled) {
    console.log('[Database Integration] No databases enabled')
    return null
  }

  console.log('[Database Integration] Schema loaded, companyId:', schema.config?.companyId)
  console.log(
    '[Database Integration] MongoDB collections:',
    schema.mongodb.collections.map((c) => c.name)
  )

  // Use AI to determine if database query is needed (pass schema for context)
  const searchAction = await databaseSearchByPromptEngineering(model, messages, schema)

  console.log('[Database Integration] AI decision:', searchAction)

  if (!searchAction || searchAction.action === 'proceed') {
    console.log('[Database Integration] AI decided no database query needed')
    return null
  }

  // Determine target database
  let targetDb: 'mongodb' | 'influxdb' | 'both'
  switch (searchAction.action) {
    case 'query_mongodb':
      targetDb = 'mongodb'
      break
    case 'query_influxdb':
      targetDb = 'influxdb'
      break
    case 'query_both':
      targetDb = 'both'
      break
    default:
      return null
  }

  // Get the user's query
  const lastMessage = messages[messages.length - 1]
  const userQuery = searchAction.suggestedQuery || getMessageText(lastMessage)

  console.log(`[Database Integration] Querying ${targetDb} for: "${userQuery}"`)

  // Execute the query with suggested collections/measurements
  const queryResults = await executeDatabaseQuery(
    model,
    userQuery,
    targetDb,
    schema,
    searchAction.mongoCollections,
    searchAction.influxMeasurements
  )

  console.log(`[Database Integration] Query returned ${queryResults.length} result sets`)
  queryResults.forEach((r, i) => {
    console.log(`  Result ${i + 1}: ${r.queryType}, ${r.data.length} records, success: ${r.success}`)
  })

  if (queryResults.length === 0) {
    console.log('[Database Integration] No query results, returning null')
    return null
  }

  return {
    query: userQuery,
    searchResults: queryResults,
    type: 'database',
  }
}

/**
 * Database query tools for models that support tool use
 * Note: These are simplified tool definitions for reference.
 * The actual database querying is handled via the handleDatabaseQuery function above.
 */
export function getDatabaseQueryTools(schema: DatabaseSchema | null) {
  // Return empty object - the actual database querying is handled
  // via prompt engineering in handleDatabaseQuery function
  // This function is here for future expansion if needed
  return {}
}
