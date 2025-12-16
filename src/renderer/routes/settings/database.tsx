import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Code,
  CopyButton,
  Divider,
  Flex,
  Stack,
  Switch,
  Text,
  Title,
  Tooltip,
} from '@mantine/core'
import {
  IconCheck,
  IconCopy,
  IconDatabase,
  IconPlugConnected,
  IconPlugConnectedX,
  IconRefresh,
  IconServer,
} from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/ScalableIcon'
import { databaseAPI } from '@/packages/database-query/api-client'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'

interface ConnectionStatus {
  mongodb: { connected: boolean; message: string; testing: boolean; collections?: string[] }
  influxdb: { connected: boolean; message: string; testing: boolean; buckets?: string[] }
  server: { running: boolean; checking: boolean }
}

function DatabaseSettingsComponent() {
  const { t } = useTranslation()
  const databaseQuery = useSettingsStore((state) => state.databaseQuery)
  const [status, setStatus] = useState<ConnectionStatus>({
    mongodb: { connected: false, message: '', testing: false },
    influxdb: { connected: false, message: '', testing: false },
    server: { running: false, checking: false },
  })

  const enabled = databaseQuery?.enabled ?? false

  const updateSettings = useCallback((updates: Partial<typeof databaseQuery>) => {
    const current = settingsStore.getState().databaseQuery || { enabled: false }
    settingsStore.setState({
      databaseQuery: { ...current, ...updates } as any,
    })
  }, [])

  const toggleEnabled = useCallback(() => {
    updateSettings({ enabled: !enabled })
  }, [enabled, updateSettings])

  // Check if backend server is running
  const checkServerStatus = useCallback(async () => {
    setStatus((prev) => ({
      ...prev,
      server: { ...prev.server, checking: true },
    }))

    const isRunning = await databaseAPI.isServerRunning()
    setStatus((prev) => ({
      ...prev,
      server: { running: isRunning, checking: false },
    }))

    return isRunning
  }, [])

  // Test database connection using HTTP API
  const testConnection = useCallback(async (dbType: 'mongodb' | 'influxdb') => {
    setStatus((prev) => ({
      ...prev,
      [dbType]: { ...prev[dbType], testing: true },
    }))

    try {
      if (dbType === 'mongodb') {
        const result = await databaseAPI.testMongoDBConnection()
        setStatus((prev) => ({
          ...prev,
          mongodb: {
            connected: result.success,
            message: result.message,
            testing: false,
            collections: result.collections,
          },
        }))
      } else {
        const result = await databaseAPI.testInfluxDBConnection()
        setStatus((prev) => ({
          ...prev,
          influxdb: {
            connected: result.success,
            message: result.message,
            testing: false,
            buckets: result.buckets,
          },
        }))
      }
    } catch (error: any) {
      setStatus((prev) => ({
        ...prev,
        [dbType]: {
          connected: false,
          message: `Server error: ${error.message}`,
          testing: false,
        },
      }))
    }
  }, [])

  const testAllConnections = useCallback(async () => {
    const serverRunning = await checkServerStatus()
    if (serverRunning) {
      await Promise.all([testConnection('mongodb'), testConnection('influxdb')])
    }
  }, [checkServerStatus, testConnection])

  // Check server and test connections on mount if enabled
  useEffect(() => {
    if (enabled) {
      testAllConnections()
    }
  }, [enabled])

  const serverCommand = 'node src/backend/database-server.js'

  return (
    <Box p="md">
      <Stack gap="lg">
        {/* Header */}
        <Flex align="center" gap="sm">
          <ScalableIcon icon={IconDatabase} size={28} />
          <Title order={3}>{t('Database Query')}</Title>
        </Flex>

        <Text c="dimmed" size="sm">
          {t(
            'Connect to MongoDB and InfluxDB to query machine data directly from chat. When enabled, the AI will automatically detect when to query your databases based on your questions.'
          )}
        </Text>

        {/* Main Toggle */}
        <Card withBorder p="md">
          <Flex justify="space-between" align="center">
            <Box>
              <Text fw={500}>{t('Enable Database Queries')}</Text>
              <Text size="sm" c="dimmed">
                {t('Allow AI to query MongoDB and InfluxDB for machine data')}
              </Text>
            </Box>
            <Switch size="lg" checked={enabled} onChange={toggleEnabled} />
          </Flex>
        </Card>

        {enabled && (
          <>
            <Divider />

            {/* Server Status Card */}
            <Card
              withBorder
              p="md"
              bg={status.server.running ? 'var(--mantine-color-green-light)' : 'var(--mantine-color-red-light)'}
            >
              <Stack gap="md">
                <Flex justify="space-between" align="center">
                  <Flex align="center" gap="sm">
                    <IconServer size={20} />
                    <Text fw={500}>{t('Database Backend Server')}</Text>
                    <Badge color={status.server.running ? 'green' : 'red'} variant="filled">
                      {status.server.running ? t('Running') : t('Not Running')}
                    </Badge>
                  </Flex>
                  <Button size="xs" variant="subtle" onClick={checkServerStatus} loading={status.server.checking}>
                    {t('Check')}
                  </Button>
                </Flex>

                {!status.server.running && (
                  <Alert color="yellow" title={t('Start the backend server')}>
                    <Text size="sm" mb="xs">
                      {t('Run this command in a terminal to start the database server:')}
                    </Text>
                    <Flex align="center" gap="xs">
                      <Code block style={{ flex: 1 }}>
                        {serverCommand}
                      </Code>
                      <CopyButton value={serverCommand}>
                        {({ copied, copy }) => (
                          <Tooltip label={copied ? t('Copied') : t('Copy')}>
                            <ActionIcon color={copied ? 'teal' : 'gray'} onClick={copy}>
                              {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                            </ActionIcon>
                          </Tooltip>
                        )}
                      </CopyButton>
                    </Flex>
                    <Text size="xs" c="dimmed" mt="xs">
                      {t('The server runs on port 3456 by default')}
                    </Text>
                  </Alert>
                )}
              </Stack>
            </Card>

            {/* Test All Connections Button */}
            <Flex justify="flex-end">
              <Button
                variant="light"
                leftSection={<IconRefresh size={16} />}
                onClick={testAllConnections}
                loading={status.mongodb.testing || status.influxdb.testing || status.server.checking}
                disabled={!status.server.running}
              >
                {t('Test All Connections')}
              </Button>
            </Flex>

            {/* MongoDB Card */}
            <Card withBorder p="md">
              <Stack gap="md">
                <Flex justify="space-between" align="center">
                  <Flex align="center" gap="sm">
                    <Text fw={500}>{t('MongoDB')}</Text>
                    <Badge
                      color={status.mongodb.connected ? 'green' : 'gray'}
                      variant="light"
                      leftSection={
                        status.mongodb.connected ? <IconPlugConnected size={12} /> : <IconPlugConnectedX size={12} />
                      }
                    >
                      {status.mongodb.connected ? t('Connected') : t('Not Connected')}
                    </Badge>
                  </Flex>
                  <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => testConnection('mongodb')}
                    loading={status.mongodb.testing}
                    disabled={!status.server.running}
                  >
                    {t('Test')}
                  </Button>
                </Flex>

                <Text size="sm" c="dimmed">
                  {t('Database for machine configurations, logs, events, and historical records.')}
                </Text>

                {status.mongodb.message && (
                  <Alert
                    color={status.mongodb.connected ? 'green' : 'red'}
                    variant="light"
                    title={status.mongodb.connected ? t('Success') : t('Error')}
                  >
                    {status.mongodb.message}
                    {status.mongodb.collections && status.mongodb.collections.length > 0 && (
                      <Text size="xs" mt="xs">
                        {t('Collections')}: {status.mongodb.collections.slice(0, 10).join(', ')}
                        {status.mongodb.collections.length > 10 && ` (+${status.mongodb.collections.length - 10} more)`}
                      </Text>
                    )}
                  </Alert>
                )}

                <Text size="xs" c="dimmed">
                  {t('Connection configured in: src/backend/database-server.js')}
                </Text>
              </Stack>
            </Card>

            {/* InfluxDB Card */}
            <Card withBorder p="md">
              <Stack gap="md">
                <Flex justify="space-between" align="center">
                  <Flex align="center" gap="sm">
                    <Text fw={500}>{t('InfluxDB')}</Text>
                    <Badge
                      color={status.influxdb.connected ? 'green' : 'gray'}
                      variant="light"
                      leftSection={
                        status.influxdb.connected ? <IconPlugConnected size={12} /> : <IconPlugConnectedX size={12} />
                      }
                    >
                      {status.influxdb.connected ? t('Connected') : t('Not Connected')}
                    </Badge>
                  </Flex>
                  <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => testConnection('influxdb')}
                    loading={status.influxdb.testing}
                    disabled={!status.server.running}
                  >
                    {t('Test')}
                  </Button>
                </Flex>

                <Text size="sm" c="dimmed">
                  {t('Time-series database for machine metrics, sensor readings, and real-time data.')}
                </Text>

                {status.influxdb.message && (
                  <Alert
                    color={status.influxdb.connected ? 'green' : 'red'}
                    variant="light"
                    title={status.influxdb.connected ? t('Success') : t('Error')}
                  >
                    {status.influxdb.message}
                    {status.influxdb.buckets && status.influxdb.buckets.length > 0 && (
                      <Text size="xs" mt="xs">
                        {t('Buckets')}: {status.influxdb.buckets.join(', ')}
                      </Text>
                    )}
                  </Alert>
                )}

                <Text size="xs" c="dimmed">
                  {t('Connection configured in: src/backend/database-server.js')}
                </Text>
              </Stack>
            </Card>

            {/* Usage Info */}
            <Card withBorder p="md" bg="var(--mantine-color-gray-light)">
              <Stack gap="xs">
                <Text fw={500}>{t('How to Use')}</Text>
                <Text size="sm">{t('Once enabled, simply ask questions about your machine data in chat:')}</Text>
                <Stack gap="xs" pl="md">
                  <Text size="sm" c="dimmed">
                    • "How many work orders are there?"
                  </Text>
                  <Text size="sm" c="dimmed">
                    • "List all assets in the system"
                  </Text>
                  <Text size="sm" c="dimmed">
                    • "Show me recent downtime events"
                  </Text>
                  <Text size="sm" c="dimmed">
                    • "What was the temperature reading yesterday?"
                  </Text>
                </Stack>
                <Text size="sm" mt="xs">
                  {t('The AI will automatically detect when to query MongoDB or InfluxDB based on your question.')}
                </Text>
              </Stack>
            </Card>
          </>
        )}
      </Stack>
    </Box>
  )
}

export const Route = createFileRoute('/settings/database')({
  component: DatabaseSettingsComponent,
})
