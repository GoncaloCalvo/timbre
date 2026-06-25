import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// App-specific bridge surface. Soundboard global hotkeys (M4): the renderer
// registers OS-wide accelerators per clip and listens for triggers fired in main.
const api = {
  registerHotkey: (id: string, accelerator: string): Promise<boolean> =>
    ipcRenderer.invoke('hotkey:register', id, accelerator),
  unregisterHotkey: (id: string): Promise<void> =>
    ipcRenderer.invoke('hotkey:unregister', id),
  // Subscribe to global-hotkey triggers; returns an unsubscribe function.
  onHotkeyTrigger: (cb: (id: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, id: string): void => cb(id)
    ipcRenderer.on('hotkey:trigger', listener)
    return () => ipcRenderer.removeListener('hotkey:trigger', listener)
  },
  // Record & export (M5): hand recorded bytes to main, which shows a save dialog
  // and writes the file. Resolves with the chosen path, or saved:false on cancel.
  saveRecording: (
    bytes: ArrayBuffer,
    suggestedName: string
  ): Promise<{ saved: boolean; filePath?: string }> =>
    ipcRenderer.invoke('record:save', bytes, suggestedName)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (defined in index.d.ts)
  window.electron = electronAPI
  // @ts-ignore (defined in index.d.ts)
  window.api = api
}
