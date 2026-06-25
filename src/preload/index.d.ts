import { ElectronAPI } from '@electron-toolkit/preload'

export interface Api {
  registerHotkey: (id: string, accelerator: string) => Promise<boolean>
  unregisterHotkey: (id: string) => Promise<void>
  onHotkeyTrigger: (cb: (id: string) => void) => () => void
  saveRecording: (
    bytes: ArrayBuffer,
    suggestedName: string
  ) => Promise<{ saved: boolean; filePath?: string }>
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: Api
  }
}
