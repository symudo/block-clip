import * as os from 'node:os'
import * as path from 'node:path'

export function resolveBridgeRootDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BLOCKCLIP_BRIDGE_DIR?.trim()
  if (override) {
    return path.resolve(override)
  }
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'BlockClip', 'bridge')
  }
  return path.join(os.homedir(), '.blockclip', 'bridge')
}

export function resolveInstancesDir(bridgeRoot = resolveBridgeRootDir()): string {
  return path.join(bridgeRoot, 'instances')
}
