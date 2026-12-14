// The desktop app: shows index.html in its own window and keeps the records in a
// file in Documents, so clearing a browser can never remove them.
const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");

const BACKUPS_KEPT = 30;
// The names the pages use, and where each is kept in the data file.
const KEYS = { "invoice-creator-draft": "current", "invoice-creator-library": "library" };

// The variable is only for testing, so that tests never touch real records.
const dataDir = () => process.env.CLEARLEDGER_DATA_DIR || path.join(app.getPath("documents"), "ClearLedger");
const dataFile = () => path.join(dataDir(), "clearledger-data.json");
const backupDir = () => path.join(dataDir(), "Backups");

// The same shape as a backup file, so "Restore from file" can read it and every daily copy.
let data = { app: "invoice-creator", version: 2, current: null, library: null };

const today = () => new Date().toLocaleDateString("en-CA");

const backups = () =>
  fs.existsSync(backupDir())
    ? fs.readdirSync(backupDir()).filter((n) => /^clearledger-\d{4}-\d\d-\d\d\.json$/.test(n)).sort()
    : [];

function read(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed?.app !== "invoice-creator") throw new SyntaxError("not ClearLedger data");
  return parsed;
}

function newestGoodBackup() {
  for (const name of backups().reverse()) {
    try {
      return { name, data: read(path.join(backupDir(), name)) };
    } catch {
      // try the one before it
    }
  }
  return null;
}

// One copy for each day, holding that day's latest records. Earlier days are left as they were.
let lastCopy = 0;
function keepCopy() {
  if (!fs.existsSync(dataFile())) return;
  try {
    fs.mkdirSync(backupDir(), { recursive: true });
    fs.copyFileSync(dataFile(), path.join(backupDir(), `clearledger-${today()}.json`));
    for (const old of backups().slice(0, -BACKUPS_KEPT)) fs.rmSync(path.join(backupDir(), old));
    lastCopy = Date.now();
  } catch (error) {
    console.error(error); // the records themselves are saved; try again next time
  }
}

// Errors that the user must see. Tests read them from the console instead.
function report(message) {
  if (process.env.CLEARLEDGER_DATA_DIR) console.log(message);
  else dialog.showErrorBox("ClearLedger", message);
}

function load() {
  let problem = "";
  if (fs.existsSync(dataFile())) {
    try {
      data = read(dataFile());
      keepCopy();
      return;
    } catch (error) {
      // A file that cannot be opened at all is left alone; starting empty would overwrite it.
      if (!(error instanceof SyntaxError)) throw error;
      const damaged = `${dataFile()}.damaged-${Date.now()}`;
      fs.renameSync(dataFile(), damaged);
      problem = `The records file was damaged. It has been kept as:\n${damaged}`;
    }
  } else if (backups().length) {
    problem = "The records file is missing.";
  } else return; // first run

  const backup = newestGoodBackup();
  if (backup) data = backup.data;
  report(`${problem}\n\n${backup
    ? `Your records were recovered from the copy ${backup.name}.`
    : "No usable copy was found, so ClearLedger is starting empty."}`);
}

// Written to a second file first, so a power cut cannot leave half a file.
function write() {
  fs.mkdirSync(dataDir(), { recursive: true });
  const temporary = `${dataFile()}.tmp`;
  const handle = fs.openSync(temporary, "w");
  try {
    fs.writeFileSync(handle, JSON.stringify(data, null, 1));
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  // Antivirus or cloud sync can hold the old file for a moment.
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(temporary, dataFile());
      break;
    } catch (error) {
      if (attempt === 10) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  // Also while the app stays open, in case it is never closed properly.
  if (Date.now() - lastCopy > 10 * 60 * 1000 || !fs.existsSync(path.join(backupDir(), `clearledger-${today()}.json`))) keepCopy();
}

// ---------- Requests from the page ----------

const windowOf = (event) => BrowserWindow.fromWebContents(event.sender);

ipcMain.on("store:get", (event, key) => {
  const value = data[KEYS[key]];
  event.returnValue = value ? JSON.stringify(value) : null;
});

ipcMain.on("store:set", (event, key, value) => {
  try {
    if (!KEYS[key]) throw new Error(`unknown key ${key}`);
    data[KEYS[key]] = JSON.parse(value);
    write();
    event.returnValue = true;
  } catch (error) {
    console.error(error);
    event.returnValue = false;
  }
});

// The built-in browser boxes leave text fields unable to type on Windows, so use real ones.
ipcMain.on("dialog:alert", (event, message) => {
  dialog.showMessageBoxSync(windowOf(event), { type: "info", message, buttons: ["OK"] });
  event.returnValue = true;
});

ipcMain.on("dialog:confirm", (event, message) => {
  event.returnValue = dialog.showMessageBoxSync(windowOf(event),
    { type: "question", message, buttons: ["OK", "Cancel"], defaultId: 0, cancelId: 1 }) === 0;
});

// Only email links may leave the app.
ipcMain.on("open:link", (event, url) => {
  if (url.startsWith("mailto:") || url.startsWith("https://mail.google.com/")) shell.openExternal(url);
  event.returnValue = true;
});

// Opens a ready-made message in the computer's email program.
ipcMain.handle("open:email-file", async (event, name, text) => {
  const file = path.basename(String(name));
  if (!file.endsWith(".eml")) return false;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "clearledger-"));
  fs.writeFileSync(path.join(folder, file), text);
  return (await shell.openPath(path.join(folder, file))) === ""; // an empty message means it opened
});

ipcMain.on("store:folder", (event) => (event.returnValue = dataDir()));
ipcMain.on("store:open-folder", (event) => {
  shell.openPath(dataDir());
  event.returnValue = true;
});

// ---------- Updates ----------

// New versions come from the releases of the GitHub repository. They download in
// the background and never touch the records, which live in Documents.
function checkForUpdates(window) {
  if (!app.isPackaged || process.env.CLEARLEDGER_DATA_DIR) return;
  const { autoUpdater } = require("electron-updater");
  // Being offline, or having no releases yet, must not bother the user.
  autoUpdater.on("error", (error) => console.log("Update check failed:", error.message));
  autoUpdater.on("update-downloaded", async ({ version }) => {
    const { response } = await dialog.showMessageBox(window, {
      type: "info",
      message: `ClearLedger ${version} is ready to install.`,
      detail: "Your records are not affected. If you choose Later, it installs when you close ClearLedger.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 6 * 60 * 60 * 1000); // for people who leave it open
}

// ---------- The window ----------

function openWindow() {
  const window = new BrowserWindow({
    width: 1320,
    height: 880,
    autoHideMenuBar: true,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault()); // e.g. a file dropped on the window
  window.loadFile(path.join(__dirname, "..", "index.html"));
  return window;
}

// Two copies running at once would overwrite each other's changes.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(() => {
    try {
      load();
    } catch (error) {
      dialog.showErrorBox("ClearLedger", `Your records could not be opened, so nothing was changed.\n\n${error.message}`);
      return app.quit();
    }
    checkForUpdates(openWindow());
  });
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", keepCopy);
}
