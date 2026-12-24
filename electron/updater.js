'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const INSTALL_DELAY_MS = 150;

function errorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Update failed';
}

function readPackageType(resourcesPath) {
  if (!resourcesPath) return null;
  try {
    const identity = path.join(resourcesPath, 'package-type');
    if (!fs.existsSync(identity)) return null;
    return fs.readFileSync(identity, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function disabledInfo({ app, env, platform, resourcesPath }) {
  if (env.TWATCH_DISABLE_UPDATER === '1') {
    return {
      reason: 'managed',
      managedBy: env.TWATCH_UPDATE_MANAGED_BY || 'your system package manager',
    };
  }
  if (!app.isPackaged) return { reason: 'development' };
  if (platform === 'win32' && (env.PORTABLE_EXECUTABLE_FILE || env.PORTABLE_EXECUTABLE_DIR)) {
    return { reason: 'portable' };
  }
  if (platform === 'linux' && !env.APPIMAGE) {
    const packageType = readPackageType(resourcesPath);
    if (!packageType || !['deb', 'rpm', 'pacman'].includes(packageType)) {
      return { reason: 'unsupported' };
    }
  }
  if (platform === 'darwin' && !env.TWATCH_ALLOW_MAC_UPDATER) {
    return { reason: 'unsupported' };
  }
  return null;
}

function createUpdaterController(options) {
  const {
    app,
    ipcMain,
    getWindow,
    stopDaemon = async () => {},
    env = process.env,
    platform = process.platform,
    resourcesPath = process.resourcesPath,
    loadUpdater = () => require('electron-updater'),
    logger = console,
    checkIntervalMs = CHECK_INTERVAL_MS,
    installDelayMs = INSTALL_DELAY_MS,
  } = options;

  const currentVersion = app.getVersion();
  let updater = null;
  let timer = null;
  let installing = false;
  let initialized = false;
  let listeners = [];

  let state = {
    status: 'idle',
    reason: null,
    managedBy: null,
    currentVersion,
    version: null,
    progress: null,
    bytesPerSecond: null,
    transferred: null,
    total: null,
    message: null,
    checkedAt: null,
    canCheck: true,
    canDownload: false,
    canInstall: false,
  };

  function broadcast() {
    const win = getWindow();
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    try {
      win.webContents.send('twatch:update-state', state);
    } catch {
      // Window may be closing.
    }
  }

  function apply(patch) {
    const next = { ...state, ...patch, currentVersion };
    next.canCheck = !['disabled', 'checking', 'downloading', 'installing'].includes(next.status);
    next.canDownload = next.status === 'available';
    next.canInstall = next.status === 'downloaded';
    state = next;
    broadcast();
    return state;
  }

  function assertSender(event) {
    const win = getWindow();
    if (win && event && event.sender !== win.webContents) {
      throw new Error('Untrusted update request');
    }
  }

  function handle(channel, action) {
    ipcMain.handle(channel, async (event, ...args) => {
      assertSender(event);
      return action(...args);
    });
  }

  async function check() {
    if (!updater || !state.canCheck) return state;
    apply({ status: 'checking', message: null });
    try {
      await updater.checkForUpdates();
    } catch (error) {
      if (state.status === 'checking') {
        apply({ status: 'error', message: errorMessage(error), checkedAt: Date.now() });
      }
    }
    return state;
  }

  async function download() {
    if (!updater || state.status !== 'available') return state;
    apply({ status: 'downloading', progress: 0, bytesPerSecond: null, transferred: null, total: null });
    try {
      await updater.downloadUpdate();
    } catch (error) {
      apply({ status: 'error', message: errorMessage(error) });
    }
    return state;
  }

  async function install() {
    if (!updater || state.status !== 'downloaded' || installing) return state;
    installing = true;
    apply({ status: 'installing', message: null });
    try {
      await stopDaemon();
    } catch (error) {
      logger.warn('[updater] Could not stop daemon before update:', error);
    }
    globalThis.setTimeout(() => {
      try {
        updater.quitAndInstall(false, true);
      } catch (error) {
        installing = false;
        apply({ status: 'error', message: errorMessage(error) });
      }
    }, installDelayMs);
    return state;
  }

  handle('twatch:update-get-state', () => state);
  handle('twatch:update-check', () => check());
  handle('twatch:update-download', () => download());
  handle('twatch:update-install', () => install());

  function init() {
    if (initialized) return state;
    initialized = true;
    const disabled = disabledInfo({ app, env, platform, resourcesPath });
    if (disabled) {
      apply({
        status: 'disabled',
        reason: disabled.reason,
        managedBy: disabled.managedBy || null,
        message: null,
      });
      return state;
    }

    try {
      const loaded = loadUpdater();
      updater = loaded.autoUpdater || loaded;
    } catch (error) {
      apply({
        status: 'disabled',
        reason: 'unavailable',
        message: errorMessage(error),
      });
      return state;
    }

    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    updater.crossOriginHeaders = () => [];
    updater.logger = {
      info: (...args) => logger.info('[updater]', ...args),
      warn: (...args) => logger.warn('[updater]', ...args),
      error: (...args) => logger.error('[updater]', ...args),
      debug: (...args) => logger.debug?.('[updater]', ...args),
    };

    const on = (event, handler) => {
      updater.on(event, handler);
      listeners.push([event, handler]);
    };
    on('checking-for-update', () => apply({ status: 'checking', message: null }));
    on('update-available', info =>
      apply({
        status: 'available',
        version: info?.version ?? null,
        message: null,
        checkedAt: Date.now(),
        progress: null,
        bytesPerSecond: null,
        transferred: null,
        total: null,
      }),
    );
    on('update-not-available', () =>
      apply({
        status: 'not-available',
        version: null,
        message: null,
        checkedAt: Date.now(),
      }),
    );
    on('download-progress', progress =>
      apply({
        status: 'downloading',
        progress: Number.isFinite(progress?.percent) ? progress.percent : null,
        bytesPerSecond: Number.isFinite(progress?.bytesPerSecond) ? progress.bytesPerSecond : null,
        transferred: Number.isFinite(progress?.transferred) ? progress.transferred : null,
        total: Number.isFinite(progress?.total) ? progress.total : null,
      }),
    );
    on('update-downloaded', info =>
      apply({
        status: 'downloaded',
        version: info?.version ?? state.version,
        progress: 100,
        message: null,
        checkedAt: Date.now(),
      }),
    );
    on('error', error =>
      apply({
        status: 'error',
        message: errorMessage(error),
        checkedAt: Date.now(),
      }),
    );

    void check();
    timer = globalThis.setInterval(() => {
      if (state.status === 'idle' || state.status === 'not-available' || state.status === 'error') {
        void check();
      }
    }, checkIntervalMs);
    if (typeof timer?.unref === 'function') timer.unref();
    return state;
  }

  function dispose() {
    if (timer) {
      globalThis.clearInterval(timer);
      timer = null;
    }
    if (updater && typeof updater.removeListener === 'function') {
      for (const [event, handler] of listeners) updater.removeListener(event, handler);
    }
    listeners = [];
  }

  return { init, dispose, getState: () => state, check, download, install };
}

module.exports = { createUpdaterController, disabledInfo };
