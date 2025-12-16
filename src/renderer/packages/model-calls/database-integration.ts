/**
 * Database Query Integration for Stream Text
 * 
 * This module provides SMART integration between the chat interface and
 * MongoDB/InfluxDB databases for machine data queries.
 * 
 * Flow:
 * 1. Check if database is enabled and server is running
 * 2. Fetch fresh schema from backend
 * 3. AI analyzes schema to understand available data
 * 4. AI decides if user query needs database access
 * 5. AI generates appropriate query based on schema understanding
 * 6. Execute query and return results
 * 7. AI formats results for user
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
  formatDatabaseResults,
  answerWithDatabaseResults,
  databaseAPI,
  type DatabaseSchema,
  type QueryResult,
} from '../database-query'

// Cache for database schema - shorter TTL for fresher data
let cachedSchema: DatabaseSchema | null = null
let schemaCacheTime = 0
const SCHEMA_CACHE_TTL = 2 * 60 * 1000 // 2 minutes

/**
 * Force refresh the schema cache
 */
export function invalidateSchemaCache() {
  cachedSchema = null
  schemaCacheTime = 0
}

/**
 * Get database schema with caching
 */
async function getCachedDatabaseSchema(): Promise<DatabaseSchema | null> {
  const now = Date.now()
  if (!cachedSchema || now - schemaCacheTime > SCHEMA_CACHE_TTL) {
    console.log('[DB] Fetching fresh schema from backend...')
    cachedSchema = await getDatabaseSchema()
    schemaCacheTime = now
    console.log('[DB] Schema loaded:', cachedSchema ? 'success' : 'failed')
  }
  return cachedSchema
}

/**
 * Check if database querying is available
 */
export async function isDatabaseQueryAvailable(): Promise<boolean> {
  // First check if the setting is enabled
  if (!settingActions.isDatabaseQueryEnabled()) {
    return false
  }
  
  // Check if backend server is running
  const isServerRunning = await databaseAPI.isServerRunning()
  if (!isServerRunning) {
    console.log('[DB] Backend server is not running')
    return false
  }
  
  const schema = await getCachedDatabaseSchema()
  return !!(schema?.config?.mongodbEnabled || schema?.config?.influxdbEnabled)
}

/**
 * Intelligent keyword to collection mapping based on common patterns
 */
const COLLECTION_KEYWORDS: Record<string, string[]> = {
  // Work orders related
  'workorders': ['work order', 'work orders', 'workorder', 'wo', 'maintenance task', 'maintenance job', 'task', 'jobs'],
  
  // Assets/Machines related  
  'assets': ['asset', 'assets', 'machine', 'machines', 'equipment', 'device', 'devices'],
  
  // Users related
  'users': ['user', 'users', 'employee', 'employees', 'people', 'person', 'staff', 'technician', 'worker'],
  
  // Downtimes related
  'downtimes': ['downtime', 'downtimes', 'outage', 'stoppage', 'machine down', 'breakdown'],
  
  // Plants/Locations
  'plants': ['plant', 'plants', 'factory', 'factories', 'location', 'locations', 'site', 'sites'],
  
  // Spare parts
  'spareparts': ['spare part', 'spare parts', 'sparepart', 'part', 'parts', 'component', 'components'],
  'sparepartinventories': ['inventory', 'stock', 'spare inventory', 'part inventory'],
  
  // Requests
  'requests': ['request', 'requests', 'service request', 'maintenance request'],
  
  // Vendors/Suppliers
  'vendors': ['vendor', 'vendors', 'supplier', 'suppliers'],
  'suppliers': ['supplier', 'suppliers', 'vendor', 'vendors'],
  
  // Consumables
  'consumables': ['consumable', 'consumables', 'supply', 'supplies', 'material', 'materials'],
  
  // Check in/out
  'checkinouts': ['check in', 'check out', 'checkin', 'checkout', 'attendance', 'time tracking'],
  
  // Shifts
  'shifts': ['shift', 'shifts', 'schedule', 'schedules', 'working hours'],
  
  // Categories
  'categories': ['category', 'categories', 'type', 'types', 'classification'],
  
  // Groups
  'groups': ['group', 'groups', 'team', 'teams', 'department', 'departments'],
}

/**
 * Detect likely collection from user query
 */
function detectLikelyCollection(userQuery: string, availableCollections: string[]): string | null {
  const queryLower = userQuery.toLowerCase()
  
  // Check each collection's keywords
  for (const [collection, keywords] of Object.entries(COLLECTION_KEYWORDS)) {
    if (availableCollections.includes(collection)) {
      for (const keyword of keywords) {
        if (queryLower.includes(keyword)) {
          console.log(`[DB] Detected collection '${collection}' from keyword '${keyword}'`)
          return collection
        }
      }
    }
  }
  
  // Also check if the query directly mentions a collection name
  for (const collection of availableCollections) {
    if (queryLower.includes(collection.toLowerCase())) {
      return collection
    }
  }
  
  return null
}

/**
 * Build a COMPREHENSIVE schema description for AI with examples
 */
function buildSchemaDescription(schema: DatabaseSchema, detectedCollection?: string): string {
  let description = ''
  
  if (schema.mongodb?.collections?.length > 0) {
    description += '# MongoDB Database Schema\n\n'
    
    // If we detected a specific collection, show it first with more detail
    if (detectedCollection) {
      const targetCol = schema.mongodb.collections.find(c => c.name === detectedCollection)
      if (targetCol) {
        description += `## PRIMARY COLLECTION (Most Relevant): ${detectedCollection}\n`
        description += `- Document Count: ${targetCol.description || 'N/A'}\n`
        description += `- Available Fields:\n`
        targetCol.sampleFields.forEach(field => {
          description += `  • ${field}\n`
        })
        description += '\n'
      }
    }
    
    // Show all collections with their fields
    description += '## All Available Collections:\n\n'
    schema.mongodb.collections.forEach(col => {
      const isTarget = col.name === detectedCollection
      const marker = isTarget ? '→ ' : '  '
      description += `${marker}**${col.name}** (${col.description || 'no docs'})\n`
      description += `${marker}  Fields: ${col.sampleFields.join(', ')}\n\n`
    })
  }
  
  if (schema.influxdb?.measurements?.length > 0) {
    description += '\n# InfluxDB Time-Series Schema\n\n'
    description += '**Available Measurements:**\n'
    schema.influxdb.measurements.forEach(m => {
      description += `- ${m.name}\n`
    })
  }
  
  return description
}

/**
 * Build query examples based on the collection
 */
function buildQueryExamples(collection: string, fields: string[]): string {
  let examples = `\n## Query Examples for "${collection}":\n\n`
  
  // Count example
  examples += `1. **Count all documents:**\n`
  examples += `   {"collection":"${collection}","operation":"count"}\n\n`
  
  // Find all example
  examples += `2. **Get all documents (limited to 20):**\n`
  examples += `   {"collection":"${collection}","operation":"find","limit":20}\n\n`
  
  // If status field exists
  if (fields.includes('status')) {
    examples += `3. **Filter by status:**\n`
    examples += `   {"collection":"${collection}","operation":"find","filter":{"status":"active"},"limit":20}\n\n`
  }
  
  // If workStatus field exists (for work orders)
  if (fields.includes('workStatus')) {
    examples += `3. **Filter by work status:**\n`
    examples += `   {"collection":"${collection}","operation":"find","filter":{"workStatus":"completed"},"limit":20}\n\n`
  }
  
  // If priority field exists
  if (fields.includes('priority')) {
    examples += `4. **Filter by priority:**\n`
    examples += `   {"collection":"${collection}","operation":"find","filter":{"priority":"high"},"limit":20}\n\n`
  }
  
  // If createdAt/date field exists
  if (fields.includes('createdAt') || fields.includes('dueDate')) {
    const dateField = fields.includes('createdAt') ? 'createdAt' : 'dueDate'
    examples += `5. **Sort by date (newest first):**\n`
    examples += `   {"collection":"${collection}","operation":"find","sort":{"${dateField}":-1},"limit":20}\n\n`
  }
  
  // Aggregation count by field
  if (fields.includes('status') || fields.includes('workStatus')) {
    const statusField = fields.includes('workStatus') ? 'workStatus' : 'status'
    examples += `6. **Count by ${statusField}:**\n`
    examples += `   {"collection":"${collection}","operation":"aggregate","pipeline":[{"$group":{"_id":"$${statusField}","count":{"$sum":1}}}]}\n`
  }
  
  return examples
}

/**
 * Step 1: Smart detection of whether database query is needed
 * Uses both keyword detection and AI analysis
 */
export async function decideDatabaseAction(
  model: ModelInterface,
  messages: Message[],
  schema: DatabaseSchema
): Promise<{
  action: 'proceed' | 'query_mongodb' | 'query_influxdb' | 'query_both'
  reason: string
  collection?: string
  queryDescription: string
} | null> {
  const lastMessage = messages[messages.length - 1]
  const userQuery = getMessageText(lastMessage)
  const language = settingActions.getLanguage()
  
  // Get available collections
  const availableCollections = schema.mongodb?.collections?.map(c => c.name) || []
  
  // Step 1: Try smart keyword detection first
  const detectedCollection = detectLikelyCollection(userQuery, availableCollections)
  
  // Build schema description, highlighting detected collection if any
  const schemaDescription = buildSchemaDescription(schema, detectedCollection || undefined)
  
  // Check for data-related patterns in the query
  const dataPatterns = [
    /how many/i, /count/i, /total/i, /number of/i,
    /list all/i, /show all/i, /get all/i, /find all/i,
    /what are/i, /which are/i, /tell me about/i,
    /show me/i, /give me/i, /fetch/i, /retrieve/i,
    /latest/i, /recent/i, /last/i, /pending/i,
    /active/i, /completed/i, /status/i,
    /work order/i, /asset/i, /machine/i, /downtime/i,
    /maintenance/i, /spare part/i, /inventory/i,
    /report/i, /summary/i, /statistics/i,
  ]
  
  const needsData = dataPatterns.some(pattern => pattern.test(userQuery))
  
  // If we detected a collection and the query seems to need data, short-circuit to MongoDB
  if (detectedCollection && needsData) {
    console.log(`[DB] Quick detect: Collection="${detectedCollection}", Query needs data`)
    return {
      action: 'query_mongodb',
      reason: `User query mentions ${detectedCollection} and requests data`,
      collection: detectedCollection,
      queryDescription: userQuery,
    }
  }
  
  // Otherwise, use AI to make the decision
  const systemPrompt = `You are an intelligent database routing assistant. Analyze the user's question and determine if it requires data from our databases.

${schemaDescription}

**Your Task:**
1. Read the user's question
2. Determine if they need data from the database
3. If yes, identify the EXACT collection name from the schema above
4. If no (greetings, general questions, help), choose "proceed"

**Decision Rules:**
- Questions asking "how many", "count", "list", "show", "get" → query_mongodb
- Questions about work orders → collection: "workorders"
- Questions about machines/assets → collection: "assets"
- Questions about employees/users → collection: "users"
- Questions about downtimes/outages → collection: "downtimes"
- Questions about maintenance → could be "workorders" or "requests"
- Time-series questions (trends, metrics, real-time) → query_influxdb
- General chat (hi, hello, help, what can you do) → proceed

${detectedCollection ? `**HINT:** The query likely relates to the "${detectedCollection}" collection.` : ''}

**You MUST respond with ONLY this JSON (no other text):**
{
  "action": "proceed" | "query_mongodb" | "query_influxdb" | "query_both",
  "reason": "one sentence explanation",
  "collection": "exact_collection_name_from_schema",
  "queryDescription": "what data to fetch in ${language}"
}`

  try {
    const result = await generateText(
      model,
      sequenceMessages([
        { id: '', role: 'system', contentParts: [{ type: 'text', text: systemPrompt }] },
        { id: '', role: 'user', contentParts: [{ type: 'text', text: userQuery }] },
      ])
    )
    
    const textPart = result.contentParts.find((part) => part.type === 'text')
    if (!textPart?.text) return null
    
    // Extract JSON from response
    const jsonMatch = textPart.text.match(/\{[\s\S]*\}/)
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0])
      console.log('[DB] AI Decision:', parsed)
      
      // Validate collection exists
      if (parsed.collection && !availableCollections.includes(parsed.collection)) {
        // Try to find a close match
        const lowerCollection = parsed.collection.toLowerCase()
        const match = availableCollections.find(c => c.toLowerCase() === lowerCollection)
        if (match) {
          parsed.collection = match
        } else if (detectedCollection) {
          parsed.collection = detectedCollection
        }
      }
      
      return parsed
    }
  } catch (error) {
    console.error('[DB] Decision error:', error)
  }
  
  // Fallback: if we detected a collection, use it
  if (detectedCollection && needsData) {
    return {
      action: 'query_mongodb',
      reason: 'Fallback: detected collection from keywords',
      collection: detectedCollection,
      queryDescription: userQuery,
    }
  }
  
  return null
}

/**
 * Analyze user query to extract intent and parameters
 */
function analyzeQueryIntent(userQuery: string, fields: string[]): {
  operation: 'count' | 'find' | 'aggregate'
  filters: Record<string, any>
  groupBy?: string
  sortField?: string
  sortOrder?: number
  limit?: number
  dateRange?: { field: string; start?: string; end?: string }
  projection?: string[]
} {
  const queryLower = userQuery.toLowerCase()
  const result: ReturnType<typeof analyzeQueryIntent> = {
    operation: 'find',
    filters: {},
  }
  
  // Detect COUNT intent
  if (/how many|count|total number|number of|quantity of/i.test(queryLower) && 
      !/list|show|display|get|find/i.test(queryLower)) {
    result.operation = 'count'
  }
  
  // Detect AGGREGATE/GROUP BY intent
  if (/group by|by each|per |breakdown|distribution|statistics|summarize|summary/i.test(queryLower)) {
    result.operation = 'aggregate'
    
    // Detect what to group by
    if (/by status|status wise|per status/i.test(queryLower)) {
      result.groupBy = fields.includes('workStatus') ? 'workStatus' : 'status'
    } else if (/by priority|priority wise|per priority/i.test(queryLower)) {
      result.groupBy = 'priority'
    } else if (/by type|type wise|per type|by category/i.test(queryLower)) {
      result.groupBy = fields.includes('category') ? 'category' : 'type'
    } else if (/by asset|per asset|asset wise/i.test(queryLower)) {
      result.groupBy = 'asset'
    } else if (/by plant|per plant|plant wise/i.test(queryLower)) {
      result.groupBy = fields.includes('plantId') ? 'plantId' : 'plant'
    } else if (/by month|monthly|per month/i.test(queryLower)) {
      result.groupBy = '_month'
    } else if (/by day|daily|per day/i.test(queryLower)) {
      result.groupBy = '_day'
    }
  }
  
  // Detect STATUS filters
  const statusField = fields.includes('workStatus') ? 'workStatus' : 'status'
  const statusMappings: Array<{ patterns: RegExp[]; values: string[] }> = [
    { patterns: [/\bpending\b/i], values: ['pending', 'Pending'] },
    { patterns: [/\bactive\b/i], values: ['active', 'Active'] },
    { patterns: [/\bcompleted\b|\bdone\b|\bfinished\b/i], values: ['completed', 'Completed', 'done', 'Done'] },
    { patterns: [/\bin[- ]?progress\b|\bongoing\b/i], values: ['in-progress', 'In Progress', 'inProgress', 'ongoing'] },
    { patterns: [/\bopen\b/i], values: ['open', 'Open'] },
    { patterns: [/\bclosed\b/i], values: ['closed', 'Closed'] },
    { patterns: [/\boverdue\b/i], values: ['overdue', 'Overdue'] },
    { patterns: [/\bscheduled\b/i], values: ['scheduled', 'Scheduled'] },
    { patterns: [/\bcancelled\b|\bcanceled\b/i], values: ['cancelled', 'canceled', 'Cancelled'] },
  ]
  
  for (const { patterns, values } of statusMappings) {
    if (patterns.some(p => p.test(queryLower))) {
      // Use $in for case variations
      result.filters[statusField] = values.length === 1 ? values[0] : { $in: values }
      break
    }
  }
  
  // Detect PRIORITY filters
  if (fields.includes('priority')) {
    if (/\bhigh\s*priority\b|\burgent\b|\bcritical\b|\bhigh\b/i.test(queryLower)) {
      result.filters.priority = { $in: ['high', 'High', 'urgent', 'critical'] }
    } else if (/\blow\s*priority\b|\blow\b/i.test(queryLower)) {
      result.filters.priority = { $in: ['low', 'Low'] }
    } else if (/\bmedium\s*priority\b|\bmedium\b|\bnormal\b/i.test(queryLower)) {
      result.filters.priority = { $in: ['medium', 'Medium', 'normal'] }
    }
  }
  
  // Detect TYPE/CATEGORY filters
  if (fields.includes('scheduleType') || fields.includes('type')) {
    const typeField = fields.includes('scheduleType') ? 'scheduleType' : 'type'
    if (/\bpreventive\b|\bpm\b|\bpreventative\b/i.test(queryLower)) {
      result.filters[typeField] = { $in: ['preventive', 'Preventive', 'PM', 'preventative'] }
    } else if (/\bcorrective\b|\bcm\b|\brepair\b/i.test(queryLower)) {
      result.filters[typeField] = { $in: ['corrective', 'Corrective', 'CM', 'repair'] }
    } else if (/\bemergency\b/i.test(queryLower)) {
      result.filters[typeField] = { $in: ['emergency', 'Emergency'] }
    }
  }
  
  // Detect DATE RANGE filters
  const dateField = fields.includes('createdAt') ? 'createdAt' : 
                    fields.includes('dueDate') ? 'dueDate' : null
  
  if (dateField) {
    const now = new Date()
    
    if (/\btoday\b/i.test(queryLower)) {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      result.dateRange = { field: dateField, start: startOfDay.toISOString() }
    } else if (/\byesterday\b/i.test(queryLower)) {
      const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      const endYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      result.dateRange = { field: dateField, start: yesterday.toISOString(), end: endYesterday.toISOString() }
    } else if (/\bthis week\b|\blast 7 days\b|\bpast week\b/i.test(queryLower)) {
      const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
      result.dateRange = { field: dateField, start: weekAgo.toISOString() }
    } else if (/\bthis month\b|\blast 30 days\b|\bpast month\b/i.test(queryLower)) {
      const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
      result.dateRange = { field: dateField, start: monthAgo.toISOString() }
    } else if (/\blast (\d+) days\b/i.test(queryLower)) {
      const match = queryLower.match(/\blast (\d+) days\b/i)
      if (match) {
        const days = parseInt(match[1])
        const daysAgo = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
        result.dateRange = { field: dateField, start: daysAgo.toISOString() }
      }
    } else if (/\boverdue\b/i.test(queryLower) && fields.includes('dueDate')) {
      result.filters.dueDate = { $lt: now.toISOString() }
    }
  }
  
  // Apply date range to filters
  if (result.dateRange) {
    const dateFilter: any = {}
    if (result.dateRange.start) dateFilter.$gte = new Date(result.dateRange.start)
    if (result.dateRange.end) dateFilter.$lt = new Date(result.dateRange.end)
    result.filters[result.dateRange.field] = dateFilter
  }
  
  // Detect SORT intent
  if (/\blatest\b|\brecent\b|\bnewest\b/i.test(queryLower)) {
    result.sortField = dateField || '_id'
    result.sortOrder = -1
  } else if (/\boldest\b|\bearliest\b|\bfirst\b/i.test(queryLower)) {
    result.sortField = dateField || '_id'
    result.sortOrder = 1
  } else if (/\bhighest\b|\bmost\b/i.test(queryLower)) {
    result.sortOrder = -1
  } else if (/\blowest\b|\bleast\b/i.test(queryLower)) {
    result.sortOrder = 1
  }
  
  // Detect LIMIT
  const limitMatch = queryLower.match(/\b(?:top|first|last|limit)\s*(\d+)\b|\b(\d+)\s*(?:work orders|records|items|results)\b/i)
  if (limitMatch) {
    result.limit = parseInt(limitMatch[1] || limitMatch[2])
  } else if (/\ball\b/i.test(queryLower)) {
    result.limit = 1000 // "all" means a large limit
  }
  
  // Detect NOT/EXCLUDE patterns
  if (/\bnot\s+completed\b|\bexclude\s+completed\b|\bexcept\s+completed\b/i.test(queryLower)) {
    result.filters[statusField] = { $nin: ['completed', 'Completed', 'done', 'Done'] }
  }
  if (/\bnot\s+deleted\b|\bactive\s+only\b|\bexclude\s+deleted\b/i.test(queryLower) && fields.includes('deleted')) {
    result.filters.deleted = { $ne: true }
  }
  
  return result
}

/**
 * Build MongoDB query from analyzed intent
 */
function buildMongoQuery(
  collection: string,
  intent: ReturnType<typeof analyzeQueryIntent>,
  fields: string[]
): any {
  const query: any = {
    type: 'mongodb',
    collection,
    operation: intent.operation,
  }
  
  // Add filters if any
  if (Object.keys(intent.filters).length > 0) {
    query.filter = intent.filters
  }
  
  // Build aggregation pipeline if needed
  if (intent.operation === 'aggregate') {
    const pipeline: any[] = []
    
    // Add match stage if there are filters
    if (Object.keys(intent.filters).length > 0) {
      pipeline.push({ $match: intent.filters })
    }
    
    // Add group stage
    if (intent.groupBy) {
      if (intent.groupBy === '_month') {
        pipeline.push({
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
            count: { $sum: 1 }
          }
        })
      } else if (intent.groupBy === '_day') {
        pipeline.push({
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 }
          }
        })
      } else {
        pipeline.push({
          $group: {
            _id: `$${intent.groupBy}`,
            count: { $sum: 1 }
          }
        })
      }
      
      // Sort by count descending
      pipeline.push({ $sort: { count: -1 } })
    }
    
    query.pipeline = pipeline
  } else {
    // For find/count operations
    if (intent.sortField) {
      query.sort = { [intent.sortField]: intent.sortOrder || -1 }
    }
    
    if (intent.operation === 'find') {
      query.limit = intent.limit || 50
    }
  }
  
  return query
}

/**
 * Step 2: Generate the actual database query with smart intent analysis
 */
export async function generateDatabaseQuery(
  model: ModelInterface,
  userQuery: string,
  targetDatabase: 'mongodb' | 'influxdb',
  schema: DatabaseSchema,
  targetCollection?: string
): Promise<any | null> {
  
  console.log('[DB] Generating query for:', userQuery)
  
  if (targetDatabase === 'mongodb' && targetCollection) {
    // Find the collection schema
    const collectionSchema = schema.mongodb?.collections?.find(c => c.name === targetCollection)
    const fields = collectionSchema?.sampleFields || []
    
    console.log('[DB] Collection:', targetCollection, 'Fields:', fields.length)
    
    // Use smart intent analysis
    const intent = analyzeQueryIntent(userQuery, fields)
    console.log('[DB] Detected intent:', JSON.stringify(intent, null, 2))
    
    // Build query from intent
    const query = buildMongoQuery(targetCollection, intent, fields)
    console.log('[DB] Generated query:', JSON.stringify(query, null, 2))
    
    // For complex queries that we're not confident about, use AI to refine
    const isComplexQuery = 
      /\band\b|\bor\b|\bwhere\b|\bwith\b|\bwhich\b|\bthat have\b|\bthat has\b/i.test(userQuery) &&
      Object.keys(intent.filters).length === 0
    
    if (isComplexQuery) {
      console.log('[DB] Complex query detected, using AI refinement...')
      
      const queryPrompt = `You are a MongoDB query generator. Generate a precise query for this request.

**Collection:** ${targetCollection}
**Available Fields:** ${fields.join(', ')}

**User Request:** "${userQuery}"

**Field Hints:**
- Status field: ${fields.includes('workStatus') ? 'workStatus' : 'status'}
- Date fields: ${fields.filter(f => f.includes('Date') || f.includes('At')).join(', ') || 'none'}
- Common status values: pending, active, completed, in-progress, open, closed

**Output JSON Schema:**
{
  "type": "mongodb",
  "collection": "${targetCollection}",
  "operation": "find" | "aggregate" | "count",
  "filter": { },           // MongoDB filter syntax
  "pipeline": [ ],         // For aggregate: stages like $match, $group, $sort
  "sort": { "field": -1 }, // -1 = desc, 1 = asc
  "limit": 50
}

**Examples:**
1. Count completed: {"type":"mongodb","collection":"${targetCollection}","operation":"count","filter":{"${fields.includes('workStatus') ? 'workStatus' : 'status'}":"completed"}}
2. Group by status: {"type":"mongodb","collection":"${targetCollection}","operation":"aggregate","pipeline":[{"$group":{"_id":"$${fields.includes('workStatus') ? 'workStatus' : 'status'}","count":{"$sum":1}}},{"$sort":{"count":-1}}]}
3. High priority pending: {"type":"mongodb","collection":"${targetCollection}","operation":"find","filter":{"priority":"high","${fields.includes('workStatus') ? 'workStatus' : 'status'}":"pending"},"limit":50}

Return ONLY the JSON object, no explanation.`

      try {
        const result = await generateText(
          model,
          sequenceMessages([
            { id: '', role: 'system', contentParts: [{ type: 'text', text: queryPrompt }] },
          ])
        )
        
        const textPart = result.contentParts.find((part) => part.type === 'text')
        if (textPart?.text) {
          const jsonMatch = textPart.text.match(/\{[\s\S]*\}/)
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0])
            parsed.collection = targetCollection
            parsed.type = 'mongodb'
            console.log('[DB] AI refined query:', JSON.stringify(parsed, null, 2))
            return parsed
          }
        }
      } catch (error) {
        console.error('[DB] AI query generation error:', error)
      }
    }
    
    return query
    
  } else if (targetDatabase === 'influxdb') {
    const measurements = schema.influxdb?.measurements?.map(m => m.name).join(', ') || 'none'
    
    const queryPrompt = `Generate an InfluxDB Flux query.

**Measurements:** ${measurements}

**Request:** "${userQuery}"

**Format:**
{
  "type": "influxdb",
  "fluxQuery": "from(bucket: \\"production_data\\") |> range(start: -1h) |> filter(fn: (r) => r._measurement == \\"name\\")"
}

Return ONLY JSON.`

    try {
      const result = await generateText(
        model,
        sequenceMessages([
          { id: '', role: 'system', contentParts: [{ type: 'text', text: queryPrompt }] },
        ])
      )
      
      const textPart = result.contentParts.find((part) => part.type === 'text')
      if (textPart?.text) {
        const jsonMatch = textPart.text.match(/\{[\s\S]*\}/)
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0])
          console.log('[DB] Generated InfluxDB query:', parsed)
          return parsed
        }
      }
    } catch (error) {
      console.error('[DB] InfluxDB query generation error:', error)
    }
  }
  
  return null
}

/**
 * Step 3: Execute the generated query
 */
async function executeQuery(query: any): Promise<QueryResult | null> {
  try {
    if (query.type === 'mongodb') {
      return await executeMongoQuery({
        collection: query.collection,
        operation: query.operation || 'find',
        filter: query.filter,
        pipeline: query.pipeline,
        projection: query.projection,
        sort: query.sort,
        limit: query.limit || 20,
      })
    } else if (query.type === 'influxdb') {
      return await executeInfluxQuery(query.fluxQuery)
    }
  } catch (error) {
    console.error('[DB] Query execution error:', error)
  }
  return null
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
          text: `${getMessageText(messages[messages.length - 1])}\n\n**Database Query Results:**\n${formattedResults}`,
        },
      ],
    },
  ])
}

/**
 * Main integration function - handles the complete database query flow
 */
export async function handleDatabaseQuery(
  model: ModelInterface,
  messages: Message[]
): Promise<{
  query: string
  searchResults: QueryResult[]
  type: 'database'
} | null> {
  console.log('[DB] ========== Starting Database Query Flow ==========')
  
  // Step 1: Check if database is available
  const schema = await getCachedDatabaseSchema()
  if (!schema?.config?.mongodbEnabled && !schema?.config?.influxdbEnabled) {
    console.log('[DB] Database not available or not configured')
    return null
  }
  
  console.log('[DB] Schema available - MongoDB:', schema.config.mongodbEnabled, 'InfluxDB:', schema.config.influxdbEnabled)
  console.log('[DB] Collections:', schema.mongodb?.collections?.map(c => c.name).join(', '))
  
  // Step 2: Decide if database query is needed
  const decision = await decideDatabaseAction(model, messages, schema)
  
  if (!decision || decision.action === 'proceed') {
    console.log('[DB] Decision: No database query needed')
    return null
  }
  
  console.log('[DB] Decision: Query', decision.action, 'Collection:', decision.collection)
  
  // Step 3: Get user query description
  const lastMessage = messages[messages.length - 1]
  const userQuery = decision.queryDescription || getMessageText(lastMessage)
  
  // Step 4: Generate and execute queries
  const results: QueryResult[] = []
  
  if (decision.action === 'query_mongodb' || decision.action === 'query_both') {
    const query = await generateDatabaseQuery(
      model,
      userQuery,
      'mongodb',
      schema,
      decision.collection
    )
    
    if (query) {
      const result = await executeQuery(query)
      if (result) {
        results.push(result)
        console.log('[DB] MongoDB query result:', result.success, 'Records:', result.data?.length)
      }
    }
  }
  
  if (decision.action === 'query_influxdb' || decision.action === 'query_both') {
    const query = await generateDatabaseQuery(model, userQuery, 'influxdb', schema)
    if (query) {
      const result = await executeQuery(query)
      if (result) {
        results.push(result)
        console.log('[DB] InfluxDB query result:', result.success, 'Records:', result.data?.length)
      }
    }
  }
  
  console.log('[DB] Total results:', results.length)
  console.log('[DB] ========== Database Query Flow Complete ==========')
  
  if (results.length === 0) {
    return null
  }
  
  return {
    query: userQuery,
    searchResults: results,
    type: 'database',
  }
}
