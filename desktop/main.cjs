// MemeSniper for PC: runs the web app (web/dist, copied to app/) in its own window.
// Unlike a browser tab, the window is never throttled, so the bot keeps its pace when minimized.
const { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, protocol, session, shell } = require('electron');
const fs = require('fs/promises');
const path = require('path');

const ROOT = path.join(__dirname, 'app');
const ORIGIN = 'app://memesniper';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

// A real secure origin (not file://): needed by WebCrypto, ES modules and localStorage.
// PCs without a usable graphics driver draw the particles on the processor instead.
// Only this app's own files are ever loaded here, never a web page.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win;
let botRunning = false;
let blocker;

function setBotRunning(running) {
  botRunning = running;
  if (running && blocker === undefined) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!running && blocker !== undefined) {
    powerSaveBlocker.stop(blocker);
    blocker = undefined;
  }
}

async function serve(request) {
  const url = new URL(request.url);
  const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
  if (url.host !== 'memesniper' || !file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
  try {
    return new Response(await fs.readFile(file), { headers: { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

const isWeb = (url) => /^https:\/\//.test(url);

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 420, minHeight: 600, backgroundColor: '#080A0D', title: 'MemeSniper',
    icon: path.join(ROOT, 'icons', 'icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: [`--memesniper-version=${app.getVersion()}`],
      contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  // Links open in the user's browser. This window only ever shows the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWeb(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN + '/')) e.preventDefault();
  });
  for (const [event, visible] of [['minimize', false], ['hide', false], ['restore', true], ['show', true]])
    win.on(event, () => win?.webContents.send('window-visible', visible));
  // A crashed or reloaded page has no running bot.
  win.webContents.on('did-start-navigation', (d) => d.isMainFrame && !d.isSameDocument && setBotRunning(false));
  win.webContents.on('render-process-gone', () => {
    setBotRunning(false);
    dialog.showErrorBox('MemeSniper', "L'app s'est arrêtée de façon inattendue. Le bot ne tourne plus : relancez MemeSniper et vérifiez vos positions.");
    app.quit();
  });
  win.on('close', (e) => {
    if (!botRunning) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Garder ouvert', 'Quitter'], defaultId: 0, cancelId: 0, title: 'MemeSniper',
      message: 'Le bot tourne encore.', detail: 'Si vous quittez, il s’arrête et vos positions ouvertes ne sont plus surveillées.',
    });
    if (choice === 0) e.preventDefault();
  });
  win.on('closed', () => { setBotRunning(false); win = undefined; });
  void win.loadURL(ORIGIN + '/');
}

// One instance only: two bots on the same wallet would trade twice.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', serve);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'fullscreen'));
    ipcMain.on('bot-running', (e, running) => {
      if (win && e.sender === win.webContents) setBotRunning(running === true);
    });
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
