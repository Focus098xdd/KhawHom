const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kh', {
  call: async (name, arg) => {
    const { value, error } = await ipcRenderer.invoke('kh:call', name, arg);
    if (error) throw new Error(error);
    return value;
  },
  onEvent: (listener) => { ipcRenderer.on('kh:event', (_, event) => listener(event)); },
});
