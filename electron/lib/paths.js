'use strict';

const path = require('node:path');

const { ENV, EXECUTABLES, FILE_NAMES } = require('./constants');

function executableName(baseName, platform) {
  return platform === 'win32' ? `${baseName}.exe` : baseName;
}

function mediaToolDir({ isPackaged, resourcesPath, appDir }) {
  if (isPackaged) return resourcesPath;
  return path.join(appDir, FILE_NAMES.RESOURCES_DIR);
}

function daemonBinaryPath({ env, isPackaged, resourcesPath, platform }) {
  if (env[ENV.TWATCHD_BIN]) return env[ENV.TWATCHD_BIN];
  const name = executableName(EXECUTABLES.DAEMON, platform);
  if (isPackaged) return path.join(resourcesPath, name);
  return name;
}

function daemonLogPath(logsDir) {
  return path.join(logsDir, FILE_NAMES.DAEMON_LOG);
}

module.exports = {
  daemonBinaryPath,
  daemonLogPath,
  executableName,
  mediaToolDir,
};
