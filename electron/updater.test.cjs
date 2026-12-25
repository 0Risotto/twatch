'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createUpdaterController } = require('./updater');

const silentLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
};

function harness(overrides = {}) {
  const handlers = new Map();
  const sent = [];
  const webContents = {
    send: (channel, state) => sent.push([channel, state]),
  };
  const win = {
    destroyed: false,
    webContents,
    isDestroyed() {
      return this.destroyed;
    },
  };
  const ipcMain = {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  };
  const app = {
    isPackaged: true,
    getVersion: () => '0.4.3',
    ...overrides.app,
  };
  const invoke = (channel, event = { sender: webContents }, ...args) => {
    const handler = handlers.get(channel);
    assert.ok(handler, `missing IPC handler ${channel}`);
    return handler(event, ...args);
  };
  return { app, ipcMain, win, sent, invoke, handlers };
}

function fakeUpdater() {
  const updater = new EventEmitter();
  updater.checks = 0;
  updater.downloads = 0;
  updater.quitArgs = null;
  updater.checkForUpdates = async () => {
    updater.checks += 1;
    return null;
  };
  updater.downloadUpdate = async () => {
    updater.downloads += 1;
    return [];
  };
  updater.quitAndInstall = (...args) => {
    updater.quitArgs = args;
  };
  return updater;
}

function controllerFor(overrides = {}) {
  const h = harness(overrides.harness);
  let loaded = false;
  const updater = overrides.updater ?? fakeUpdater();
  const controller = createUpdaterController({
    app: h.app,
    ipcMain: h.ipcMain,
    getWindow: () => h.win,
    env: overrides.env ?? { APPIMAGE: '/tmp/twatch.AppImage' },
    platform: overrides.platform ?? 'linux',
    resourcesPath: overrides.resourcesPath ?? '/missing-resources',
    loadUpdater: () => {
      loaded = true;
      return { autoUpdater: updater };
    },
    logger: silentLogger,
    checkIntervalMs: 60_000,
    installDelayMs: 1,
    ...overrides.options,
  });
  return { ...h, controller, updater, wasLoaded: () => loaded };
}

test('disables self-update for Nix-managed builds without loading electron-updater', async () => {
  const { controller, invoke, wasLoaded } = controllerFor({
    env: { TWATCH_DISABLE_UPDATER: '1', TWATCH_UPDATE_MANAGED_BY: 'NixOS' },
  });
  const state = controller.init();
  assert.equal(state.status, 'disabled');
  assert.equal(state.reason, 'managed');
  assert.equal(state.managedBy, 'NixOS');
  assert.equal(wasLoaded(), false);
  assert.equal(state.canCheck, false);
  const checked = await invoke('twatch:update-check');
  assert.equal(checked.status, 'disabled');
  controller.dispose();
});

test('disables self-update for development, portable Windows, and unpacked Linux builds', () => {
  const dev = controllerFor({ harness: { app: { isPackaged: false } } });
  assert.equal(dev.controller.init().reason, 'development');

  const portable = controllerFor({
    platform: 'win32',
    env: { PORTABLE_EXECUTABLE_FILE: 'C:\\twatch-portable.exe' },
  });
  assert.equal(portable.controller.init().reason, 'portable');

  const unpacked = controllerFor({
    platform: 'linux',
    env: {},
    resourcesPath: '/missing-resources',
  });
  assert.equal(unpacked.controller.init().reason, 'unsupported');
});

test('allows Debian packages to use electron-updater', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twatch-package-type-'));
  fs.writeFileSync(path.join(dir, 'package-type'), 'deb\n');
  const { controller, updater, wasLoaded } = controllerFor({
    platform: 'linux',
    resourcesPath: dir,
  });
  try {
    controller.init();
    assert.equal(wasLoaded(), true);
    assert.equal(updater.checks, 1);
  } finally {
    controller.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checks, downloads, reports progress, installs, and rejects untrusted IPC senders', async () => {
  const stopped = [];
  const { controller, updater, sent, invoke, handlers } = controllerFor({
    options: { stopDaemon: async () => stopped.push('stopped') },
  });
  try {
    const initial = controller.init();
    assert.equal(initial.status, 'checking');
    await Promise.resolve();
    assert.equal(updater.checks, 1);
    assert.equal(updater.autoDownload, false);
    assert.equal(updater.autoInstallOnAppQuit, true);
    assert.deepEqual(updater.crossOriginHeaders(), []);

    await assert.rejects(
      () =>
        handlers.get('twatch:update-get-state')({
          sender: {},
        }),
      /Untrusted update request/,
    );

    updater.emit('update-available', { version: '0.4.4' });
    assert.equal(controller.getState().status, 'available');
    assert.equal(controller.getState().version, '0.4.4');
    assert.equal(controller.getState().canDownload, true);

    await invoke('twatch:update-download');
    assert.equal(updater.downloads, 1);
    updater.emit('download-progress', {
      percent: 42.5,
      bytesPerSecond: 1024,
      transferred: 425,
      total: 1000,
    });
    assert.equal(controller.getState().status, 'downloading');
    assert.equal(controller.getState().progress, 42.5);

    updater.emit('update-downloaded', { version: '0.4.4' });
    assert.equal(controller.getState().status, 'downloaded');
    assert.equal(controller.getState().canInstall, true);

    await invoke('twatch:update-install');
    assert.equal(controller.getState().status, 'installing');
    assert.deepEqual(stopped, ['stopped']);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(updater.quitArgs, [false, true]);
    assert.ok(sent.some(([channel, state]) => channel === 'twatch:update-state' && state.status === 'downloaded'));
  } finally {
    controller.dispose();
  }
});

test('surfaces updater errors and allows retrying a check', async () => {
  const { controller, updater } = controllerFor();
  try {
    controller.init();
    updater.emit('error', new Error('network offline'));
    assert.equal(controller.getState().status, 'error');
    assert.equal(controller.getState().message, 'network offline');
    assert.equal(controller.getState().canCheck, true);
    await controller.check();
    assert.equal(updater.checks, 2);
  } finally {
    controller.dispose();
  }
});

test('disposes updater listeners and reports unavailable when loading fails', () => {
  const { controller, updater } = controllerFor();
  controller.init();
  assert.equal(updater.listenerCount('update-available'), 1);
  assert.equal(updater.listenerCount('error'), 1);
  controller.dispose();
  controller.dispose();
  assert.equal(updater.listenerCount('update-available'), 0);
  assert.equal(updater.listenerCount('error'), 0);

  const failed = controllerFor({
    options: {
      loadUpdater: () => {
        throw new Error('missing electron-updater');
      },
    },
  });
  try {
    const state = failed.controller.init();
    assert.equal(state.status, 'disabled');
    assert.equal(state.reason, 'unavailable');
    assert.equal(state.message, 'missing electron-updater');
  } finally {
    failed.controller.dispose();
  }
});
