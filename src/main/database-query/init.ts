// Database Query Module Initialization
// Auto-initializes when imported from main process

import { app } from 'electron'
import { getLogger } from '../util'
import { registerDatabaseQueryHandlers, closeDatabaseConnections } from './index'

const log = getLogger('database-query:init')

let initialized = false

async function initializeDatabaseQuery() {
  if (initialized) {
    return
  }

  const startTime = Date.now()
  log.info('[DB] Initializing database query system...')

  try {
    // Register IPC handlers for database queries
    registerDatabaseQueryHandlers()
    log.debug('[DB] IPC handlers registered')

    // Register cleanup on app quit
    app.on('before-quit', async () => {
      log.info('[DB] Closing database connections...')
      await closeDatabaseConnections()
    })

    initialized = true
    const duration = Date.now() - startTime
    log.info(`[DB] Database query system initialized successfully in ${duration}ms`)
  } catch (error) {
    const duration = Date.now() - startTime
    log.error(`[DB] Failed to initialize database query system after ${duration}ms:`, error)
    throw error
  }
}

// Auto-initialize when module is imported
initializeDatabaseQuery().catch((error) => {
  log.error('[DB] Database query auto-initialization failed:', error)
})

export { initializeDatabaseQuery }
