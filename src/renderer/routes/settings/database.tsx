import { Box, Button, Card, Flex, Stack, Switch, Text, TextInput, Title, Divider, Badge, LoadingOverlay, Alert } from '@mantine/core'
import { IconDatabase, IconPlugConnected, IconPlugConnectedX, IconRefresh } from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/ScalableIcon'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'

interface ConnectionStatus {
  mongodb: { connected: boolean; message: string; testing: boolean }
  influxdb: { connected: boolean; message: string; testing: boolean }
}

function DatabaseSettingsComponent() {
  const { t } = useTranslation()
  const databaseQuery = useSettingsStore((state) => state.databaseQuery)
  const [status, setStatus] = useState<ConnectionStatus>({
    mongodb: { connected: false, message: '', testing: false },
    influxdb: { connected: false, message: '', testing: false },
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

  const testConnection = useCallback(async (dbType: 'mongodb' | 'influxdb') => {
    setStatus((prev) => ({
      ...prev,
      [dbType]: { ...prev[dbType], testing: true },
    }))

    try {
      if (window.electronAPI?.invoke) {
        const result = await window.electronAPI.invoke('db:testConnection', dbType)
        setStatus((prev) => ({
          ...prev,
          [dbType]: {
            connected: result.success,
            message: result.message,
            testing: false,
          },
        }))
      }
    } catch (error: any) {
      setStatus((prev) => ({
        ...prev,
        [dbType]: {
          connected: false,
          message: error.message,
          testing: false,
        },
      }))
    }
  }, [])

  const testAllConnections = useCallback(async () => {
    await Promise.all([testConnection('mongodb'), testConnection('influxdb')])
  }, [testConnection])

  // Test connections on mount if enabled
  useEffect(() => {
    if (enabled) {
      testAllConnections()
    }
  }, [enabled])

  return (
    <Box p="md">
      <Stack gap="lg">
        {/* Header */}
        <Flex align="center" gap="sm">
          <ScalableIcon icon={IconDatabase} size={28} />
          <Title order={3}>{t('Database Query')}</Title>
        </Flex>

        <Text c="dimmed" size="sm">
          {t('Connect to MongoDB and InfluxDB to query machine data directly from chat. When enabled, the AI will automatically detect when to query your databases based on your questions.')}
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
            <Switch
              size="lg"
              checked={enabled}
              onChange={toggleEnabled}
            />
          </Flex>
        </Card>

        {enabled && (
          <>
            <Divider />

            {/* Test All Connections Button */}
            <Flex justify="flex-end">
              <Button
                variant="light"
                leftSection={<IconRefresh size={16} />}
                onClick={testAllConnections}
                loading={status.mongodb.testing || status.influxdb.testing}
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
                        status.mongodb.connected ? (
                          <IconPlugConnected size={12} />
                        ) : (
                          <IconPlugConnectedX size={12} />
                        )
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
                  </Alert>
                )}

                <Text size="xs" c="dimmed">
                  {t('Connection configured in: src/main/database-query/index.ts')}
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
                        status.influxdb.connected ? (
                          <IconPlugConnected size={12} />
                        ) : (
                          <IconPlugConnectedX size={12} />
                        )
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
                  </Alert>
                )}

                <Text size="xs" c="dimmed">
                  {t('Connection configured in: src/main/database-query/index.ts')}
                </Text>
              </Stack>
            </Card>

            {/* Usage Info */}
            <Card withBorder p="md" bg="var(--mantine-color-gray-light)">
              <Stack gap="xs">
                <Text fw={500}>{t('How to Use')}</Text>
                <Text size="sm">
                  {t('Once enabled, simply ask questions about your machine data in chat:')}
                </Text>
                <Stack gap="xs" pl="md">
                  <Text size="sm" c="dimmed">• "What is the current status of machine M001?"</Text>
                  <Text size="sm" c="dimmed">• "Show me temperature readings from the last hour"</Text>
                  <Text size="sm" c="dimmed">• "How many machines are currently running?"</Text>
                  <Text size="sm" c="dimmed">• "What was the average power consumption yesterday?"</Text>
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

export { DatabaseSettingsComponent as RouteComponent }
