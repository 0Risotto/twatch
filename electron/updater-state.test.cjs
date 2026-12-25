'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  AUTO_CHECK_STATUSES,
  applyStatePatch,
  availablePatch,
  checkingPatch,
  createInitialState,
  deriveCapabilities,
  downloadProgressPatch,
  downloadedPatch,
  errorMessage,
  errorPatch,
  installingPatch,
  notAvailablePatch,
  shouldAutoCheck,
  startingDownloadPatch,
} = require('./lib/updater-state');

test('createInitialState returns the expected idle state shape', () => {
  assert.deepEqual(createInitialState('0.4.3'), {
    status: 'idle',
    reason: null,
    managedBy: null,
    currentVersion: '0.4.3',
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
  });
});

test('deriveCapabilities gates actions by status', () => {
  for (const status of ['idle', 'available', 'not-available', 'downloaded', 'error']) {
    assert.equal(deriveCapabilities(status).canCheck, true, status);
  }
  for (const status of ['disabled', 'checking', 'downloading', 'installing']) {
    assert.equal(deriveCapabilities(status).canCheck, false, status);
  }
  assert.deepEqual(deriveCapabilities('available'), {
    canCheck: true,
    canDownload: true,
    canInstall: false,
  });
  assert.deepEqual(deriveCapabilities('downloaded'), {
    canCheck: true,
    canDownload: false,
    canInstall: true,
  });
});

test('applyStatePatch returns a new state and always preserves currentVersion', () => {
  const initial = createInitialState('0.4.3');
  const available = applyStatePatch(
    initial,
    { status: 'available', version: '0.4.4', currentVersion: 'tampered' },
    '0.4.3',
  );
  assert.notEqual(available, initial);
  assert.equal(initial.status, 'idle');
  assert.equal(initial.canDownload, false);
  assert.equal(available.currentVersion, '0.4.3');
  assert.equal(available.status, 'available');
  assert.equal(available.version, '0.4.4');
  assert.equal(available.canDownload, true);
  assert.equal(available.canInstall, false);
  assert.equal(available.canCheck, true);

  const installing = applyStatePatch(available, installingPatch(), '0.4.3');
  assert.equal(installing.status, 'installing');
  assert.equal(installing.canCheck, false);
  assert.equal(installing.canDownload, false);
  assert.equal(installing.canInstall, false);
});

test('shouldAutoCheck matches the retryable updater statuses', () => {
  assert.deepEqual([...AUTO_CHECK_STATUSES], ['idle', 'not-available', 'error']);
  for (const status of ['idle', 'not-available', 'error']) assert.equal(shouldAutoCheck(status), true);
  for (const status of ['disabled', 'checking', 'available', 'downloading', 'downloaded', 'installing']) {
    assert.equal(shouldAutoCheck(status), false, status);
  }
});

test('errorMessage preserves Error, string, and fallback handling', () => {
  assert.equal(errorMessage(new Error('network offline')), 'network offline');
  assert.equal(errorMessage('failed'), 'failed');
  assert.equal(errorMessage(new Error('')), 'Update failed');
  assert.equal(errorMessage(''), 'Update failed');
  assert.equal(errorMessage(null), 'Update failed');
  assert.equal(errorMessage({ message: 'plain object' }), 'Update failed');
});

test('event patch helpers preserve updater state mappings', () => {
  assert.deepEqual(checkingPatch(), { status: 'checking', message: null });
  assert.deepEqual(availablePatch({ version: '0.4.4' }, 123), {
    status: 'available',
    version: '0.4.4',
    message: null,
    checkedAt: 123,
    progress: null,
    bytesPerSecond: null,
    transferred: null,
    total: null,
  });
  assert.equal(availablePatch(undefined, 123).version, null);
  assert.deepEqual(notAvailablePatch(456), {
    status: 'not-available',
    version: null,
    message: null,
    checkedAt: 456,
  });
  assert.deepEqual(
    downloadProgressPatch({ percent: 42.5, bytesPerSecond: 1024, transferred: 425, total: 1000 }),
    {
      status: 'downloading',
      progress: 42.5,
      bytesPerSecond: 1024,
      transferred: 425,
      total: 1000,
    },
  );
  assert.deepEqual(downloadProgressPatch({ percent: Number.NaN }), {
    status: 'downloading',
    progress: null,
    bytesPerSecond: null,
    transferred: null,
    total: null,
  });
  assert.deepEqual(downloadedPatch({ version: '0.4.4' }, '0.4.3', 789), {
    status: 'downloaded',
    version: '0.4.4',
    progress: 100,
    message: null,
    checkedAt: 789,
  });
  assert.equal(downloadedPatch({}, '0.4.3', 789).version, '0.4.3');
  assert.deepEqual(errorPatch(new Error('network offline'), 999), {
    status: 'error',
    message: 'network offline',
    checkedAt: 999,
  });
  assert.deepEqual(startingDownloadPatch(), {
    status: 'downloading',
    progress: 0,
    bytesPerSecond: null,
    transferred: null,
    total: null,
  });
});
