'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { IPC_CHANNELS } = require('./lib/constants');

function loadPreload() {
  const listeners = new Map();
  const invocations = [];
  const exposed = {};
  const ipcRenderer = {
    on(channel, handler) {
      listeners.set(channel, handler);
    },
    invoke(channel, ...args) {
      invocations.push([channel, ...args]);
      return Promise.resolve(channel);
    },
  };
  const electron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        exposed[name] = api;
      },
    },
    ipcRenderer,
  };
  const filename = path.join(__dirname, 'preload.js');
  const source = fs.readFileSync(filename, 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(
    source,
    {
      require(id) {
        if (id === 'electron') return electron;
        throw new Error(`preload must stay self-contained; unexpected require(${id})`);
      },
      module,
      exports: module.exports,
      __filename: filename,
      __dirname: __dirname,
    },
    { filename },
  );
  return { exposed, listeners, invocations };
}

test('preload exposes the twatchUpdater bridge with shared channel names', async () => {
  const { exposed, listeners, invocations } = loadPreload();
  assert.deepEqual(Object.keys(exposed), ['twatchUpdater']);
  const api = exposed.twatchUpdater;
  assert.deepEqual(Object.keys(api).sort(), ['check', 'download', 'getState', 'install', 'onState']);
  assert.equal(typeof api.onState, 'function');
  assert.ok(listeners.has(IPC_CHANNELS.UPDATE_STATE));

  await api.getState();
  await api.check();
  await api.download();
  await api.install();
  assert.deepEqual(invocations, [
    [IPC_CHANNELS.UPDATE_GET_STATE],
    [IPC_CHANNELS.UPDATE_CHECK],
    [IPC_CHANNELS.UPDATE_DOWNLOAD],
    [IPC_CHANNELS.UPDATE_INSTALL],
  ]);
});

test('preload isolates listener errors and supports unsubscribe', () => {
  const { exposed, listeners } = loadPreload();
  const handler = listeners.get(IPC_CHANNELS.UPDATE_STATE);
  const received = [];
  const api = exposed.twatchUpdater;

  api.onState(() => {
    throw new Error('bad listener');
  });
  const unsubscribe = api.onState(state => received.push(state));

  const first = { status: 'available' };
  assert.doesNotThrow(() => handler({}, first));
  assert.deepEqual(received, [first]);

  unsubscribe();
  handler({}, { status: 'downloaded' });
  assert.deepEqual(received, [first]);
});
