'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { resolveDisabledFeatures } = require('./lib/linux-graphics');

test('Linux disables Vulkan by default and preserves existing disable-features values', () => {
  assert.equal(resolveDisabledFeatures({ platform: 'linux', env: {}, currentValue: '' }), 'Vulkan');
  assert.equal(resolveDisabledFeatures({ platform: 'linux', env: {} }), 'Vulkan');
  assert.equal(
    resolveDisabledFeatures({ platform: 'linux', env: {}, currentValue: 'Foo,Bar' }),
    'Foo,Bar,Vulkan',
  );
  assert.equal(
    resolveDisabledFeatures({
      platform: 'linux',
      env: {},
      currentValue: 'UseOzonePlatform, Vulkan ,Foo',
    }),
    'UseOzonePlatform,Vulkan,Foo',
  );
  assert.equal(
    resolveDisabledFeatures({ platform: 'linux', env: {}, currentValue: ' ,  , ' }),
    'Vulkan',
  );
  assert.equal(
    resolveDisabledFeatures({ platform: 'linux', env: {}, currentValue: 'Vulkan,Vulkan' }),
    'Vulkan',
  );
});

test('TWATCH_ENABLE_VULKAN=1 opts back into Vulkan on Linux', () => {
  assert.equal(
    resolveDisabledFeatures({
      platform: 'linux',
      env: { TWATCH_ENABLE_VULKAN: '1' },
      currentValue: 'Foo',
    }),
    null,
  );
  assert.equal(
    resolveDisabledFeatures({
      platform: 'linux',
      env: { TWATCH_ENABLE_VULKAN: '1' },
    }),
    null,
  );
});

test('only the exact value 1 enables the Vulkan opt-in', () => {
  for (const value of ['0', 'true', 'yes', '']) {
    assert.equal(
      resolveDisabledFeatures({
        platform: 'linux',
        env: { TWATCH_ENABLE_VULKAN: value },
        currentValue: 'Foo',
      }),
      'Foo,Vulkan',
      `expected TWATCH_ENABLE_VULKAN=${JSON.stringify(value)} to keep Vulkan disabled`,
    );
  }
});

test('non-Linux platforms do not modify disable-features', () => {
  for (const platform of ['darwin', 'win32', 'freebsd', undefined]) {
    assert.equal(
      resolveDisabledFeatures({
        platform,
        env: {},
        currentValue: 'Foo',
      }),
      null,
      `expected ${String(platform)} to leave disable-features untouched`,
    );
  }
});
