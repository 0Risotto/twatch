'use strict';

const { ENV } = require('./constants');

const CSD_DESKTOPS = new Set([
  'gnome',
  'gnome-classic',
  'gnome-flashback',
  'ubuntu',
  'unity',
  'pantheon',
  'budgie',
  'budgie-desktop',
  'niri',
]);

const SSD_DESKTOPS = new Set([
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
]);

function desktopTokens(env = {}) {
  return [
    env[ENV.XDG_CURRENT_DESKTOP],
    env[ENV.XDG_SESSION_DESKTOP],
    env[ENV.DESKTOP_SESSION],
  ]
    .filter(Boolean)
    .join(':')
    .split(':')
    .map(token => token.trim().toLowerCase())
    .filter(Boolean);
}

function shouldUseFramelessWindow({ platform, env = {} } = {}) {
  if (platform !== 'linux') return false;
  if (env[ENV.NIRI_SOCKET]) return true;
  if (String(env[ENV.XDG_SESSION_TYPE] || '').toLowerCase() !== 'wayland') return false;
  const tokens = desktopTokens(env);
  if (tokens.some(token => SSD_DESKTOPS.has(token))) return false;
  return tokens.some(token => CSD_DESKTOPS.has(token));
}

module.exports = {
  desktopTokens,
  shouldUseFramelessWindow,
};
