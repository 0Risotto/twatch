'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
  ENV,
  FILE_NAMES,
  UPDATER_DEFAULT_MANAGED_BY,
  UPDATER_REASON,
} = require('./constants');

function readPackageType(resourcesPath) {
  if (!resourcesPath) return null;
  try {
    const identity = path.join(resourcesPath, FILE_NAMES.PACKAGE_TYPE);
    if (!fs.existsSync(identity)) return null;
    return fs.readFileSync(identity, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function disabledInfo({ app, env, platform, resourcesPath }) {
  if (env[ENV.TWATCH_DISABLE_UPDATER] === '1') {
    return {
      reason: UPDATER_REASON.MANAGED,
      managedBy: env[ENV.TWATCH_UPDATE_MANAGED_BY] || UPDATER_DEFAULT_MANAGED_BY,
    };
  }
  if (!app.isPackaged) return { reason: UPDATER_REASON.DEVELOPMENT };
  if (
    platform === 'win32' &&
    (env[ENV.PORTABLE_EXECUTABLE_FILE] || env[ENV.PORTABLE_EXECUTABLE_DIR])
  ) {
    return { reason: UPDATER_REASON.PORTABLE };
  }
  if (platform === 'linux' && !env[ENV.APPIMAGE]) {
    const packageType = readPackageType(resourcesPath);
    if (!packageType || !['deb', 'rpm', 'pacman'].includes(packageType)) {
      return { reason: UPDATER_REASON.UNSUPPORTED };
    }
  }
  if (platform === 'darwin' && !env[ENV.TWATCH_ALLOW_MAC_UPDATER]) {
    return { reason: UPDATER_REASON.UNSUPPORTED };
  }
  return null;
}

module.exports = { readPackageType, disabledInfo };
