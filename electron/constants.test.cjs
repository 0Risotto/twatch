'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const constants = require('./lib/constants');

test('shared constants preserve exact IPC, metadatum, env, timeout, and path values', () => {
  assert.equal(constants.APP_NAME, 'twatch');
  assert.equal(constants.APP_ID, 'io.github.risotto.twatch');

  assert.deepEqual(constants.IPC_CHANNELS, {
    UPDATE_STATE: 'twatch:update-state',
    UPDATE_GET_STATE: 'twatch:update-get-state',
    UPDATE_CHECK: 'twatch:update-check',
    UPDATE_DOWNLOAD: 'twatch:update-download',
    UPDATE_INSTALL: 'twatch:update-install',
  });

  assert.deepEqual(constants.UPDATER_STATUS, {
    IDLE: 'idle',
    DISABLED: 'disabled',
    CHECKING: 'checking',
    AVAILABLE: 'available',
    NOT_AVAILABLE: 'not-available',
    DOWNLOADING: 'downloading',
    DOWNLOADED: 'downloaded',
    INSTALLING: 'installing',
    ERROR: 'error',
  });

  assert.deepEqual(constants.UPDATER_REASON, {
    MANAGED: 'managed',
    DEVELOPMENT: 'development',
    PORTABLE: 'portable',
    UNSUPPORTED: 'unsupported',
    UNAVAILABLE: 'unavailable',
  });

  for (const [key, value] of Object.entries(constants.ENV)) assert.equal(value, key);
  assert.deepEqual(constants.TIMEOUTS, {
    UPDATER_CHECK_INTERVAL_MS: 21_600_000,
    UPDATER_INSTALL_DELAY_MS: 150,
    DAEMON_STOP_TIMEOUT_MS: 5_000,
  });
  assert.deepEqual(constants.FILE_NAMES, {
    PACKAGE_TYPE: 'package-type',
    DAEMON_LOG: 'twatchd.log',
    ICON: 'icon.png',
    PRELOAD: 'preload.js',
    RESOURCES_DIR: 'resources',
  });
  assert.deepEqual(constants.EXECUTABLES, {
    DAEMON: 'twatchd',
    FFMPEG: 'ffmpeg',
    FFPROBE: 'ffprobe',
  });
  assert.equal(constants.DAEMON_PROTOCOL.LISTENING_ON, 'twatchd listening on');
  assert.equal(constants.DAEMON_PROTOCOL.ALREADY_RUNNING_AT, 'twatchd is already running at');
  assert.match('twatchd listening on http://127.0.0.1:1234', constants.DAEMON_PROTOCOL.URL_PATTERN);
});

test('shared constants are recursively frozen', () => {
  function assertFrozen(value, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    assert.equal(Object.isFrozen(value), true);
    for (const nested of Object.values(value)) assertFrozen(nested, seen);
  }
  assertFrozen(constants);
});

test('electron-builder metadata and files stay aligned with shared constants', () => {
  const yaml = fs.readFileSync(path.join(__dirname, 'electron-builder.yml'), 'utf8');
  assert.match(yaml, new RegExp(`^appId:\\s*${constants.APP_ID}$`, 'm'));
  assert.match(yaml, new RegExp(`^productName:\\s*${constants.APP_NAME}$`, 'm'));
  assert.match(yaml, /^\s*-\s*lib\/\*\*\/\*\s*$/m);
});
