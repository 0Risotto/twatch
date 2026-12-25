'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const {
  APP_ID,
  APP_NAME,
  FILE_NAMES,
  TIMEOUTS,
  WINDOW_DEFAULTS,
} = require('./lib/constants');
const { createDaemonService } = require('./lib/daemon-service');
const { DAEMON_LINE_KIND, parseDaemonLine } = require('./lib/daemon-output');
const { resolveDisabledFeatures } = require('./lib/linux-graphics');
const { shouldUseFramelessWindow } = require('./lib/linux-desktop');
const paths = require('./lib/paths');
const { createUpdaterController } = require('./updater');

app.setName(APP_NAME);

// Chromium's Wayland Ozone backend rejects Vulkan presentation on Linux.
// Fall back to GL/EGL unless the user explicitly opts back into Vulkan.
const disabledFeatures = resolveDisabledFeatures({
  platform: process.platform,
  env: process.env,
  currentValue: app.commandLine.getSwitchValue('disable-features'),
});
if (disabledFeatures !== null) {
  app.commandLine.appendSwitch('disable-features', disabledFeatures);
}

let mainWindow = null;
let updater = null;
let quitting = false;
let opened = false;

function daemonLogPath() {
  try {
    return paths.daemonLogPath(app.getPath('logs'));
  } catch {
    return null;
  }
}

function stopDaemon() {
  quitting = true;
  daemonService.stop();
}

function stopDaemonAndWait(timeoutMs = TIMEOUTS.DAEMON_STOP_TIMEOUT_MS) {
  quitting = true;
  return daemonService.stopAndWait(timeoutMs);
}

function fail(message) {
  if (quitting) return;
  quitting = true;
  const logPath = daemonLogPath();
  const detail = logPath ? `${message}\n\nDaemon log: ${logPath}` : String(message);
  console.error(`twatch-electron: ${detail}`);
  dialog.showErrorBox('twatch could not start', detail);
  app.quit();
}

function createWindow(url) {
  if (mainWindow) {
    mainWindow.loadURL(url);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    return;
  }

  const frameless = shouldUseFramelessWindow({ platform: process.platform, env: process.env });
  const options = {
    ...WINDOW_DEFAULTS,
    icon: path.join(__dirname, FILE_NAMES.ICON),
    webPreferences: {
      preload: path.join(__dirname, FILE_NAMES.PRELOAD),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  if (frameless && process.platform === 'linux') {
    options.titleBarStyle = 'hidden';
  }

  const win = new BrowserWindow(options);
  mainWindow = win;
  opened = true;
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url: external }) => {
    if (/^https?:\/\//i.test(external)) void shell.openExternal(external);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const target = new URL(targetUrl);
      if (target.origin === new URL(url).origin) return;
      event.preventDefault();
      if (target.protocol === 'http:' || target.protocol === 'https:') {
        void shell.openExternal(targetUrl);
      }
    } catch {
      event.preventDefault();
    }
  });
  win.webContents.on('did-fail-load', (_event, code, description, failedUrl) => {
    if (failedUrl.startsWith('http://127.0.0.1')) {
      fail(`Could not load the local console: ${description} (${code})`);
    }
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    mainWindow = null;
  });
  win.loadURL(url);
}

function handleDaemonLine(line) {
  const parsed = parseDaemonLine(line);
  if (!parsed) return;
  if (parsed.kind === DAEMON_LINE_KIND.LISTENING) {
    createWindow(parsed.url);
    return;
  }
  if (parsed.kind === DAEMON_LINE_KIND.ALREADY_RUNNING) {
    daemonService.releaseOwnership();
    createWindow(parsed.url);
  }
}

const daemonService = createDaemonService({
  spawn,
  fs,
  env: process.env,
  platform: process.platform,
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  appDir: __dirname,
  getLogsDir: () => app.getPath('logs'),
  onLine: handleDaemonLine,
  onError: fail,
  onExit: (code, signal) => {
    if (!opened) {
      fail(`twatchd exited before opening the console (${signal || code})`);
    }
  },
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);
    updater = createUpdaterController({
      app,
      ipcMain,
      getWindow: () => mainWindow,
      stopDaemon: stopDaemonAndWait,
      env: process.env,
    });
    updater.init();
    daemonService.start();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', stopDaemon);
  app.on('will-quit', () => updater?.dispose());
}
