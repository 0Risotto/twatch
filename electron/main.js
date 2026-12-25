'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const {
  APP_ID,
  APP_NAME,
  DAEMON_PROTOCOL,
  ENV,
  FILE_NAMES,
  TIMEOUTS,
  WINDOW_DEFAULTS,
} = require('./lib/constants');
const paths = require('./lib/paths');
const { createUpdaterController } = require('./updater');

app.setName(APP_NAME);

// Chromium's Wayland Ozone backend rejects Vulkan presentation on Linux.
// Fall back to GL/EGL unless the user explicitly opts back into Vulkan.
if (process.platform === 'linux' && process.env[ENV.TWATCH_ENABLE_VULKAN] !== '1') {
  const disabled = new Set(
    (app.commandLine.getSwitchValue('disable-features') || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean),
  );
  disabled.add('Vulkan');
  app.commandLine.appendSwitch('disable-features', [...disabled].join(','));
}

let mainWindow = null;
let daemon = null;
let daemonLog = null;
let daemonOwned = false;
let updater = null;
let started = false;
let quitting = false;
let opened = false;

function mediaToolDir() {
  return paths.mediaToolDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appDir: __dirname,
  });
}

function daemonBinary() {
  return paths.daemonBinaryPath({
    env: process.env,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    platform: process.platform,
  });
}

function daemonLogPath() {
  try {
    return paths.daemonLogPath(app.getPath('logs'));
  } catch {
    return null;
  }
}

function openDaemonLog() {
  try {
    const logPath = daemonLogPath();
    if (!logPath) return null;
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    return fs.createWriteStream(logPath, { flags: 'a' });
  } catch {
    return null;
  }
}

const CSD_DESKTOPS = new Set([
  'gnome',
  'gnome-classic',
  'gnome-flashback',
  'ubuntu',
  'unity',
  'pantheon',
  'budgie',
  'budgie-desktop',
  'niri',
]);

const SSD_DESKTOPS = new Set([
  'kde',
  'plasma',
  'xfce',
  'lxqt',
  'lxde',
  'mate',
  'x-cinnamon',
  'cinnamon',
  'i3',
  'sway',
  'hyprland',
  'bspwm',
  'dwm',
  'awesome',
  'qtile',
  'regolith',
]);

function desktopTokens() {
  return [
    process.env[ENV.XDG_CURRENT_DESKTOP],
    process.env[ENV.XDG_SESSION_DESKTOP],
    process.env[ENV.DESKTOP_SESSION],
  ]
    .filter(Boolean)
    .join(':')
    .split(':')
    .map(token => token.trim().toLowerCase())
    .filter(Boolean);
}

function shouldUseFramelessWindow() {
  if (process.platform !== 'linux') return false;
  if (process.env[ENV.NIRI_SOCKET]) return true;
  if (String(process.env[ENV.XDG_SESSION_TYPE] || '').toLowerCase() !== 'wayland') return false;
  const tokens = desktopTokens();
  if (tokens.some(token => SSD_DESKTOPS.has(token))) return false;
  return tokens.some(token => CSD_DESKTOPS.has(token));
}

function stopDaemon() {
  quitting = true;
  if (daemon && daemonOwned && !daemon.killed) {
    daemon.kill('SIGTERM');
  }
}

function stopDaemonAndWait(timeoutMs = TIMEOUTS.DAEMON_STOP_TIMEOUT_MS) {
  return new Promise(resolve => {
    const child = daemon;
    const owned = Boolean(child && daemonOwned && !child.killed);
    stopDaemon();
    if (!owned) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once('exit', finish);
  });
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

  const frameless = shouldUseFramelessWindow();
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
  const match = line.match(DAEMON_PROTOCOL.URL_PATTERN);
  if (!match) return;
  if (line.includes(DAEMON_PROTOCOL.LISTENING_ON)) {
    createWindow(match[0]);
    return;
  }
  if (line.includes(DAEMON_PROTOCOL.ALREADY_RUNNING_AT)) {
    daemonOwned = false;
    createWindow(match[0]);
  }
}

function startDaemon() {
  if (started) return;
  started = true;

  const binary = daemonBinary();
  if (app.isPackaged) {
    if (!fs.existsSync(binary)) {
      fail(`The bundled twatchd daemon is missing at ${binary}`);
      return;
    }
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(binary, 0o755);
      } catch {
        // The packaged file may already be executable.
      }
    }
  }

  daemonLog = openDaemonLog();
  daemonLog?.write(`\n[twatch-electron] starting ${binary}\n`);

  daemon = spawn(binary, ['--port', '0'], {
    env: {
      ...process.env,
      PATH: [mediaToolDir(), process.env[ENV.PATH]].filter(Boolean).join(path.delimiter),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  daemonOwned = true;

  let buffer = '';
  daemon.stdout.setEncoding('utf8');
  daemon.stdout.on('data', chunk => {
    daemonLog?.write(chunk);
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) handleDaemonLine(line);
    }
  });
  daemon.stderr.setEncoding('utf8');
  daemon.stderr.on('data', chunk => {
    daemonLog?.write(chunk);
    console.error(chunk.trimEnd());
  });
  daemon.on('error', error => fail(`Could not start twatchd: ${error.message}`));
  daemon.on('exit', (code, signal) => {
    daemon = null;
    daemonLog?.write(`[twatch-electron] twatchd exited (${signal || code})\n`);
    if (!opened) {
      fail(`twatchd exited before opening the console (${signal || code})`);
    }
  });
}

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
    startDaemon();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', stopDaemon);
  app.on('will-quit', () => updater?.dispose());
}
