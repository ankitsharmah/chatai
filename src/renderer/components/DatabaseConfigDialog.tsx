import React, { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Loader2, CheckCircle2, XCircle, Database } from 'lucide-react'

interface DatabaseConfig {
  mongodb: {
    uri: string
    database: string
    enabled: boolean
  }
  influxdb: {
    url: string
    token: string
    org: string
    bucket: string
    enabled: boolean
  }
}

interface DatabaseConfigDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DatabaseConfigDialog({ open, onOpenChange }: DatabaseConfigDialogProps) {
  const { t } = useTranslation()
  const [config, setConfig] = useState<DatabaseConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testingMongo, setTestingMongo] = useState(false)
  const [testingInflux, setTestingInflux] = useState(false)
  const [testResult, setTestResult] = useState<{
    type: 'mongodb' | 'influxdb'
    success: boolean
    message: string
  } | null>(null)

  // Form state
  const [mongoUri, setMongoUri] = useState('')
  const [mongoDatabase, setMongoDatabase] = useState('')
  const [mongoEnabled, setMongoEnabled] = useState(false)
  const [influxUrl, setInfluxUrl] = useState('')
  const [influxToken, setInfluxToken] = useState('')
  const [influxOrg, setInfluxOrg] = useState('')
  const [influxBucket, setInfluxBucket] = useState('')
  const [influxEnabled, setInfluxEnabled] = useState(false)

  useEffect(() => {
    if (open) {
      loadConfig()
    }
  }, [open])

  const loadConfig = async () => {
    setLoading(true)
    try {
      if (window.electronAPI?.invoke) {
        const cfg = await window.electronAPI.invoke('db:getConfig')
        setConfig(cfg)
        setMongoUri(cfg.mongodb.uri)
        setMongoDatabase(cfg.mongodb.database)
        setMongoEnabled(cfg.mongodb.enabled)
        setInfluxUrl(cfg.influxdb.url)
        setInfluxOrg(cfg.influxdb.org)
        setInfluxBucket(cfg.influxdb.bucket)
        setInfluxEnabled(cfg.influxdb.enabled)
      }
    } catch (error) {
      console.error('Failed to load database config:', error)
    } finally {
      setLoading(false)
    }
  }

  const saveConfig = async () => {
    setSaving(true)
    try {
      if (window.electronAPI?.invoke) {
        await window.electronAPI.invoke('db:updateConfig', {
          mongodb: {
            uri: mongoUri,
            database: mongoDatabase,
            enabled: mongoEnabled,
          },
          influxdb: {
            url: influxUrl,
            token: influxToken,
            org: influxOrg,
            bucket: influxBucket,
            enabled: influxEnabled,
          },
        })
        onOpenChange(false)
      }
    } catch (error) {
      console.error('Failed to save database config:', error)
    } finally {
      setSaving(false)
    }
  }

  const testConnection = async (dbType: 'mongodb' | 'influxdb') => {
    if (dbType === 'mongodb') {
      setTestingMongo(true)
    } else {
      setTestingInflux(true)
    }
    setTestResult(null)

    try {
      if (window.electronAPI?.invoke) {
        const result = await window.electronAPI.invoke('db:testConnection', dbType)
        setTestResult({
          type: dbType,
          success: result.success,
          message: result.message,
        })
      }
    } catch (error: any) {
      setTestResult({
        type: dbType,
        success: false,
        message: error.message,
      })
    } finally {
      if (dbType === 'mongodb') {
        setTestingMongo(false)
      } else {
        setTestingInflux(false)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Database className="h-5 w-5" />
            {t('Database Configuration')}
          </DialogTitle>
          <DialogDescription>
            {t('Configure MongoDB and InfluxDB connections for machine data queries.')}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : (
          <Tabs defaultValue="mongodb" className="w-full">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="mongodb">MongoDB</TabsTrigger>
              <TabsTrigger value="influxdb">InfluxDB</TabsTrigger>
            </TabsList>

            <TabsContent value="mongodb" className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="mongo-enabled">{t('Enable MongoDB')}</Label>
                <Switch
                  id="mongo-enabled"
                  checked={mongoEnabled}
                  onCheckedChange={setMongoEnabled}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="mongo-uri">{t('Connection URI')}</Label>
                <Input
                  id="mongo-uri"
                  placeholder="mongodb://localhost:27017"
                  value={mongoUri}
                  onChange={(e) => setMongoUri(e.target.value)}
                  disabled={!mongoEnabled}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="mongo-database">{t('Database Name')}</Label>
                <Input
                  id="mongo-database"
                  placeholder="machine_data"
                  value={mongoDatabase}
                  onChange={(e) => setMongoDatabase(e.target.value)}
                  disabled={!mongoEnabled}
                />
              </div>

              <Button
                variant="outline"
                onClick={() => testConnection('mongodb')}
                disabled={!mongoEnabled || testingMongo}
              >
                {testingMongo && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('Test Connection')}
              </Button>

              {testResult?.type === 'mongodb' && (
                <Alert variant={testResult.success ? 'default' : 'destructive'}>
                  {testResult.success ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  <AlertDescription>{testResult.message}</AlertDescription>
                </Alert>
              )}
            </TabsContent>

            <TabsContent value="influxdb" className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="influx-enabled">{t('Enable InfluxDB')}</Label>
                <Switch
                  id="influx-enabled"
                  checked={influxEnabled}
                  onCheckedChange={setInfluxEnabled}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="influx-url">{t('URL')}</Label>
                <Input
                  id="influx-url"
                  placeholder="http://localhost:8086"
                  value={influxUrl}
                  onChange={(e) => setInfluxUrl(e.target.value)}
                  disabled={!influxEnabled}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="influx-token">{t('API Token')}</Label>
                <Input
                  id="influx-token"
                  type="password"
                  placeholder="your-api-token"
                  value={influxToken}
                  onChange={(e) => setInfluxToken(e.target.value)}
                  disabled={!influxEnabled}
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="influx-org">{t('Organization')}</Label>
                  <Input
                    id="influx-org"
                    placeholder="my-org"
                    value={influxOrg}
                    onChange={(e) => setInfluxOrg(e.target.value)}
                    disabled={!influxEnabled}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="influx-bucket">{t('Bucket')}</Label>
                  <Input
                    id="influx-bucket"
                    placeholder="machine_data"
                    value={influxBucket}
                    onChange={(e) => setInfluxBucket(e.target.value)}
                    disabled={!influxEnabled}
                  />
                </div>
              </div>

              <Button
                variant="outline"
                onClick={() => testConnection('influxdb')}
                disabled={!influxEnabled || testingInflux}
              >
                {testingInflux && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('Test Connection')}
              </Button>

              {testResult?.type === 'influxdb' && (
                <Alert variant={testResult.success ? 'default' : 'destructive'}>
                  {testResult.success ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  <AlertDescription>{testResult.message}</AlertDescription>
                </Alert>
              )}
            </TabsContent>
          </Tabs>
        )}

        <div className="flex justify-end gap-2 pt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('Cancel')}
          </Button>
          <Button onClick={saveConfig} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('Save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default DatabaseConfigDialog
