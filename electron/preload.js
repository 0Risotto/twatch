'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Set();
ipcRenderer.on('twatch:update-state', (_event, state) => {
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // Ignore listener errors so one bad consumer cannot break updates.
    }
  }
});

contextBridge.exposeInMainWorld('twatchUpdater', {
  getState: () => ipcRenderer.invoke('twatch:update-get-state'),
  check: () => ipcRenderer.invoke('twatch:update-check'),
  download: () => ipcRenderer.invoke('twatch:update-download'),
  install: () => ipcRenderer.invoke('twatch:update-install'),
  onState: listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
});
