// Database API Client
// Frontend client for communicating with the database backend server

// Default server URL - can be overridden via environment variable
const getServerUrl = (): string => {
  // Check for Vite environment variable (works in Vite projects)
  if (typeof window !== 'undefined' && (window as any).__VITE_DB_SERVER_URL__) {
    return (window as any).__VITE_DB_SERVER_URL__;
  }
  return 'http://localhost:3456';
};

const DB_SERVER_URL = getServerUrl();

export interface MongoDBSchema {
  name: string;
  fields: string[];
  documentCount: number;
}

export interface InfluxDBSchema {
  bucket: string;
  measurements: string[];
}

export interface QueryResult {
  success: boolean;
  data: Record<string, unknown>[];
  error?: string;
  queryType: 'mongodb' | 'influxdb';
  executionTime: number;
}

export interface DatabaseSuggestion {
  database: 'mongodb' | 'influxdb' | 'both';
  confidence: 'high' | 'medium' | 'low';
}

export interface NaturalQueryResponse {
  success: boolean;
  question: string;
  availableData: {
    mongodb: {
      database: string;
      collections: { name: string; fields: string[] }[];
    };
    influxdb: {
      bucket: string;
      org: string;
    };
  };
  suggestion: DatabaseSuggestion;
}

class DatabaseAPIClient {
  private baseUrl: string;

  constructor(baseUrl: string = DB_SERVER_URL) {
    this.baseUrl = baseUrl;
  }

  // ============ Health & Config ============
  
  async healthCheck(): Promise<{ status: string; timestamp: string }> {
    const res = await fetch(`${this.baseUrl}/api/health`);
    return res.json();
  }

  async getConfig(): Promise<{
    mongodb: { uri: string; database: string };
    influxdb: { url: string; org: string; bucket: string };
  }> {
    const res = await fetch(`${this.baseUrl}/api/config`);
    return res.json();
  }

  // ============ Connection Tests ============

  async testMongoDBConnection(): Promise<{
    success: boolean;
    message: string;
    database?: string;
    collections?: string[];
  }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/test/mongodb`);
      return res.json();
    } catch (error) {
      return {
        success: false,
        message: `Failed to connect to database server: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  async testInfluxDBConnection(): Promise<{
    success: boolean;
    message: string;
    org?: string;
    buckets?: string[];
  }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/test/influxdb`);
      return res.json();
    } catch (error) {
      return {
        success: false,
        message: `Failed to connect to database server: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  // ============ Schema ============

  async getMongoDBSchema(): Promise<{
    success: boolean;
    collections: MongoDBSchema[];
    message?: string;
  }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/schema/mongodb`);
      return res.json();
    } catch (error) {
      return {
        success: false,
        collections: [],
        message: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  async getInfluxDBSchema(): Promise<{
    success: boolean;
    bucket?: string;
    measurements: string[];
    message?: string;
  }> {
    try {
      const res = await fetch(`${this.baseUrl}/api/schema/influxdb`);
      return res.json();
    } catch (error) {
      return {
        success: false,
        measurements: [],
        message: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  // ============ Queries ============

  async queryMongoDB(params: {
    collection: string;
    operation: 'find' | 'aggregate' | 'count';
    filter?: Record<string, unknown>;
    pipeline?: Record<string, unknown>[];
    projection?: Record<string, unknown>;
    sort?: Record<string, number>;
    limit?: number;
  }): Promise<QueryResult> {
    try {
      const res = await fetch(`${this.baseUrl}/api/query/mongodb`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return res.json();
    } catch (error) {
      return {
        success: false,
        data: [],
        error: error instanceof Error ? error.message : 'Unknown error',
        queryType: 'mongodb',
        executionTime: 0,
      };
    }
  }

  async queryInfluxDB(fluxQuery: string): Promise<QueryResult> {
    try {
      const res = await fetch(`${this.baseUrl}/api/query/influxdb`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fluxQuery }),
      });
      return res.json();
    } catch (error) {
      return {
        success: false,
        data: [],
        error: error instanceof Error ? error.message : 'Unknown error',
        queryType: 'influxdb',
        executionTime: 0,
      };
    }
  }

  async naturalLanguageQuery(question: string, context?: string): Promise<NaturalQueryResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/api/query/natural`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, context }),
      });
      return res.json();
    } catch (error) {
      return {
        success: false,
        question,
        availableData: {
          mongodb: { database: '', collections: [] },
          influxdb: { bucket: '', org: '' },
        },
        suggestion: { database: 'mongodb', confidence: 'low' },
      };
    }
  }

  // ============ Combined Schema for AI Context ============

  async getFullSchema(): Promise<{
    mongodb: MongoDBSchema[];
    influxdb: { bucket: string; measurements: string[] };
  }> {
    const [mongoSchema, influxSchema] = await Promise.all([
      this.getMongoDBSchema(),
      this.getInfluxDBSchema(),
    ]);

    return {
      mongodb: mongoSchema.collections,
      influxdb: {
        bucket: influxSchema.bucket || '',
        measurements: influxSchema.measurements,
      },
    };
  }

  // ============ Server Status ============

  async isServerRunning(): Promise<boolean> {
    try {
      const res = await this.healthCheck();
      return res.status === 'ok';
    } catch {
      return false;
    }
  }
}

// Export singleton instance
export const databaseAPI = new DatabaseAPIClient();

// Export class for custom instances
export { DatabaseAPIClient };

// Helper function to format query results for AI
export function formatQueryResultsForAI(result: QueryResult): string {
  if (!result.success) {
    return `Database query failed: ${result.error}`;
  }

  if (result.data.length === 0) {
    return 'No results found for this query.';
  }

  const header = `Query Results (${result.queryType}, ${result.data.length} records, ${result.executionTime}ms):`;
  
  // For large result sets, show summary
  if (result.data.length > 10) {
    const sample = result.data.slice(0, 5);
    return `${header}\n\nShowing first 5 of ${result.data.length} results:\n${JSON.stringify(sample, null, 2)}\n\n... and ${result.data.length - 5} more records.`;
  }

  return `${header}\n${JSON.stringify(result.data, null, 2)}`;
}

// Helper to build AI context with database info
export async function buildDatabaseContextForAI(): Promise<string> {
  try {
    const isRunning = await databaseAPI.isServerRunning();
    if (!isRunning) {
      return '';
    }

    const schema = await databaseAPI.getFullSchema();
    
    let context = '\n\n[Available Database Context]\n';
    
    if (schema.mongodb.length > 0) {
      context += '\nMongoDB Collections:\n';
      schema.mongodb.forEach(col => {
        context += `  - ${col.name}: ${col.fields.join(', ')} (${col.documentCount} docs)\n`;
      });
    }

    if (schema.influxdb.measurements.length > 0) {
      context += `\nInfluxDB Bucket "${schema.influxdb.bucket}":\n`;
      context += `  Measurements: ${schema.influxdb.measurements.join(', ')}\n`;
    }

    context += '\nYou can query these databases when users ask questions about machine data, sensor readings, configurations, or logs.\n';
    
    return context;
  } catch {
    return '';
  }
}
