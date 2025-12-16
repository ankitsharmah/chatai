// Database Query Module
// This module provides tools for querying MongoDB and InfluxDB from the chat interface

export {
  // Tools
  queryMongoDBTool,
  queryInfluxDBTool,
  getDatabaseSchemaTool,
  getDatabaseToolSet,
  
  // Functions
  getDatabaseSchema,
  executeMongoQuery,
  executeInfluxQuery,
  
  // Prompts
  constructDatabaseQuerySystemPrompt,
  constructDatabaseSearchAction,
  formatDatabaseResults,
  answerWithDatabaseResults,
  
  // Types
  type DatabaseSchema,
  type QueryResult,
} from './tools'

// API Client exports
export {
  databaseAPI,
  DatabaseAPIClient,
  formatQueryResultsForAI,
  buildDatabaseContextForAI,
} from './api-client'
