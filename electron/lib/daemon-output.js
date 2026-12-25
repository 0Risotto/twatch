'use strict';

const { DAEMON_PROTOCOL } = require('./constants');

const DAEMON_LINE_KIND = Object.freeze({
  LISTENING: 'listening',
  ALREADY_RUNNING: 'already-running',
});

function parseDaemonLine(line) {
  const match = line.match(DAEMON_PROTOCOL.URL_PATTERN);
  if (!match) return null;
  if (line.includes(DAEMON_PROTOCOL.LISTENING_ON)) {
    return { kind: DAEMON_LINE_KIND.LISTENING, url: match[0] };
  }
  if (line.includes(DAEMON_PROTOCOL.ALREADY_RUNNING_AT)) {
    return { kind: DAEMON_LINE_KIND.ALREADY_RUNNING, url: match[0] };
  }
  return null;
}

module.exports = {
  DAEMON_LINE_KIND,
  parseDaemonLine,
};
