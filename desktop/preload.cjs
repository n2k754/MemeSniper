const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--memesniper-version='));

contextBridge.exposeInMainWorld('memesniper', {
  version: arg ? arg.split('=')[1] : '',
  setBotRunning: (running) => ipcRenderer.send('bot-running', running === true),
});
