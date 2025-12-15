/**
 * Database Query Integration for Stream Text
 * 
 * This module provides integration between the chat interface and
 * MongoDB/InfluxDB databases for machine data queries.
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
 */
export async function databaseSearchByPromptEngineering(
  model: ModelInterface,
  messages: Message[]
): Promise<{
  action: 'proceed' | 'query_mongodb' | 'query_influxdb' | 'query_both'
  reason?: string
  suggestedQuery?: string
} | null> {
  const language = settingActions.getLanguage()
  const systemPrompt = constructDatabaseSearchAction(language)
  
  const result = await generateText(
    model,
    sequenceMessages([
      {
        id: '',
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
 */
export async function executeDatabaseQuery(
  model: ModelInterface,
  userQuery: string,
  targetDatabase: 'mongodb' | 'influxdb' | 'both',
  schema: DatabaseSchema
): Promise<QueryResult[]> {
  const results: QueryResult[] = []
  
  // Use AI to generate the actual query
  const queryPrompt = `
Based on the user's question and the database schema, generate the appropriate query.

User Question: ${userQuery}

${targetDatabase === 'mongodb' || targetDatabase === 'both' ? `
MongoDB Schema:
${JSON.stringify(schema.mongodb, null, 2)}

For MongoDB, respond with JSON in this format:
{"type": "mongodb", "collection": "collection_name", "operation": "find|aggregate|count", "filter": {...}, "pipeline": [...], "limit": 10}
` : ''}

${targetDatabase === 'influxdb' || targetDatabase === 'both' ? `
InfluxDB Schema:
${JSON.stringify(schema.influxdb, null, 2)}

For InfluxDB, respond with JSON in this format:
{"type": "influxdb", "fluxQuery": "from(bucket:...)..."}
` : ''}

Respond with ONLY the JSON query object(s), one per line if multiple.
`

  const queryResult = await generateText(
    model,
    sequenceMessages([
      {
        id: '',
        role: 'system',
        contentParts: [{ type: 'text', text: queryPrompt }],
      },
    ])
  )
  
  const textPart = queryResult.contentParts.find((part) => part.type === 'text')
  if (!textPart?.text) {
    return results
  }
  
  // Extract all JSON objects from response
  const jsonRegex = /{(?:[^{}]|{(?:[^{}]|{[^{}]*})*})*}/g
  const matches = textPart.text.match(jsonRegex) || []
  
  for (const jsonStr of matches) {
    try {
      const query = JSON.parse(jsonStr)
      
      if (query.type === 'mongodb' && (targetDatabase === 'mongodb' || targetDatabase === 'both')) {
        const result = await executeMongoQuery({
          collection: query.collection,
          operation: query.operation || 'find',
          filter: query.filter,
          pipeline: query.pipeline,
          projection: query.projection,
          sort: query.sort,
          limit: query.limit || 20,
        })
        results.push(result)
      } else if (query.type === 'influxdb' && (targetDatabase === 'influxdb' || targetDatabase === 'both')) {
        const result = await executeInfluxQuery(query.fluxQuery)
        results.push(result)
      }
    } catch {
      continue
    }
  }
  
  return results
}

/**
 * Construct messages with database query results for the model
 */
export function constructMessagesWithDatabaseResults(
  messages: Message[],
  queryResults: QueryResult[]
): Message[] {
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
  // Check if database is available
  const schema = await getCachedDatabaseSchema()
  if (!schema?.config?.mongodbEnabled && !schema?.config?.influxdbEnabled) {
    return null
  }
  
  // Use AI to determine if database query is needed
  const searchAction = await databaseSearchByPromptEngineering(model, messages)
  
  if (!searchAction || searchAction.action === 'proceed') {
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
  
  // Execute the query
  const queryResults = await executeDatabaseQuery(model, userQuery, targetDb, schema)
  
  if (queryResults.length === 0) {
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
