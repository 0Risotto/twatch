'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const test = require('node:test');

const { createDaemonService } = require('./lib/daemon-service');

function createFakeLog() {
  const entries = [];
  return {
    entries,
    write(value) {
      entries.push(value);
    },
  };
}

function createFakeStream() {
  const stream = new EventEmitter();
  stream.encoding = null;
  stream.setEncoding = encoding => {
    stream.encoding = encoding;
  };
  return stream;
}

function createFakeChild() {
  const child = new EventEmitter();
  child.stdout = createFakeStream();
  child.stderr = createFakeStream();
  child.killed = false;
  child.kills = [];
  child.kill = signal => {
    child.killed = true;
    child.kills.push(signal);
    return true;
  };
  return child;
}

function createFakeFs({
  exists = true,
  log = createFakeLog(),
  failChmod = false,
  failMkdir = false,
  failCreate = false,
} = {}) {
  const calls = {
    existsSync: [],
    chmodSync: [],
    mkdirSync: [],
    createWriteStream: [],
  };
  return {
    calls,
    log,
    existsSync(target) {
      calls.existsSync.push(target);
      return typeof exists === 'function' ? exists(target) : exists;
    },
    chmodSync(target, mode) {
      calls.chmodSync.push([target, mode]);
      if (failChmod) throw new Error('chmod failed');
    },
    mkdirSync(target, options) {
      calls.mkdirSync.push([target, options]);
      if (failMkdir) throw new Error('mkdir failed');
    },
    createWriteStream(target, options) {
      calls.createWriteStream.push([target, options]);
      if (failCreate) throw new Error('create failed');
      return log;
    },
  };
}

function createFakeTimers() {
  let nextId = 0;
  const pending = new Map();
  const calls = { setTimeout: [], clearTimeout: [] };
  return {
    calls,
    pending,
    api: {
      setTimeout(callback, delay) {
        const id = ++nextId;
        pending.set(id, callback);
        calls.setTimeout.push({ id, delay });
        return id;
      },
      clearTimeout(id) {
        calls.clearTimeout.push(id);
        pending.delete(id);
      },
    },
    fire(id) {
      const callback = pending.get(id);
      pending.delete(id);
      callback();
    },
  };
}

function createHarness(overrides = {}) {
  const spawnCalls = [];
  const child = overrides.child || createFakeChild();
  const log = overrides.log || createFakeLog();
  const fsImpl =
    overrides.fs ||
    createFakeFs({
      log,
      failChmod: overrides.failChmod,
      failMkdir: overrides.failMkdir,
      failCreate: overrides.failCreate,
      exists: overrides.exists,
    });
  const timers = overrides.timers || createFakeTimers();
  const events = { lines: [], stderr: [], errors: [], exits: [] };
  const service = createDaemonService({
    spawn(...args) {
      spawnCalls.push(args);
      return child;
    },
    fs: fsImpl,
    env: overrides.env || { PATH: '/usr/bin' },
    platform: overrides.platform || 'linux',
    isPackaged: overrides.isPackaged ?? false,
    resourcesPath: overrides.resourcesPath || '/opt/twatch/resources',
    appDir: overrides.appDir || '/app/electron',
    getLogsDir: overrides.getLogsDir || (() => '/tmp/twatch-logs'),
    onLine: line => events.lines.push(line),
    onStderr: text => events.stderr.push(text),
    onError: message => events.errors.push(message),
    onExit: (code, signal) => events.exits.push({ code, signal }),
    timers: timers.api,
  });
  return { service, spawnCalls, child, log, fsImpl, timers, events };
}

test('start spawns once with preserved args, env PATH, and log handling', () => {
  const { service, spawnCalls, child, log, fsImpl, events } = createHarness({
    env: { PATH: '/usr/bin', TWATCHD_BIN: '/custom/twatchd', KEEP: 'yes' },
    appDir: '/app/electron',
  });

  service.start();
  service.start();

  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0][0], '/custom/twatchd');
  assert.deepEqual(spawnCalls[0][1], ['--port', '0']);
  assert.deepEqual(spawnCalls[0][2], {
    env: {
      PATH: [path.join('/app/electron', 'resources'), '/usr/bin'].join(path.delimiter),
      TWATCHD_BIN: '/custom/twatchd',
      KEEP: 'yes',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  assert.equal(child.stdout.encoding, 'utf8');
  assert.equal(child.stderr.encoding, 'utf8');
  assert.deepEqual(fsImpl.calls.mkdirSync, [['/tmp/twatch-logs', { recursive: true }]]);
  assert.deepEqual(fsImpl.calls.createWriteStream, [
    ['/tmp/twatch-logs/twatchd.log', { flags: 'a' }],
  ]);
  assert.equal(log.entries[0], '\n[twatch-electron] starting /custom/twatchd\n');

  child.stdout.emit('data', 'twatchd listen');
  child.stdout.emit('data', 'ing on http://127.0.0.1:4321\n\n  ready  \r\npartial');
  assert.deepEqual(events.lines, ['twatchd listening on http://127.0.0.1:4321', 'ready']);
  assert.ok(log.entries.includes('twatchd listen'));
  assert.ok(log.entries.includes('ing on http://127.0.0.1:4321\n\n  ready  \r\npartial'));

  child.stdout.emit('data', ' line\n');
  assert.deepEqual(events.lines, [
    'twatchd listening on http://127.0.0.1:4321',
    'ready',
    'partial line',
  ]);

  child.stderr.emit('data', ' warning \n');
  assert.deepEqual(events.stderr, [' warning']);
  assert.ok(log.entries.includes(' warning \n'));
});

test('packaged start checks, chmods (except win32), and logs missing binaries', () => {
  const packaged = createHarness({
    isPackaged: true,
    resourcesPath: '/opt/twatch/resources',
  });
  packaged.service.start();
  assert.deepEqual(packaged.fsImpl.calls.existsSync, ['/opt/twatch/resources/twatchd']);
  assert.deepEqual(packaged.fsImpl.calls.chmodSync, [['/opt/twatch/resources/twatchd', 0o755]]);
  assert.equal(packaged.spawnCalls.length, 1);
  assert.equal(
    packaged.spawnCalls[0][2].env.PATH,
    ['/opt/twatch/resources', '/usr/bin'].join(path.delimiter),
  );

  const win = createHarness({ isPackaged: true, platform: 'win32' });
  win.service.start();
  assert.deepEqual(win.fsImpl.calls.existsSync, [
    path.join('/opt/twatch/resources', 'twatchd.exe'),
  ]);
  assert.deepEqual(win.fsImpl.calls.chmodSync, []);
  assert.equal(win.spawnCalls.length, 1);

  const chmodFailure = createHarness({ isPackaged: true, failChmod: true });
  chmodFailure.service.start();
  assert.equal(chmodFailure.spawnCalls.length, 1);

  const missing = createHarness({ isPackaged: true, exists: false });
  missing.service.start();
  missing.service.start();
  assert.equal(missing.spawnCalls.length, 0);
  assert.deepEqual(missing.events.errors, [
    'The bundled twatchd daemon is missing at /opt/twatch/resources/twatchd',
  ]);
});

test('log setup failures are swallowed without blocking spawn', () => {
  const failedLogs = createHarness({
    getLogsDir: () => {
      throw new Error('no logs dir');
    },
  });
  failedLogs.service.start();
  assert.equal(failedLogs.spawnCalls.length, 1);
  assert.equal(failedLogs.fsImpl.calls.mkdirSync.length, 0);

  const failedMkdir = createHarness({ failMkdir: true });
  failedMkdir.service.start();
  assert.equal(failedMkdir.spawnCalls.length, 1);

  const failedCreate = createHarness({ failCreate: true });
  failedCreate.service.start();
  assert.equal(failedCreate.spawnCalls.length, 1);
  failedCreate.child.stdout.emit('data', 'line\n');
  assert.deepEqual(failedCreate.events.lines, ['line']);
});

test('spawn errors and exit events keep the observed callbacks and log lines', () => {
  const { service, child, log, events } = createHarness();
  service.start();

  child.emit('error', new Error('boom'));
  assert.deepEqual(events.errors, ['Could not start twatchd: boom']);

  service.stop();
  assert.deepEqual(child.kills, ['SIGTERM']);

  child.emit('exit', null, 'SIGTERM');
  assert.deepEqual(events.exits, [{ code: null, signal: 'SIGTERM' }]);
  assert.equal(log.entries.at(-1), '[twatch-electron] twatchd exited (SIGTERM)\n');
  service.stop();
  assert.deepEqual(child.kills, ['SIGTERM']);

  const zero = createHarness();
  zero.service.start();
  zero.child.emit('exit', 0, null);
  assert.equal(zero.log.entries.at(-1), '[twatch-electron] twatchd exited (0)\n');
  assert.deepEqual(zero.events.exits, [{ code: 0, signal: null }]);
});

test('stop only signals owned live daemons and respects released ownership', () => {
  const { service, child, events } = createHarness();
  service.start();

  service.stop();
  assert.deepEqual(child.kills, ['SIGTERM']);
  service.stop();
  assert.deepEqual(child.kills, ['SIGTERM']);

  child.emit('exit', 0, null);
  assert.deepEqual(events.exits, [{ code: 0, signal: null }]);

  const alreadyRunning = createHarness();
  alreadyRunning.service.start();
  alreadyRunning.service.releaseOwnership();
  alreadyRunning.service.stop();
  assert.deepEqual(alreadyRunning.child.kills, []);
});

test('stopAndWait resolves on exit, clears its timer, and keeps permanent exit listener', async () => {
  const timers = createFakeTimers();
  const { service, child } = createHarness({ timers });
  service.start();
  assert.equal(child.listenerCount('exit'), 1);

  const wait = service.stopAndWait();
  assert.deepEqual(child.kills, ['SIGTERM']);
  assert.deepEqual(timers.calls.setTimeout, [{ id: 1, delay: 5000 }]);
  assert.equal(child.listenerCount('exit'), 2);

  child.emit('exit', 0, null);
  await wait;
  assert.deepEqual(timers.calls.clearTimeout, [1]);
  assert.equal(timers.pending.size, 0);
  assert.equal(child.listenerCount('exit'), 1);
});

test('stopAndWait times out, removes its listener, and resolves immediately when not owned', async () => {
  const timers = createFakeTimers();
  const { service, child } = createHarness({ timers });
  service.start();

  const wait = service.stopAndWait(1234);
  assert.deepEqual(timers.calls.setTimeout, [{ id: 1, delay: 1234 }]);
  assert.equal(child.listenerCount('exit'), 2);
  timers.fire(1);
  await wait;
  assert.equal(timers.pending.size, 0);
  assert.equal(child.listenerCount('exit'), 1);

  const neverStarted = createHarness({ timers: createFakeTimers() });
  await neverStarted.service.stopAndWait(5000);
  assert.deepEqual(neverStarted.timers.calls.setTimeout, []);

  const released = createHarness({ timers: createFakeTimers() });
  released.service.start();
  released.service.releaseOwnership();
  await released.service.stopAndWait(5000);
  assert.deepEqual(released.child.kills, []);
  assert.deepEqual(released.timers.calls.setTimeout, []);

  const killed = createHarness({ timers: createFakeTimers() });
  killed.service.start();
  killed.child.killed = true;
  await killed.service.stopAndWait(5000);
  assert.deepEqual(killed.child.kills, []);
  assert.deepEqual(killed.timers.calls.setTimeout, []);
});
