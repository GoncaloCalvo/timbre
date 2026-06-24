import { ElectronAPI } from '@electron-toolkit/preload'

export interface HotkeyApi {
  registerHotkey: (id: string, accelerator: string) => Promise<boolean>
  unregisterHotkey: (id: string) => Promise<void>
  onHotkeyTrigger: (cb: (id: string) => void) => () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: HotkeyApi
  }
}
