import { SUPPORTED_TEXT_EXTS } from '../../../shared/fileNaming'
import type { ExportFormat, UploadMode } from '../../../shared/protocol'
import { storageGet, storageSet } from './browserApi'

export const SETTINGS_STORAGE_KEY = 'blockclip_ext_settings_v1'
export const MIN_THRESHOLD = 200
export const MAX_THRESHOLD = 200_000

export interface ExtensionSettings {
  exportFormat: ExportFormat
  uploadMode: UploadMode
  autoInterceptLongText: boolean
  autoInterceptBlockClip: boolean
  longTextThreshold: number
  smartFileName: boolean
  defaultTextExt: string
  skipBinaryPlaceholders: boolean
  excludeSensitiveByDefault: boolean
  lastStrategyBySite: Record<string, 'paste' | 'input' | 'drop'>
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  exportFormat: 'zip',
  uploadMode: 'auto',
  autoInterceptLongText: true,
  autoInterceptBlockClip: false,
  longTextThreshold: 4000,
  smartFileName: true,
  defaultTextExt: '.txt',
  skipBinaryPlaceholders: true,
  excludeSensitiveByDefault: true,
  lastStrategyBySite: {}
}

const VALID_UPLOAD_MODES = new Set<UploadMode>(['auto', 'paste', 'input', 'drop'])
const VALID_EXPORT_FORMATS = new Set<ExportFormat>(['zip', 'single_md'])
const VALID_STRATEGIES = new Set(['paste', 'input', 'drop'])

export function sanitizeSettings(raw: unknown): ExtensionSettings {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const th = Number(src.longTextThreshold)
  const lastMap: Record<string, 'paste' | 'input' | 'drop'> = {}
  if (src.lastStrategyBySite && typeof src.lastStrategyBySite === 'object') {
    for (const [site, strat] of Object.entries(src.lastStrategyBySite as Record<string, unknown>)) {
      if (typeof strat === 'string' && VALID_STRATEGIES.has(strat)) {
        lastMap[site] = strat as 'paste' | 'input' | 'drop'
      }
    }
  }

  return {
    exportFormat: VALID_EXPORT_FORMATS.has(src.exportFormat as ExportFormat)
      ? (src.exportFormat as ExportFormat)
      : DEFAULT_SETTINGS.exportFormat,
    uploadMode: VALID_UPLOAD_MODES.has(src.uploadMode as UploadMode)
      ? (src.uploadMode as UploadMode)
      : DEFAULT_SETTINGS.uploadMode,
    autoInterceptLongText:
      typeof src.autoInterceptLongText === 'boolean'
        ? src.autoInterceptLongText
        : DEFAULT_SETTINGS.autoInterceptLongText,
    autoInterceptBlockClip:
      typeof src.autoInterceptBlockClip === 'boolean'
        ? src.autoInterceptBlockClip
        : DEFAULT_SETTINGS.autoInterceptBlockClip,
    longTextThreshold: Number.isFinite(th)
      ? Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, Math.round(th)))
      : DEFAULT_SETTINGS.longTextThreshold,
    smartFileName: typeof src.smartFileName === 'boolean' ? src.smartFileName : DEFAULT_SETTINGS.smartFileName,
    defaultTextExt:
      typeof src.defaultTextExt === 'string' && (SUPPORTED_TEXT_EXTS as readonly string[]).includes(src.defaultTextExt)
        ? src.defaultTextExt
        : DEFAULT_SETTINGS.defaultTextExt,
    skipBinaryPlaceholders:
      typeof src.skipBinaryPlaceholders === 'boolean'
        ? src.skipBinaryPlaceholders
        : DEFAULT_SETTINGS.skipBinaryPlaceholders,
    excludeSensitiveByDefault:
      typeof src.excludeSensitiveByDefault === 'boolean'
        ? src.excludeSensitiveByDefault
        : DEFAULT_SETTINGS.excludeSensitiveByDefault,
    lastStrategyBySite: lastMap
  }
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const saved = await storageGet<unknown>(SETTINGS_STORAGE_KEY)
  return sanitizeSettings(saved)
}

export async function saveSettings(next: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await loadSettings()
  const merged = sanitizeSettings({ ...current, ...next })
  await storageSet(SETTINGS_STORAGE_KEY, merged)
  return merged
}
