import { contextBridge, ipcRenderer } from 'electron'

const api: Window['wrapped'] = {
  scan: words => ipcRenderer.invoke('scan', words),
  control: action => ipcRenderer.send('control', action),
  save: () => ipcRenderer.invoke('save'),
  onExport: callback => ipcRenderer.once('export', (_, report) => callback(report)),
  ready: () => ipcRenderer.send('ready')
}
contextBridge.exposeInMainWorld('wrapped', api)
