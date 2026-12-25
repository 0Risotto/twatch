'use strict';

const { ENV } = require('./constants');

function resolveDisabledFeatures({ platform, env = {}, currentValue } = {}) {
  if (platform !== 'linux' || env[ENV.TWATCH_ENABLE_VULKAN] === '1') return null;
  const disabled = new Set(
    (currentValue || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean),
  );
  disabled.add('Vulkan');
  return [...disabled].join(',');
}

module.exports = {
  resolveDisabledFeatures,
};
