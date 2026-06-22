import { contextBridge } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// App-specific bridge surface. Empty for now (M0 needs nothing from main);
// routing/file APIs land here in later milestones.
const api = {}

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
