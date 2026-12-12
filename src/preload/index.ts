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
  updateGroup: (id, patch) => ipcRenderer.send(IPC.updateGroup, id, patch),
  toggleGroup: (id) => ipcRenderer.send(IPC.toggleGroup, id),
  moveGroup: (id, to) => ipcRenderer.send(IPC.moveGroup, id, to),
  showTabMenu: (id) => ipcRenderer.send(IPC.tabMenu, id),
  showGroupMenu: (id) => ipcRenderer.send(IPC.groupMenu, id),
  setSidebarWidth: (w) => ipcRenderer.send(IPC.setSidebarWidth, w),
  removeHistory: (sid) => ipcRenderer.send(IPC.removeHistory, sid),
  openExternal: (url) => ipcRenderer.send(IPC.openExternal, url),
  pathForFile: (file) => webUtils.getPathForFile(file),
  filesList: (g) => ipcRenderer.invoke(IPC.filesList, g),
  filesRead: (g, rel) => ipcRenderer.invoke(IPC.filesRead, g, rel),
  filesWrite: (g, rel, content) => ipcRenderer.invoke(IPC.filesWrite, g, rel, content),
  filesWatch: (g) => ipcRenderer.send(IPC.filesWatch, g),
  filesUnwatch: (g) => ipcRenderer.send(IPC.filesUnwatch, g),
  onFilesChanged: (cb) => listen(IPC.filesChanged, cb),
  filesSearch: (g, opts) => ipcRenderer.invoke(IPC.filesSearch, g, opts),
  gitStatus: (g) => ipcRenderer.invoke(IPC.gitStatus, g),
  gitHead: (g, rel) => ipcRenderer.invoke(IPC.gitHead, g, rel),
  projectScripts: (g) => ipcRenderer.invoke(IPC.projectScripts, g),
  runScript: (g, name) => ipcRenderer.invoke(IPC.runScript, g, name),
  revealFile: (g, rel) => ipcRenderer.send(IPC.revealFile, g, rel),
  setUnsaved: (n) => ipcRenderer.send(IPC.setUnsaved, n),
  gitOverview: (g) => ipcRenderer.invoke(IPC.gitOverview, g),
  gitChanges: (g, wd) => ipcRenderer.invoke(IPC.gitChanges, g, wd),
  gitLog: (g, wd, ref, skip) => ipcRenderer.invoke(IPC.gitLog, g, wd, ref, skip),
  gitCommitFiles: (g, wd, hash) => ipcRenderer.invoke(IPC.gitCommitFiles, g, wd, hash),
  gitDiff: (g, spec) => ipcRenderer.invoke(IPC.gitDiff, g, spec),
  gitMergePreview: (g, wd, source) => ipcRenderer.invoke(IPC.gitMergePreview, g, wd, source),
  gitAction: (g, a) => ipcRenderer.invoke(IPC.gitAction, g, a),
  timeBlocks: (q) => ipcRenderer.invoke(IPC.timeBlocks, q),
  timeEdit: (id, edit) => ipcRenderer.invoke(IPC.timeEdit, id, edit),
  timeAddManual: (entry) => ipcRenderer.invoke(IPC.timeAddManual, entry),
  timeRemoveManual: (id) => ipcRenderer.invoke(IPC.timeRemoveManual, id),
  onTimeChanged: (cb) => listen(IPC.timeChanged, cb),
  onToasts: (cb) => listen(IPC.toasts, cb),
  toastClick: (id) => ipcRenderer.send(IPC.toastClick, id),
  toastDismiss: (id) => ipcRenderer.send(IPC.toastDismiss, id),
  toastReady: () => ipcRenderer.send(IPC.toastReady),
}

contextBridge.exposeInMainWorld('pitstop', api)
