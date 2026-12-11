import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { IPC, type PitstopApi } from '../shared/types'

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: PitstopApi = {
  getInitialState: () => ipcRenderer.invoke(IPC.getInitialState),
  onAppState: (cb) => listen(IPC.appState, cb),
  onAccount: (cb) => listen(IPC.account, cb),
  onHistory: (cb) => listen(IPC.history, cb),
  onMenu: (cb) => listen(IPC.menu, cb),
  ptyWrite: (id, data) => ipcRenderer.send(IPC.ptyWrite, id, data),
  ptyResize: (id, cols, rows) => ipcRenderer.send(IPC.ptyResize, id, cols, rows),
  onPtyData: (cb) => listen(IPC.ptyData, cb),
  createTab: (opts) => ipcRenderer.invoke(IPC.createTab, opts),
  closeTab: (id) => ipcRenderer.send(IPC.closeTab, id),
  renameTab: (id, name) => ipcRenderer.send(IPC.renameTab, id, name),
  setActiveTab: (id) => ipcRenderer.send(IPC.setActiveTab, id),
  moveTab: (id, to, groupId) => ipcRenderer.send(IPC.moveTab, id, to, groupId),
  createGroup: () => ipcRenderer.send(IPC.createGroup),
  renameGroup: (id, name) => ipcRenderer.send(IPC.renameGroup, id, name),
  toggleGroup: (id) => ipcRenderer.send(IPC.toggleGroup, id),
  showTabMenu: (id) => ipcRenderer.send(IPC.tabMenu, id),
  showGroupMenu: (id) => ipcRenderer.send(IPC.groupMenu, id),
  setSidebarWidth: (w) => ipcRenderer.send(IPC.setSidebarWidth, w),
  removeHistory: (sid) => ipcRenderer.send(IPC.removeHistory, sid),
  openExternal: (url) => ipcRenderer.send(IPC.openExternal, url),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onToasts: (cb) => listen(IPC.toasts, cb),
  toastClick: (id) => ipcRenderer.send(IPC.toastClick, id),
  toastDismiss: (id) => ipcRenderer.send(IPC.toastDismiss, id),
  toastReady: () => ipcRenderer.send(IPC.toastReady),
}

contextBridge.exposeInMainWorld('pitstop', api)
