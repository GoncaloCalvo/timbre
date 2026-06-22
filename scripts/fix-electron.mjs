// Self-heals Electron's binary extraction.
//
// In some environments Electron's own postinstall downloads the prebuilt zip
// into its cache but fails to extract it into node_modules/electron/dist,
// leaving `npm start` with "Electron failed to install correctly". This script
// re-extracts from the cache ONLY when electron.exe is missing, so it is a
// no-op on healthy machines.
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  readdirSync
} from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { homedir } from 'os'

const electronDir = join(process.cwd(), 'node_modules', 'electron')
const dist = join(electronDir, 'dist')
const distExe = join(dist, 'electron.exe')

if (!existsSync(electronDir)) {
  process.exit(0) // electron not installed; nothing to do
}
if (existsSync(distExe)) {
  process.exit(0) // already extracted correctly
}

const version = JSON.parse(
  readFileSync(join(electronDir, 'package.json'), 'utf8')
).version
const zipName = `electron-v${version}-win32-x64.zip`
const cacheRoot = join(
  process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
  'electron',
  'Cache'
)

let zipPath = null
if (existsSync(cacheRoot)) {
  for (const dir of readdirSync(cacheRoot)) {
    const candidate = join(cacheRoot, dir, zipName)
    if (existsSync(candidate)) {
      zipPath = candidate
      break
    }
  }
}

if (!zipPath) {
  console.error(
    `[fix-electron] electron.exe missing and no cached ${zipName} found.\n` +
      `  Try: npm install electron --force`
  )
  process.exit(1)
}

console.log(`[fix-electron] electron.exe missing; extracting ${zipName}`)
rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

// bsdtar (bundled on Windows 10/11) and unzip both auto-detect .zip.
try {
  execFileSync('tar', ['-xf', zipPath, '-C', dist], { stdio: 'inherit' })
} catch {
  execFileSync('unzip', ['-q', zipPath, '-d', dist], { stdio: 'inherit' })
}

writeFileSync(join(electronDir, 'path.txt'), 'electron.exe')
console.log('[fix-electron] done')
