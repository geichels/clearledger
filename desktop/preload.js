// The only things the page may ask of the desktop app.
const { contextBridge, ipcRenderer } = require("electron");

const ask = (channel, ...args) => ipcRenderer.sendSync(channel, ...args);

contextBridge.exposeInMainWorld("clearledger", {
  getItem: (key) => ask("store:get", key),
  setItem: (key, value) => {
    if (!ask("store:set", key, value)) throw new Error("not saved");
  },
  alert: (message) => ask("dialog:alert", message),
  confirm: (message) => ask("dialog:confirm", message),
  openLink: (url) => ask("open:link", url),
  openEmailFile: (name, text) => ipcRenderer.invoke("open:email-file", name, text),
  folder: () => ask("store:folder"),
  openFolder: () => ask("store:open-folder"),
});
