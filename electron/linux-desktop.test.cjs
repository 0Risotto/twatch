'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { desktopTokens, shouldUseFramelessWindow } = require('./lib/linux-desktop');

const CSD_DESKTOPS = [
  'gnome',
  'gnome-classic',
  'gnome-flashback',
  'ubuntu',
  'unity',
  'pantheon',
  'budgie',
  'budgie-desktop',
  'niri',
];

const SSD_DESKTOPS = [
  'kde',
  'plasma',
  'xfce',
  'lxqt',
  'lxde',
  'mate',
  'x-cinnamon',
  'cinnamon',
  'i3',
  'sway',
  'hyprland',
  'bspwm',
  'dwm',
  'awesome',
  'qtile',
  'regolith',
];

test('desktopTokens merges, splits, trims, lowercases, and filters desktop env tokens', () => {
  assert.deepEqual(desktopTokens({}), []);
  assert.deepEqual(
    desktopTokens({
      XDG_CURRENT_DESKTOP: 'GNOME:ubuntu',
      XDG_SESSION_DESKTOP: '  niri  ',
      DESKTOP_SESSION: '',
    }),
    ['gnome', 'ubuntu', 'niri'],
  );
  assert.deepEqual(
    desktopTokens({
      XDG_CURRENT_DESKTOP: 'gnome::  KDE  ',
      DESKTOP_SESSION: 'X-Cinnamon',
    }),
    ['gnome', 'kde', 'x-cinnamon'],
  );
});

test('niri socket always requests a frameless window on Linux', () => {
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { NIRI_SOCKET: '/run/user/1000/niri.sock', XDG_SESSION_TYPE: 'x11' },
    }),
    true,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { NIRI_SOCKET: '/run/user/1000/niri.sock', XDG_CURRENT_DESKTOP: 'kde' },
    }),
    true,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { NIRI_SOCKET: '', XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'gnome' },
    }),
    true,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { NIRI_SOCKET: '', XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'gnome' },
    }),
    false,
  );
});

test('wayland framing uses exact CSD/SSD desktop sets', () => {
  for (const token of CSD_DESKTOPS) {
    assert.equal(
      shouldUseFramelessWindow({
        platform: 'linux',
        env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: token },
      }),
      true,
      `expected CSD desktop ${token} to be frameless`,
    );
  }
  for (const token of SSD_DESKTOPS) {
    assert.equal(
      shouldUseFramelessWindow({
        platform: 'linux',
        env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: token },
      }),
      false,
      `expected SSD desktop ${token} to keep server-side decorations`,
    );
  }
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'cosmic' },
    }),
    false,
  );
});

test('wayland framing handles case, session vars, SSD precedence, and x11', () => {
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'WayLand', XDG_CURRENT_DESKTOP: 'GNOME' },
    }),
    true,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', XDG_SESSION_DESKTOP: 'ubuntu' },
    }),
    true,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', DESKTOP_SESSION: 'niri' },
    }),
    true,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'gnome:kde' },
    }),
    false,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'gnome' },
    }),
    false,
  );
  assert.equal(
    shouldUseFramelessWindow({
      platform: 'linux',
      env: { XDG_CURRENT_DESKTOP: 'gnome' },
    }),
    false,
  );
});

test('frameless detection is disabled outside Linux', () => {
  for (const platform of ['darwin', 'win32', 'freebsd', undefined]) {
    assert.equal(
      shouldUseFramelessWindow({
        platform,
        env: {
          NIRI_SOCKET: '/run/niri.sock',
          XDG_SESSION_TYPE: 'wayland',
          XDG_CURRENT_DESKTOP: 'gnome',
        },
      }),
      false,
      `expected ${String(platform)} not to use frameless Linux window`,
    );
  }
});
