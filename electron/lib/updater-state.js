'use strict';

const { UPDATER_STATUS } = require('./constants');

const AUTO_CHECK_STATUSES = Object.freeze([
  UPDATER_STATUS.IDLE,
  UPDATER_STATUS.NOT_AVAILABLE,
  UPDATER_STATUS.ERROR,
]);

const NON_CHECKABLE_STATUSES = Object.freeze([
  UPDATER_STATUS.DISABLED,
  UPDATER_STATUS.CHECKING,
  UPDATER_STATUS.DOWNLOADING,
  UPDATER_STATUS.INSTALLING,
]);

function errorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Update failed';
}

function createInitialState(currentVersion) {
  return {
    status: UPDATER_STATUS.IDLE,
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
}

function deriveCapabilities(status) {
  return {
    canCheck: !NON_CHECKABLE_STATUSES.includes(status),
    canDownload: status === UPDATER_STATUS.AVAILABLE,
    canInstall: status === UPDATER_STATUS.DOWNLOADED,
  };
}

function applyStatePatch(state, patch, currentVersion) {
  const next = { ...state, ...patch, currentVersion };
  Object.assign(next, deriveCapabilities(next.status));
  return next;
}

function shouldAutoCheck(status) {
  return AUTO_CHECK_STATUSES.includes(status);
}

function checkingPatch() {
  return { status: UPDATER_STATUS.CHECKING, message: null };
}

function availablePatch(info, checkedAt = Date.now()) {
  return {
    status: UPDATER_STATUS.AVAILABLE,
    version: info?.version ?? null,
    message: null,
    checkedAt,
    progress: null,
    bytesPerSecond: null,
    transferred: null,
    total: null,
  };
}

function notAvailablePatch(checkedAt = Date.now()) {
  return {
    status: UPDATER_STATUS.NOT_AVAILABLE,
    version: null,
    message: null,
    checkedAt,
  };
}

function downloadProgressPatch(progress) {
  return {
    status: UPDATER_STATUS.DOWNLOADING,
    progress: Number.isFinite(progress?.percent) ? progress.percent : null,
    bytesPerSecond: Number.isFinite(progress?.bytesPerSecond) ? progress.bytesPerSecond : null,
    transferred: Number.isFinite(progress?.transferred) ? progress.transferred : null,
    total: Number.isFinite(progress?.total) ? progress.total : null,
  };
}

function downloadedPatch(info, previousVersion, checkedAt = Date.now()) {
  return {
    status: UPDATER_STATUS.DOWNLOADED,
    version: info?.version ?? previousVersion,
    progress: 100,
    message: null,
    checkedAt,
  };
}

function errorPatch(error, checkedAt = Date.now()) {
  return {
    status: UPDATER_STATUS.ERROR,
    message: errorMessage(error),
    checkedAt,
  };
}

function startingDownloadPatch() {
  return {
    status: UPDATER_STATUS.DOWNLOADING,
    progress: 0,
    bytesPerSecond: null,
    transferred: null,
    total: null,
  };
}

function installingPatch() {
  return { status: UPDATER_STATUS.INSTALLING, message: null };
}

module.exports = {
  AUTO_CHECK_STATUSES,
  NON_CHECKABLE_STATUSES,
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
};
