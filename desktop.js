// Where records are kept. In the desktop app that is a file in Documents;
// opened as a web page it is the browser's storage.
const desktop = window.clearledger ?? null;
const store = desktop ?? localStorage;
const savedWhere = desktop ? "on this computer" : "in this browser";

if (desktop) {
  window.alert = (message) => desktop.alert(String(message));
  window.confirm = (message) => desktop.confirm(String(message));
}
