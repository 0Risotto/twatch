'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { daemonBinaryPath, daemonLogPath, executableName, mediaToolDir } = require('./lib/paths');

test('executableName appends .exe only on win32', () => {
  assert.equal(executableName('ffmpeg', 'win32'), 'ffmpeg.exe');
  assert.equal(executableName('ffmpeg', 'linux'), 'ffmpeg');
  assert.equal(executableName('ffmpeg', 'darwin'), 'ffmpeg');
});

test('mediaToolDir uses resourcesPath when packaged and local resources otherwise', () => {
  assert.equal(
    mediaToolDir({ isPackaged: true, resourcesPath: '/opt/twatch/resources', appDir: '/app' }),
    '/opt/twatch/resources',
  );
  assert.equal(
    mediaToolDir({ isPackaged: false, resourcesPath: '/opt/twatch/resources', appDir: '/app' }),
    path.join('/app', 'resources'),
  );
});

test('daemonBinaryPath prefers TWATCHD_BIN and resolves packaged or development names', () => {
  assert.equal(
    daemonBinaryPath({
      env: { TWATCHD_BIN: '/custom/twatchd' },
      isPackaged: true,
      resourcesPath: '/opt/twatch/resources',
      platform: 'linux',
    }),
    '/custom/twatchd',
  );
  assert.equal(
    daemonBinaryPath({
      env: { TWATCHD_BIN: '' },
      isPackaged: true,
      resourcesPath: '/opt/twatch/resources',
      platform: 'win32',
    }),
    path.join('/opt/twatch/resources', 'twatchd.exe'),
  );
  assert.equal(
    daemonBinaryPath({
      env: {},
      isPackaged: true,
      resourcesPath: '/opt/twatch/resources',
      platform: 'linux',
    }),
    path.join('/opt/twatch/resources', 'twatchd'),
  );
  assert.equal(
    daemonBinaryPath({
      env: {},
      isPackaged: false,
      resourcesPath: '/opt/twatch/resources',
      platform: 'linux',
    }),
    'twatchd',
  );
  assert.equal(
    daemonBinaryPath({
      env: {},
      isPackaged: false,
      resourcesPath: '/opt/twatch/resources',
      platform: 'win32',
    }),
    'twatchd.exe',
  );
});

test('daemonLogPath joins the daemon log filename', () => {
  assert.equal(daemonLogPath('/tmp/twatch-logs'), path.join('/tmp/twatch-logs', 'twatchd.log'));
});
