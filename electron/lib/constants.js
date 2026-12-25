'use strict';

// Shared constants for the Electron main/updater processes and build scripts.
// preload.js is intentionally self-contained because it runs sandboxed; keep
// its IPC channel literals in sync with IPC_CHANNELS (see preload.test.cjs).

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}

module.exports = deepFreeze({
  APP_NAME: 'twatch',
  APP_ID: 'io.github.risotto.twatch',

  IPC_CHANNELS: {
    UPDATE_STATE: 'twatch:update-state',
    UPDATE_GET_STATE: 'twatch:update-get-state',
    UPDATE_CHECK: 'twatch:update-check',
    UPDATE_DOWNLOAD: 'twatch:update-download',
    UPDATE_INSTALL: 'twatch:update-install',
  },

  UPDATER_STATUS: {
    IDLE: 'idle',
    DISABLED: 'disabled',
    CHECKING: 'checking',
    AVAILABLE: 'available',
    NOT_AVAILABLE: 'not-available',
    DOWNLOADING: 'downloading',
    DOWNLOADED: 'downloaded',
    INSTALLING: 'installing',
    ERROR: 'error',
  },

  UPDATER_REASON: {
    MANAGED: 'managed',
    DEVELOPMENT: 'development',
    PORTABLE: 'portable',
    UNSUPPORTED: 'unsupported',
    UNAVAILABLE: 'unavailable',
  },

  UPDATER_DEFAULT_MANAGED_BY: 'your system package manager',

  ENV: {
    TWATCH_ENABLE_VULKAN: 'TWATCH_ENABLE_VULKAN',
    TWATCHD_BIN: 'TWATCHD_BIN',
    TWATCH_DISABLE_UPDATER: 'TWATCH_DISABLE_UPDATER',
    TWATCH_UPDATE_MANAGED_BY: 'TWATCH_UPDATE_MANAGED_BY',
    TWATCH_ALLOW_MAC_UPDATER: 'TWATCH_ALLOW_MAC_UPDATER',
    PORTABLE_EXECUTABLE_FILE: 'PORTABLE_EXECUTABLE_FILE',
    PORTABLE_EXECUTABLE_DIR: 'PORTABLE_EXECUTABLE_DIR',
    APPIMAGE: 'APPIMAGE',
    XDG_CURRENT_DESKTOP: 'XDG_CURRENT_DESKTOP',
    XDG_SESSION_DESKTOP: 'XDG_SESSION_DESKTOP',
    DESKTOP_SESSION: 'DESKTOP_SESSION',
    XDG_SESSION_TYPE: 'XDG_SESSION_TYPE',
    NIRI_SOCKET: 'NIRI_SOCKET',
    PATH: 'PATH',
  },

  TIMEOUTS: {
    UPDATER_CHECK_INTERVAL_MS: 6 * 60 * 60 * 1_000,
    UPDATER_INSTALL_DELAY_MS: 150,
    DAEMON_STOP_TIMEOUT_MS: 5_000,
  },

  FILE_NAMES: {
    PACKAGE_TYPE: 'package-type',
    DAEMON_LOG: 'twatchd.log',
    ICON: 'icon.png',
    PRELOAD: 'preload.js',
    RESOURCES_DIR: 'resources',
  },

  EXECUTABLES: {
    DAEMON: 'twatchd',
    FFMPEG: 'ffmpeg',
    FFPROBE: 'ffprobe',
  },

  DAEMON_PROTOCOL: {
    LISTENING_ON: 'twatchd listening on',
    ALREADY_RUNNING_AT: 'twatchd is already running at',
    URL_PATTERN: /https?:\/\/[^\s]+/,
  },

  WINDOW_DEFAULTS: {
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#131722',
  },

  UPDATER_DEFAULTS: {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
  },
});
