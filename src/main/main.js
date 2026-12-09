'use strict';
const { app, BrowserWindow, ipcMain, shell, powerSaveBlocker, dialog } = require('electron');
const path = require('path');

const CONFIG = require('./config');
const Store = require('./store');
const portal = require('./portal');
const server = require('./server');

let store;
let win = null;
let httpServer = null;
let proxyPort = 0;
let imgServer = null;
let imgPort = 0;
let blockerId = null;

// O singura instanta
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

function portalConfig() {
  return {
    portal: store.get('portal_url', CONFIG.DEFAULT_PORTAL),
    applicationId: store.get('application_id', CONFIG.DEFAULT_APPLICATION_ID)
  };
}

// Ultimul User-Agent primit de la panou (/ns-admin -> Settings -> user_agent).
let panelUA = '';

// Ca in Android (ApplicationUtil.userAgent): alegerea utilizatorului, apoi panoul, apoi implicit.
function applyUserAgent() {
  const chosen = String(store.get('user_agent', '') || '').trim();
  server.setUserAgent(chosen || panelUA || server.DEFAULT_UA);
}

async function createWindow() {
  const bounds = store.get('window_bounds', { width: 1360, height: 820 });

  win = new BrowserWindow({
    ...bounds,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#000000',
    // Fara bara de titlu a sistemului: interfata isi deseneaza singura butoanele
    // (minimizare / maximizare / inchidere) in acelasi stil negru. Pe macOS raman
    // butoanele native, integrate in bara de sus.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 22 } }
      : { frame: false, thickFrame: true }),
    title: CONFIG.APP_NAME,
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.on('close', () => {
    if (win && !win.isFullScreen() && !win.isMaximized()) {
      store.set('window_bounds', win.getBounds());
    }
  });
  win.on('closed', () => { win = null; });

  const sendState = () => {
    if (!win) return;
    win.webContents.send('win:state', { maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
  };
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, sendState);

  // Linkurile externe se deschid in browser, nu in aplicatie.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  await win.loadURL(`http://127.0.0.1:${proxyPort}/index.html`);
}

app.whenReady().then(async () => {
  store = new Store();
  applyUserAgent();
  try {
    const started = await server.start();
    httpServer = started.server;
    proxyPort = started.port;
    imgServer = started.imgServer;
    imgPort = started.imgPort;
  } catch (e) {
    dialog.showErrorBox('RO HD', 'Nu pot porni serverul local: ' + e.message);
    app.quit();
    return;
  }
  await createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (httpServer) httpServer.close();
  if (imgServer) imgServer.close();
  app.quit();
});

// ---------------------------------------------------------------- IPC: portal
ipcMain.handle('portal:details', async (_e, override) => {
  const cfg = override && override.portal ? override : portalConfig();
  const res = await portal.appDetails(cfg.portal, cfg.applicationId);
  if (!(override && override.portal)) {
    panelUA = String((res.details && res.details.user_agent) || '').trim();
    applyUserAgent();
  }
  return res;
});

ipcMain.handle('portal:report', async (_e, payload) => {
  const cfg = portalConfig();
  return portal.postReport(cfg.portal, cfg.applicationId, payload);
});

// --------------------------------------------------------------- IPC: xtream
// Panoul XUI raspunde 503 daca il inundam cu cereri, asa ca lasam maxim
// MAX_CONCURRENT cereri in acelasi timp si reincercam o data la 503.
const MAX_CONCURRENT = 4;
let running = 0;
const queue = [];

function schedule(job) {
  return new Promise((resolve, reject) => {
    queue.push({ job, resolve, reject });
    pump();
  });
}

function pump() {
  if (running >= MAX_CONCURRENT || queue.length === 0) return;
  const { job, resolve, reject } = queue.shift();
  running++;
  job().then(resolve, reject).finally(() => {
    running--;
    pump();
  });
}

// Toate cererile catre panou trec prin main process: fara CORS, fara mixed content.
ipcMain.handle('xtream:call', async (_e, { base, username, password, action, params }) => {
  const url = new URL('player_api.php', base.replace(/\/*$/, '/'));
  url.searchParams.set('username', username);
  url.searchParams.set('password', password);
  if (action) url.searchParams.set('action', action);
  for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, v);

  const once = async () => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': server.getUserAgent() }
      });
      if (!res.ok) {
        const err = new Error('Panoul a raspuns cu HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('Raspuns invalid de la panou (nu este JSON)');
      }
    } finally {
      clearTimeout(t);
    }
  };

  return schedule(async () => {
    try {
      return await once();
    } catch (e) {
      if (e.status === 503 || e.status === 429) {
        await new Promise((r) => setTimeout(r, 1500));
        return once();
      }
      throw e;
    }
  });
});

// ---------------------------------------------------------------- IPC: config
ipcMain.handle('store:get', (_e, key, fallback) => store.get(key, fallback));
ipcMain.handle('store:set', (_e, key, value) => {
  store.set(key, value);
  if (key === 'user_agent') applyUserAgent();
  return true;
});
ipcMain.handle('store:delete', (_e, key) => { store.delete(key); return true; });

ipcMain.handle('app:info', () => ({
  name: CONFIG.APP_NAME,
  version: CONFIG.APP_VERSION,
  proxyPort,
  imgPort,
  platform: process.platform,
  userAgent: server.getUserAgent(),
  ...portalConfig()
}));

ipcMain.handle('app:openExternal', (_e, url) => shell.openExternal(url));

// Blocheaza standby-ul cat timp ruleaza video.
ipcMain.handle('app:keepAwake', (_e, on) => {
  if (on && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!on && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
  return true;
});

ipcMain.handle('win:minimize', () => { if (win) win.minimize(); });
ipcMain.handle('win:toggleMaximize', () => {
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('win:close', () => { if (win) win.close(); });

ipcMain.handle('win:fullscreen', (_e, on) => {
  if (!win) return false;
  win.setFullScreen(on === undefined ? !win.isFullScreen() : !!on);
  return win.isFullScreen();
});
