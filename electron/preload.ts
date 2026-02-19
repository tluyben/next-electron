// Preload runs in the renderer process with access to Node.js APIs
// We keep this minimal — contextIsolation is on, nodeIntegration is off
import { contextBridge } from 'electron';

// Expose a safe API surface to the renderer if needed
contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
});
