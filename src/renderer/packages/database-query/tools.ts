import { tool } from 'ai'
import { z } from 'zod'

// Database schema type for AI context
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
  config: {
    mongodbEnabled: boolean
    influxdbEnabled: boolean
    companyId?: string // Company ID for filtering queries
  }
}

// Query result type
export interface QueryResult {
  success: boolean
  data: any[]
  error?: string
  queryType: 'mongodb' | 'influxdb'
  query: string
  executionTime: number
}

// Get database schema from main process
export async function getDatabaseSchema(): Promise<DatabaseSchema | null> {
  try {
    if (window.electronAPI?.invoke) {
      return await window.electronAPI.invoke('db:getSchema')
    }
    return null
  } catch (error) {
    console.error('Failed to get database schema:', error)
    return null
  }
}

// Execute MongoDB query
export async function executeMongoQuery(query: {
  collection: string
  operation: 'find' | 'aggregate' | 'count'
  filter?: Record<string, any>
  pipeline?: Record<string, any>[]
  projection?: Record<string, any>
  sort?: Record<string, any>
  limit?: number
}): Promise<QueryResult> {
  try {
    if (window.electronAPI?.invoke) {
      return await window.electronAPI.invoke('db:mongoQuery', query)
    }
    throw new Error('Database query not available in this environment')
  } catch (error: any) {
    return {
      success: false,
      data: [],
      error: error.message,
      queryType: 'mongodb',
      query: JSON.stringify(query),
      executionTime: 0,
    }
  }
}

// Execute InfluxDB Flux query
export async function executeInfluxQuery(fluxQuery: string): Promise<QueryResult> {
  try {
    if (window.electronAPI?.invoke) {
      return await window.electronAPI.invoke('db:influxQuery', fluxQuery)
    }
    throw new Error('Database query not available in this environment')
  } catch (error: any) {
    return {
      success: false,
      data: [],
      error: error.message,
      queryType: 'influxdb',
      query: fluxQuery,
      executionTime: 0,
    }
  }
}

// ============ AI Tools for Database Querying ============

// Tool for querying MongoDB
export const queryMongoDBTool = tool({
  description: `Query MongoDB database to retrieve machine data. Use this when the user asks about stored machine information, historical records, configurations, or any data that would be stored in a document database. Available operations: find (search documents), aggregate (complex queries with grouping), count (count matching documents).`,
  inputSchema: z.object({
    collection: z.string().describe('The MongoDB collection name to query'),
    operation: z.enum(['find', 'aggregate', 'count']).describe('The operation to perform'),
    filter: z
      .record(z.string(), z.any())
      .optional()
      .describe('Filter criteria for find/count operations (MongoDB query syntax)'),
    pipeline: z
      .array(z.record(z.string(), z.any()))
      .optional()
      .describe('Aggregation pipeline for aggregate operations'),
    projection: z.record(z.string(), z.any()).optional().describe('Fields to include/exclude in results'),
    sort: z.record(z.string(), z.any()).optional().describe('Sort order for results'),
    limit: z.number().optional().describe('Maximum number of results to return'),
  }),
  execute: async (input) => {
    const result = await executeMongoQuery(input)
    return result
  },
})

// Tool for querying InfluxDB
export const queryInfluxDBTool = tool({
  description: `Query InfluxDB time-series database to retrieve machine metrics and sensor data. Use this when the user asks about real-time data, metrics over time, sensor readings, trends, averages, or any time-based machine data. Write queries in Flux query language.`,
  inputSchema: z.object({
    fluxQuery: z
      .string()
      .describe(
        'The Flux query to execute. Example: from(bucket:"machine_data") |> range(start: -1h) |> filter(fn: (r) => r._measurement == "temperature")'
      ),
  }),
  execute: async (input) => {
    const result = await executeInfluxQuery(input.fluxQuery)
    return result
  },
})

// Tool to discover available database schema
export const getDatabaseSchemaTool = tool({
  description: `Get the schema of available databases (MongoDB collections and InfluxDB measurements). Use this first to understand what data is available before querying.`,
  inputSchema: z.object({}),
  execute: async () => {
    const schema = await getDatabaseSchema()
    return schema
  },
})

// Combined tool set for database operations
export function getDatabaseToolSet() {
  return {
    query_mongodb: queryMongoDBTool,
    query_influxdb: queryInfluxDBTool,
    get_database_schema: getDatabaseSchemaTool,
  }
}

// ============ Prompt Helpers ============

export function constructDatabaseQuerySystemPrompt(schema: DatabaseSchema | null): string {
  const mongoCollections =
    schema?.mongodb?.collections?.map((c) => `  - ${c.name}: fields [${c.sampleFields.join(', ')}]`).join('\n') ||
    '  No collections available'

  const influxMeasurements =
    schema?.influxdb?.measurements
      ?.map(
        (m) =>
          `  - ${m.name}: tags [${m.tags.join(', ')}], fields [${m.fields.join(', ')}]${
            m.description ? ` - ${m.description}` : ''
          }`
      )
      .join('\n') || '  No measurements available'

  const companyIdNote = schema?.config?.companyId
    ? `\n\n**IMPORTANT: Company Filter Active**
All database queries are automatically filtered for companyId: "${schema.config.companyId}".
You do NOT need to add companyId to your queries - it is applied automatically.
All data returned will belong to this company only.`
    : ''

  return `
You have access to machine databases that contain operational and sensor data:
${companyIdNote}

**MongoDB Collections** (for document/configuration data):
${mongoCollections}

**InfluxDB Measurements** (for time-series/metrics data):
${influxMeasurements}

When users ask about machine data:
1. First determine which database is appropriate:
   - MongoDB: for configurations, logs, events, machine info, historical records, users, assets, work orders
   - InfluxDB: for metrics, sensor readings, time-series data, trends, real-time values, temperature, pressure
2. Use the appropriate query tool to fetch the data
3. Present the results in a clear, formatted way
4. ALWAYS base your response ONLY on the actual data from the database - do not make up information

For InfluxDB queries, use Flux syntax. Example:
\`\`\`flux
from(bucket: "machine_data")
  |> range(start: -1h)
  |> filter(fn: (r) => r._measurement == "machine_metrics")
  |> filter(fn: (r) => r.machine_id == "M001")
\`\`\`

For MongoDB queries, use the structured query format with collection, operation, and filter.
Note: companyId filtering is applied automatically to all queries.
`.trim()
}

// Prompt to help AI decide if database query is needed
export function constructDatabaseSearchAction(language: string): string {
  return `
As an intelligent assistant with access to machine databases (MongoDB and InfluxDB), analyze the user's query to determine if database access is needed.

You have access to:
- MongoDB: Contains machine configurations, logs, events, and document-based data
- InfluxDB: Contains time-series metrics, sensor readings, and real-time machine data

Determine the optimal course of action:

1. "proceed": If the query doesn't require database access (general questions, greetings, etc.)
2. "query_mongodb": If the user needs document/configuration data from MongoDB
3. "query_influxdb": If the user needs time-series/metrics data from InfluxDB
4. "query_both": If the user needs data from both databases

JSON schema:
{"type":"object","properties":{"action":{"type":"string","enum":["proceed","query_mongodb","query_influxdb","query_both"]},"reason":{"type":"string","description":"Brief explanation of why this action was chosen"},"suggestedQuery":{"type":"string","description":"A natural language description of what to query in ${language}"}},"required":["action"],"additionalProperties":true}

You MUST answer with a JSON object that matches the JSON schema above.
`.trim()
}

// Format database results for display
export function formatDatabaseResults(results: QueryResult[]): string {
  return results
    .map((result, index) => {
      if (!result.success) {
        return `[Database Query ${index + 1} - ${result.queryType.toUpperCase()} - ERROR]
Error: ${result.error}
[End Query ${index + 1}]`
      }

      const dataPreview = result.data.slice(0, 10) // Limit preview
      const hasMore = result.data.length > 10

      return `[Database Query ${index + 1} - ${result.queryType.toUpperCase()} - ${result.executionTime}ms]
Query: ${result.query}
Results (${result.data.length} records${hasMore ? ', showing first 10' : ''}):
${JSON.stringify(dataPreview, null, 2)}
${hasMore ? `... and ${result.data.length - 10} more records` : ''}
[End Query ${index + 1}]`
    })
    .join('\n\n')
}

// Answer prompt when database results are available
export function answerWithDatabaseResults(): string {
  return `
You are an expert data analyst assistant with access to machine databases. You have been provided with query results from MongoDB and/or InfluxDB.

**CRITICAL RULES:**
1. Base your response ONLY on the provided database results - do not make up information
2. If the data is insufficient or empty, say so clearly
3. Do not fabricate data that isn't in the results
4. If asked about something not in the results, acknowledge the limitation

**Response Guidelines:**
- Analyze the database results thoroughly and accurately
- Provide data-driven responses with specific numbers from the results
- Present information clearly using tables, lists, or bullet points
- Format numbers appropriately (with units, decimal places)
- For time-series data, mention the time range and trends
- Highlight important findings or anomalies
- Respond in the same language as the user's query

**Data Presentation:**
- When showing multiple records, use a table format if appropriate
- Summarize large datasets with counts and key statistics
- Quote exact values when precision matters
- Group related data logically

Present the information in a clear, professional manner suitable for technical and non-technical audiences.
`.trim()
}
