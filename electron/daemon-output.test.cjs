'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { DAEMON_LINE_KIND, parseDaemonLine } = require('./lib/daemon-output');

test('parseDaemonLine classifies listening lines with the extracted URL', () => {
  assert.deepEqual(
    parseDaemonLine('twatchd listening on http://127.0.0.1:4321'),
    { kind: DAEMON_LINE_KIND.LISTENING, url: 'http://127.0.0.1:4321' },
  );
  assert.deepEqual(
    parseDaemonLine('twatchd listening on https://127.0.0.1:4321/console?x=1'),
    { kind: DAEMON_LINE_KIND.LISTENING, url: 'https://127.0.0.1:4321/console?x=1' },
  );
  assert.deepEqual(
    parseDaemonLine('2026-01-01 twatchd listening on http://127.0.0.1:4321'),
    { kind: DAEMON_LINE_KIND.LISTENING, url: 'http://127.0.0.1:4321' },
  );
});

test('parseDaemonLine classifies already-running lines with the extracted URL', () => {
  assert.deepEqual(
    parseDaemonLine('twatchd is already running at http://127.0.0.1:9876'),
    { kind: DAEMON_LINE_KIND.ALREADY_RUNNING, url: 'http://127.0.0.1:9876' },
  );
  assert.deepEqual(
    parseDaemonLine('prefix twatchd is already running at http://localhost:8080 suffix'),
    { kind: DAEMON_LINE_KIND.ALREADY_RUNNING, url: 'http://localhost:8080' },
  );
});

test('parseDaemonLine prefers listening over already-running and ignores incomplete lines', () => {
  assert.deepEqual(
    parseDaemonLine(
      'twatchd listening on http://127.0.0.1:1111 twatchd is already running at http://127.0.0.1:2222',
    ),
    { kind: DAEMON_LINE_KIND.LISTENING, url: 'http://127.0.0.1:1111' },
  );
  assert.equal(parseDaemonLine('twatchd listening on'), null);
  assert.equal(parseDaemonLine('twatchd is already running at'), null);
  assert.equal(parseDaemonLine('http://127.0.0.1:4321'), null);
  assert.equal(parseDaemonLine('twatchd starting up'), null);
  assert.equal(parseDaemonLine(''), null);
});

test('DAEMON_LINE_KIND is frozen and stable', () => {
  assert.equal(Object.isFrozen(DAEMON_LINE_KIND), true);
  assert.deepEqual(DAEMON_LINE_KIND, {
    LISTENING: 'listening',
    ALREADY_RUNNING: 'already-running',
  });
});
