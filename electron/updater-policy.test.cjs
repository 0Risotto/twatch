'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { disabledInfo, readPackageType } = require('./lib/updater-policy');

function packagedApp(overrides = {}) {
  return { isPackaged: true, ...overrides };
}

function resourcesWithPackageType(t, contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twatch-package-type-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (contents !== undefined) fs.writeFileSync(path.join(dir, 'package-type'), contents);
  return dir;
}

test('disabledInfo disables Nix-managed builds before other checks', () => {
  assert.deepEqual(
    disabledInfo({
      app: packagedApp({ isPackaged: false }),
      env: { TWATCH_DISABLE_UPDATER: '1', TWATCH_UPDATE_MANAGED_BY: 'NixOS' },
      platform: 'linux',
      resourcesPath: null,
    }),
    { reason: 'managed', managedBy: 'NixOS' },
  );
  assert.deepEqual(
    disabledInfo({
      app: packagedApp(),
      env: { TWATCH_DISABLE_UPDATER: '1' },
      platform: 'linux',
      resourcesPath: null,
    }),
    { reason: 'managed', managedBy: 'your system package manager' },
  );
  assert.equal(
    disabledInfo({
      app: packagedApp(),
      env: { TWATCH_DISABLE_UPDATER: 'true', APPIMAGE: '/tmp/twatch.AppImage' },
      platform: 'linux',
      resourcesPath: null,
    }),
    null,
  );
});

test('disabledInfo handles development and portable builds', () => {
  assert.deepEqual(
    disabledInfo({ app: packagedApp({ isPackaged: false }), env: {}, platform: 'win32', resourcesPath: null }),
    { reason: 'development' },
  );
  assert.deepEqual(
    disabledInfo({
      app: packagedApp(),
      env: { PORTABLE_EXECUTABLE_FILE: 'C:\\twatch-portable.exe' },
      platform: 'win32',
      resourcesPath: null,
    }),
    { reason: 'portable' },
  );
  assert.deepEqual(
    disabledInfo({
      app: packagedApp(),
      env: { PORTABLE_EXECUTABLE_DIR: 'C:\\twatch-portable' },
      platform: 'win32',
      resourcesPath: null,
    }),
    { reason: 'portable' },
  );
  assert.equal(
    disabledInfo({ app: packagedApp(), env: {}, platform: 'win32', resourcesPath: null }),
    null,
  );
});

test('disabledInfo allows only deb, rpm, and pacman unpacked Linux builds', t => {
  for (const packageType of ['deb', 'rpm', 'pacman']) {
    const resourcesPath = resourcesWithPackageType(t, `${packageType}\n`);
    assert.equal(
      disabledInfo({ app: packagedApp(), env: {}, platform: 'linux', resourcesPath }),
      null,
      packageType,
    );
  }
  for (const contents of [undefined, '', 'tar.gz\n']) {
    const resourcesPath = resourcesWithPackageType(t, contents);
    assert.deepEqual(
      disabledInfo({ app: packagedApp(), env: {}, platform: 'linux', resourcesPath }),
      { reason: 'unsupported' },
    );
  }
  assert.deepEqual(
    disabledInfo({ app: packagedApp(), env: {}, platform: 'linux', resourcesPath: '/missing' }),
    { reason: 'unsupported' },
  );
  assert.equal(
    disabledInfo({
      app: packagedApp(),
      env: { APPIMAGE: '/tmp/twatch.AppImage' },
      platform: 'linux',
      resourcesPath: '/missing',
    }),
    null,
  );
});

test('disabledInfo preserves macOS opt-in truthiness behavior', () => {
  assert.deepEqual(
    disabledInfo({ app: packagedApp(), env: {}, platform: 'darwin', resourcesPath: null }),
    { reason: 'unsupported' },
  );
  assert.equal(
    disabledInfo({
      app: packagedApp(),
      env: { TWATCH_ALLOW_MAC_UPDATER: '1' },
      platform: 'darwin',
      resourcesPath: null,
    }),
    null,
  );
  // Existing truthy check means any non-empty value opts in; preserved for now.
  assert.equal(
    disabledInfo({
      app: packagedApp(),
      env: { TWATCH_ALLOW_MAC_UPDATER: '0' },
      platform: 'darwin',
      resourcesPath: null,
    }),
    null,
  );
});

test('readPackageType reads trimmed identity or fails closed to null', t => {
  assert.equal(readPackageType(null), null);
  assert.equal(readPackageType(resourcesWithPackageType(t, 'deb\n')), 'deb');
  assert.equal(readPackageType(resourcesWithPackageType(t, '  rpm  ')), 'rpm');
  assert.equal(readPackageType(resourcesWithPackageType(t, '')), null);
  assert.equal(readPackageType(resourcesWithPackageType(t, undefined)), null);
  assert.equal(readPackageType(path.join(os.tmpdir(), 'twatch-missing-resources')), null);

  const dir = resourcesWithPackageType(t, undefined);
  fs.mkdirSync(path.join(dir, 'package-type'));
  assert.equal(readPackageType(dir), null);
});

test('updater.js keeps createUpdaterController and disabledInfo exports', () => {
  const updater = require('./updater');
  assert.equal(typeof updater.createUpdaterController, 'function');
  assert.equal(updater.disabledInfo, disabledInfo);
});
