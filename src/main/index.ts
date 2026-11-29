import { app, shell, BrowserWindow, session, ipcMain, globalShortcut, dialog } from 'electron'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'

// The single app window — held so global-hotkey callbacks (which fire in main)
// can forward the trigger to the renderer that owns the audio engine.
let mainWindow: BrowserWindow | null = null

// Soundboard global hotkeys (M4): clip id -> registered accelerator. Registered
// OS-wide so pads fire while Discord/a game is focused. In-memory only, like the
// clips themselves; cleared on quit. The renderer is the source of truth for the
// id<->key mapping and re-registers on rebind.
const hotkeys = new Map<string, string>()

function registerHotkeys(): void {
  ipcMain.handle('hotkey:register', (_e, id: string, accelerator: string): boolean => {
    // Reject a combo already claimed by a different pad (same-pad rebind is fine).
    for (const [otherId, acc] of hotkeys) {
      if (acc === accelerator && otherId !== id) return false
    }
    // Drop this pad's previous binding before claiming the new one.
    const prev = hotkeys.get(id)
    if (prev) {
      globalShortcut.unregister(prev)
      hotkeys.delete(id)
    }
    // register() returns false if the OS or another app already owns the combo.
    const ok = globalShortcut.register(accelerator, () => {
      mainWindow?.webContents.send('hotkey:trigger', id)
    })
    if (ok) hotkeys.set(id, accelerator)
    return ok
  })

  ipcMain.handle('hotkey:unregister', (_e, id: string): void => {
    const acc = hotkeys.get(id)
    if (acc) {
      globalShortcut.unregister(acc)
      hotkeys.delete(id)
    }
  })
}

// Record & export (M5): the renderer captures the processed mix and hands us the
// encoded bytes; main owns the save dialog and the file write (renderer has no
// fs access). Returns the saved path, or saved:false if the user cancelled.
function registerRecording(): void {
  ipcMain.handle(
    'record:save',
    async (
      _e,
      bytes: ArrayBuffer,
      suggestedName: string
    ): Promise<{ saved: boolean; filePath?: string }> => {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save recording',
        defaultPath: suggestedName,
        filters: [{ name: 'WebM audio', extensions: ['webm'] }]
      })
      if (canceled || !filePath) return { saved: false }
      await writeFile(filePath, Buffer.from(bytes))
      return { saved: true, filePath }
    }
  )
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0c10',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  // Open external links in the system browser, never in-app.
  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Held module-side so global-hotkey callbacks can reach the renderer.
  mainWindow = win
  win.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.voicechanger.app')

  // Microphone is core to the app; auto-grant the media permission.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media')
  })

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerHotkeys()
  registerRecording()
  createWindow()
})

// Release every OS-wide hotkey before exit so none linger after the app closes.
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

// Windows-only app: quit when the window closes.
app.on('window-all-closed', () => {
  app.quit()
})
