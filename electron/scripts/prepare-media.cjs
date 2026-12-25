'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { EXECUTABLES } = require('../lib/constants');
const { executableName, mediaToolDir } = require('../lib/paths');

const target = mediaToolDir({
  isPackaged: false,
  resourcesPath: null,
  appDir: path.join(__dirname, '..'),
});
fs.mkdirSync(target, { recursive: true });

function copy(source, name) {
  if (!source || !fs.existsSync(source)) {
    throw new Error(`Missing media tool: ${source}`);
  }
  fs.copyFileSync(source, path.join(target, name));
  fs.chmodSync(path.join(target, name), 0o755);
}

copy(require('ffmpeg-static'), executableName(EXECUTABLES.FFMPEG, process.platform));
copy(require('ffprobe-static').path, executableName(EXECUTABLES.FFPROBE, process.platform));
console.log(`Prepared ffmpeg/ffprobe in ${target}`);
