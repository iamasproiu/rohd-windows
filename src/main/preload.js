'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rohd', {
  info: () => ipcRenderer.invoke('app:info'),
  portalDetails: (override) => ipcRenderer.invoke('portal:details', override),
  postReport: (payload) => ipcRenderer.invoke('portal:report', payload),
  xtream: (req) => ipcRenderer.invoke('xtream:call', req),
  store: {
    get: (k, d) => ipcRenderer.invoke('store:get', k, d),
    set: (k, v) => ipcRenderer.invoke('store:set', k, v),
    delete: (k) => ipcRenderer.invoke('store:delete', k)
  },
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  keepAwake: (on) => ipcRenderer.invoke('app:keepAwake', on),
  fullscreen: (on) => ipcRenderer.invoke('win:fullscreen', on),
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('win:toggleMaximize'),
    close: () => ipcRenderer.invoke('win:close'),
    onState: (cb) => ipcRenderer.on('win:state', (_e, s) => cb(s))
  }
});
