// Exposes a minimal flag so the web app knows it runs in the desktop shell
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('LC_DESKTOP', { platform: process.platform, version: process.versions.electron });
