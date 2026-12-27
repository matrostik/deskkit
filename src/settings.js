'use strict';
const fs = require('node:fs');
const path = require('node:path');

const THEMES = Object.freeze(['system', 'light', 'dark']);
const MAIN_TABS = Object.freeze(['all', 'audio', 'picture', 'inputs']);
const WIN_KEY_LOCK_KEYS = Object.freeze(['left', 'right', 'both']);
const WIN_KEY_LOCK_WHEN = Object.freeze(['fullscreen', 'always']);
const LAYOUT_FIX_HOTKEYS = Object.freeze(['ctrl-alt-space', 'pause']);

// Apps full of words that are in no dictionary, and password managers.
const DEFAULT_PAUSED_APPS = Object.freeze([
  'WindowsTerminal.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe',
  'Code.exe', 'Cursor.exe', 'devenv.exe', 'idea64.exe', 'pycharm64.exe', 'webstorm64.exe', 'rider64.exe',
  'KeePass.exe', 'KeePassXC.exe', '1Password.exe', 'Bitwarden.exe'
]);

const DEFAULT_PORTS = Object.freeze({
  15: Object.freeze({ enabled: true, label: 'DisplayPort 1' }),
  16: Object.freeze({ enabled: true, label: 'DisplayPort 2' }),
  17: Object.freeze({ enabled: true, label: 'HDMI 1' }),
  18: Object.freeze({ enabled: true, label: 'USB-C' })
});

const DEFAULT_SHORTCUTS = Object.freeze({
  volumeUp: 'CommandOrControl+Alt+Up',
  volumeDown: 'CommandOrControl+Alt+Down',
  brightnessUp: 'CommandOrControl+Alt+Right',
  brightnessDown: 'CommandOrControl+Alt+Left'
});

const DEFAULTS = Object.freeze({
  theme: 'system',
  launchAtLogin: false,
  startHidden: false,
  shortcutsEnabled: false,
  syncOsVolume: true,
  defaultMainTab: 'all',
  winKeyLockEnabled: false,
  winKeyLockKeys: 'left',
  winKeyLockWhen: 'fullscreen',
  layoutFixEnabled: false,
  layoutFixAutomatic: true,
  layoutFixPauseFullscreen: true,
  layoutFixHotkey: 'ctrl-alt-space',
  layoutFixExcludedLanguages: Object.freeze([]),
  layoutFixPausedApps: DEFAULT_PAUSED_APPS,
  volumeStep: 1,
  largeVolumeStep: 5,
  shortcutVolumeStep: 2,
  brightnessStep: 1,
  largeBrightnessStep: 10,
  shortcutBrightnessStep: 5,
  contrastStep: 1,
  largeContrastStep: 10,
  ports: DEFAULT_PORTS,
  shortcuts: DEFAULT_SHORTCUTS
});

const BOOLEAN_KEYS = [
  'launchAtLogin', 'startHidden', 'shortcutsEnabled', 'syncOsVolume', 'winKeyLockEnabled',
  'layoutFixEnabled', 'layoutFixAutomatic', 'layoutFixPauseFullscreen'
];
// Settings that hold one of a fixed list of values.
const CHOICES = Object.freeze({
  theme: THEMES,
  defaultMainTab: MAIN_TABS,
  winKeyLockKeys: WIN_KEY_LOCK_KEYS,
  winKeyLockWhen: WIN_KEY_LOCK_WHEN,
  layoutFixHotkey: LAYOUT_FIX_HOTKEYS
});
// Settings that hold a list of names. Names that differ only in case count as the same.
const LISTS = Object.freeze({
  layoutFixExcludedLanguages: { pattern: /^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i, maxLength: 50, problem: 'is not a language' },
  layoutFixPausedApps: { pattern: /^[^\\/:*?"<>|\x00-\x1f]{1,120}\.exe$/i, maxLength: 100, problem: 'is not an app name such as Code.exe' }
});
const STEP_KEYS = [
  'volumeStep', 'largeVolumeStep', 'shortcutVolumeStep',
  'brightnessStep', 'largeBrightnessStep', 'shortcutBrightnessStep',
  'contrastStep', 'largeContrastStep'
];
const MIN_STEP = 1;
const MAX_STEP = 100;
const isValidStep = value => Number.isInteger(value) && value >= MIN_STEP && value <= MAX_STEP;

const isValidName = (key, name) => typeof name === 'string' && LISTS[key].pattern.test(name);

// The first name that repeats an earlier one, or undefined.
function findRepeated(names) {
  const seen = new Set();
  return names.find(name => {
    const key = name.toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

function cleanList(key, source) {
  if (!Array.isArray(source)) return [...DEFAULTS[key]];
  const names = new Map();
  for (const name of source) {
    if (names.size >= LISTS[key].maxLength) break;
    if (isValidName(key, name) && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}

function validateList(key, value) {
  if (!Array.isArray(value)) throw new TypeError(`Invalid value for ${key}`);
  if (value.length > LISTS[key].maxLength) throw new TypeError(`The list is full (${LISTS[key].maxLength} at most).`);
  const invalid = value.find(name => !isValidName(key, name));
  if (invalid !== undefined) throw new TypeError(`"${invalid}" ${LISTS[key].problem}.`);
  const repeated = findRepeated(value);
  if (repeated !== undefined) throw new TypeError(`${repeated} is already in the list.`);
  return [...value];
}

function clonePorts(source) {
  const ports = {};
  for (const [id, def] of Object.entries(DEFAULT_PORTS)) {
    const custom = source && source[id];
    ports[id] = {
      enabled: typeof custom?.enabled === 'boolean' ? custom.enabled : def.enabled,
      label: typeof custom?.label === 'string' && custom.label.trim() ? custom.label.trim().slice(0, 24) : def.label
    };
  }
  return ports;
}

function cloneShortcuts(source) {
  const shortcuts = {};
  for (const [key, def] of Object.entries(DEFAULT_SHORTCUTS)) {
    const val = source && source[key];
    shortcuts[key] = typeof val === 'string' && val.trim() ? val.trim() : def;
  }
  return shortcuts;
}

// Keep only known keys with valid values; anything else falls back to the default.
function normalize(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const result = {
    ...DEFAULTS,
    ports: clonePorts(source.ports),
    shortcuts: cloneShortcuts(source.shortcuts)
  };
  for (const [key, allowed] of Object.entries(CHOICES)) {
    if (allowed.includes(source[key])) result[key] = source[key];
  }
  for (const key of BOOLEAN_KEYS) {
    if (typeof source[key] === 'boolean') result[key] = source[key];
  }
  for (const key of STEP_KEYS) {
    if (isValidStep(source[key])) result[key] = source[key];
  }
  for (const key of Object.keys(LISTS)) result[key] = cleanList(key, source[key]);
  return result;
}

// Validate a partial update. Unknown keys or invalid values throw so the UI can't silently persist garbage.
function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Invalid settings update');
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (Object.hasOwn(CHOICES, key)) {
      if (!CHOICES[key].includes(value)) throw new TypeError(`Invalid ${key}: ${value}`);
    } else if (BOOLEAN_KEYS.includes(key)) {
      if (typeof value !== 'boolean') throw new TypeError(`Invalid value for ${key}`);
    } else if (STEP_KEYS.includes(key)) {
      if (!isValidStep(value)) throw new TypeError(`Invalid value for ${key}: use a whole percentage from ${MIN_STEP} to ${MAX_STEP}`);
    } else if (Object.hasOwn(LISTS, key)) {
      clean[key] = validateList(key, value);
      continue;
    } else if (key === 'ports') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid ports update');
      const cleanPorts = {};
      for (const [pId, pConf] of Object.entries(value)) {
        if (!DEFAULT_PORTS[pId]) throw new TypeError(`Unknown port: ${pId}`);
        if (!pConf || typeof pConf !== 'object') throw new TypeError(`Invalid port configuration for port ${pId}`);
        const cleanConf = {};
        if (pConf.enabled !== undefined) {
          if (typeof pConf.enabled !== 'boolean') throw new TypeError(`Invalid enabled value for port ${pId}`);
          cleanConf.enabled = pConf.enabled;
        }
        if (pConf.label !== undefined) {
          if (typeof pConf.label !== 'string' || !pConf.label.trim()) throw new TypeError(`Invalid label for port ${pId}`);
          cleanConf.label = pConf.label.trim().slice(0, 24);
        }
        cleanPorts[pId] = cleanConf;
      }
      clean.ports = cleanPorts;
    } else if (key === 'shortcuts') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid shortcuts update');
      const cleanShortcuts = {};
      for (const [sKey, sVal] of Object.entries(value)) {
        if (!(sKey in DEFAULT_SHORTCUTS)) throw new TypeError(`Unknown shortcut action: ${sKey}`);
        if (typeof sVal !== 'string' || !sVal.trim()) throw new TypeError(`Invalid accelerator for ${sKey}`);
        cleanShortcuts[sKey] = sVal.trim();
      }
      clean.shortcuts = cleanShortcuts;
    } else {
      throw new TypeError(`Unknown setting: ${key}`);
    }
    if (key !== 'ports' && key !== 'shortcuts') {
      clean[key] = value;
    }
  }
  return clean;
}

function mergeSettings(current, patch) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'ports' && current.ports) {
      next.ports = { ...current.ports };
      for (const [pId, pConf] of Object.entries(value)) {
        next.ports[pId] = { ...(current.ports[pId] || DEFAULT_PORTS[pId]), ...pConf };
      }
    } else if (key === 'shortcuts' && current.shortcuts) {
      next.shortcuts = { ...current.shortcuts, ...value };
    } else {
      next[key] = value;
    }
  }
  return next;
}

function migrateLegacySettings({ targetFile, legacyFiles = [], fsImpl = fs } = {}) {
  if (!targetFile || !Array.isArray(legacyFiles) || fsImpl.existsSync(targetFile)) return false;
  for (const legacyFile of legacyFiles) {
    if (!legacyFile || legacyFile === targetFile) continue;
    try {
      if (!fsImpl.existsSync(legacyFile)) continue;
      fsImpl.mkdirSync(path.dirname(targetFile), { recursive: true });
      fsImpl.copyFileSync(legacyFile, targetFile);
      return true;
    } catch (error) {
      console.error('Could not migrate legacy settings:', error.message);
    }
  }
  return false;
}

function createSettingsStore({ file, fsImpl = fs } = {}) {
  if (!file) throw new Error('Settings file path is required');
  let current = normalize();

  function load() {
    try {
      current = normalize(JSON.parse(fsImpl.readFileSync(file, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read settings, using defaults:', error.message);
      current = normalize();
    }
    return get();
  }

  function save() {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fsImpl.writeFileSync(temp, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    fsImpl.renameSync(temp, file);
  }

  function get() {
    return {
      ...current,
      ...Object.fromEntries(Object.keys(LISTS).map(key => [key, [...current[key]]])),
      ports: clonePorts(current.ports),
      shortcuts: cloneShortcuts(current.shortcuts)
    };
  }

  function update(patch) {
    const validated = validatePatch(patch);
    current = mergeSettings(current, validated);
    save();
    return get();
  }

  return { load, get, update };
}

module.exports = {
  DEFAULTS,
  DEFAULT_PORTS,
  DEFAULT_SHORTCUTS,
  THEMES,
  MAIN_TABS,
  WIN_KEY_LOCK_KEYS,
  WIN_KEY_LOCK_WHEN,
  LAYOUT_FIX_HOTKEYS,
  normalize,
  validatePatch,
  migrateLegacySettings,
  createSettingsStore
};
