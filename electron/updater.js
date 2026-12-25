'use strict';

const {
  IPC_CHANNELS,
  TIMEOUTS,
  UPDATER_DEFAULTS,
  UPDATER_REASON,
  UPDATER_STATUS,
} = require('./lib/constants');
const { disabledInfo } = require('./lib/updater-policy');
const {
  applyStatePatch,
  availablePatch,
  checkingPatch,
  createInitialState,
  downloadProgressPatch,
  downloadedPatch,
  errorMessage,
  errorPatch,
  installingPatch,
  notAvailablePatch,
  shouldAutoCheck,
  startingDownloadPatch,
} = require('./lib/updater-state');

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
    checkIntervalMs = TIMEOUTS.UPDATER_CHECK_INTERVAL_MS,
    installDelayMs = TIMEOUTS.UPDATER_INSTALL_DELAY_MS,
  } = options;

  const currentVersion = app.getVersion();
  let updater = null;
  let timer = null;
  let installing = false;
  let initialized = false;
  let listeners = [];

  let state = createInitialState(currentVersion);

  function broadcast() {
    const win = getWindow();
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    try {
      win.webContents.send(IPC_CHANNELS.UPDATE_STATE, state);
    } catch {
      // Window may be closing.
    }
  }

  function apply(patch) {
    state = applyStatePatch(state, patch, currentVersion);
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
    apply(checkingPatch());
    try {
      await updater.checkForUpdates();
    } catch (error) {
      if (state.status === UPDATER_STATUS.CHECKING) {
        apply(errorPatch(error));
      }
    }
    return state;
  }

  async function download() {
    if (!updater || state.status !== UPDATER_STATUS.AVAILABLE) return state;
    apply(startingDownloadPatch());
    try {
      await updater.downloadUpdate();
    } catch (error) {
      apply({ status: UPDATER_STATUS.ERROR, message: errorMessage(error) });
    }
    return state;
  }

  async function install() {
    if (!updater || state.status !== UPDATER_STATUS.DOWNLOADED || installing) return state;
    installing = true;
    apply(installingPatch());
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
        apply({ status: UPDATER_STATUS.ERROR, message: errorMessage(error) });
      }
    }, installDelayMs);
    return state;
  }

  handle(IPC_CHANNELS.UPDATE_GET_STATE, () => state);
  handle(IPC_CHANNELS.UPDATE_CHECK, () => check());
  handle(IPC_CHANNELS.UPDATE_DOWNLOAD, () => download());
  handle(IPC_CHANNELS.UPDATE_INSTALL, () => install());

  function init() {
    if (initialized) return state;
    initialized = true;
    const disabled = disabledInfo({ app, env, platform, resourcesPath });
    if (disabled) {
      apply({
        status: UPDATER_STATUS.DISABLED,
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
        status: UPDATER_STATUS.DISABLED,
        reason: UPDATER_REASON.UNAVAILABLE,
        message: errorMessage(error),
      });
      return state;
    }

    updater.autoDownload = UPDATER_DEFAULTS.autoDownload;
    updater.autoInstallOnAppQuit = UPDATER_DEFAULTS.autoInstallOnAppQuit;
    updater.allowPrerelease = UPDATER_DEFAULTS.allowPrerelease;
    // Host shim expected by updater tests/electron-updater wiring.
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
    on('checking-for-update', () => apply(checkingPatch()));
    on('update-available', info => apply(availablePatch(info)));
    on('update-not-available', () => apply(notAvailablePatch()));
    on('download-progress', progress => apply(downloadProgressPatch(progress)));
    on('update-downloaded', info => apply(downloadedPatch(info, state.version)));
    on('error', error => apply(errorPatch(error)));

    void check();
    timer = globalThis.setInterval(() => {
      if (shouldAutoCheck(state.status)) {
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
