'use strict';
const fs = require('node:fs');
const path = require('node:path');

const THEMES = Object.freeze(['system', 'light', 'dark']);
const MAIN_TABS = Object.freeze(['all', 'audio', 'picture', 'inputs']);
const WIN_KEY_LOCK_KEYS = Object.freeze(['left', 'right', 'both']);
const WIN_KEY_LOCK_WHEN = Object.freeze(['fullscreen', 'always']);

// The layout fix differs by platform: macOS has no Pause key, and uses Ctrl+Option+Space to switch input sources.
// Paused apps are apps full of words that are in no dictionary, and password managers.
const WINDOWS_PAUSED_APPS = Object.freeze([
  'WindowsTerminal.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe',
  'Code.exe', 'Cursor.exe', 'devenv.exe', 'idea64.exe', 'pycharm64.exe', 'webstorm64.exe', 'rider64.exe',
  'KeePass.exe', 'KeePassXC.exe', '1Password.exe', 'Bitwarden.exe'
]);
const LAYOUT_FIX_PROFILES = Object.freeze({
  win32: Object.freeze({
    hotkeys: Object.freeze(['ctrl-alt-space', 'pause']),
    pausedApps: WINDOWS_PAUSED_APPS,
    appName: Object.freeze({ pattern: /^[^\\/:*?"<>|\x00-\x1f]{1,120}\.exe$/i, problem: 'is not an app name such as Code.exe' })
  }),
  darwin: Object.freeze({
    hotkeys: Object.freeze(['ctrl-shift-space', 'option-shift-space']),
    pausedApps: Object.freeze([
      'Terminal', 'iTerm', 'Warp', 'Ghostty',
      'Visual Studio Code', 'Cursor', 'Xcode', 'IntelliJ IDEA', 'PyCharm', 'WebStorm', 'Rider',
      'KeePassXC', '1Password', 'Bitwarden'
    ]),
    // Before macOS had its own list, it used the Windows one, and settings files saved it.
    replacesPausedApps: WINDOWS_PAUSED_APPS,
    // As the app is called in Finder or in its menu bar, such as Visual Studio Code or Code.
    appName: Object.freeze({ pattern: /^[^/:\x00-\x1f]{1,120}$/, problem: 'is not an app name such as Terminal' })
  })
});
const layoutFixProfile = platform => LAYOUT_FIX_PROFILES[platform === 'darwin' ? 'darwin' : 'win32'];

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

const BOOLEAN_KEYS = [
  'launchAtLogin', 'startHidden', 'shortcutsEnabled', 'syncOsVolume', 'winKeyLockEnabled',
  'layoutFixEnabled', 'layoutFixAutomatic', 'layoutFixPauseFullscreen'
];
const STEP_KEYS = [
  'volumeStep', 'largeVolumeStep', 'shortcutVolumeStep',
  'brightnessStep', 'largeBrightnessStep', 'shortcutBrightnessStep',
  'contrastStep', 'largeContrastStep'
];
const MIN_STEP = 1;
const MAX_STEP = 100;

// Names and shortcuts people gave to audio devices. `name` and `adapter` are what the system calls the device.
const DEVICE_KINDS = Object.freeze(['output', 'microphone']);
const MAX_DEVICES = 50;
const MAX_DEVICE_LABEL = 24;
const DEVICE_TEXT_LENGTHS = Object.freeze({ id: 300, name: 200, adapter: 200, label: MAX_DEVICE_LABEL, shortcut: 60 });
const isValidStep = value => Number.isInteger(value) && value >= MIN_STEP && value <= MAX_STEP;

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

function isValidDevice(device) {
  if (!device || typeof device !== 'object' || !DEVICE_KINDS.includes(device.kind) || !device.id) return false;
  return Object.entries(DEVICE_TEXT_LENGTHS).every(([key, maxLength]) => (
    typeof device[key] === 'string' && device[key].length <= maxLength && !/[\x00-\x1f]/.test(device[key])
  ));
}

const cloneDevice = ({ id, kind, name, adapter, label, shortcut }) => ({ id, kind, name, adapter, label: label.trim(), shortcut: shortcut.trim() });

// Keeps the valid devices of a settings file, and the first of any that share an id.
function cleanDevices(source) {
  if (!Array.isArray(source)) return [];
  const devices = new Map();
  for (const device of source) {
    if (devices.size >= MAX_DEVICES) break;
    if (isValidDevice(device) && !devices.has(device.id)) devices.set(device.id, cloneDevice(device));
  }
  return [...devices.values()];
}

function validateDevices(value) {
  if (!Array.isArray(value) || value.length > MAX_DEVICES) throw new TypeError('Invalid audio devices update');
  if (!value.every(isValidDevice) || new Set(value.map(({ id }) => id)).size !== value.length) throw new TypeError('Invalid audio device');
  return value.map(cloneDevice);
}

function validatePorts(value) {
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
  return cleanPorts;
}

function validateShortcuts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid shortcuts update');
  const cleanShortcuts = {};
  for (const [sKey, sVal] of Object.entries(value)) {
    if (!(sKey in DEFAULT_SHORTCUTS)) throw new TypeError(`Unknown shortcut action: ${sKey}`);
    if (typeof sVal !== 'string' || !sVal.trim()) throw new TypeError(`Invalid accelerator for ${sKey}`);
    cleanShortcuts[sKey] = sVal.trim();
  }
  return cleanShortcuts;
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

function buildDefaults(profile) {
  return Object.freeze({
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
    layoutFixHotkey: profile.hotkeys[0],
    layoutFixExcludedLanguages: Object.freeze([]),
    layoutFixPausedApps: profile.pausedApps,
    volumeStep: 1,
    largeVolumeStep: 5,
    shortcutVolumeStep: 2,
    brightnessStep: 1,
    largeBrightnessStep: 10,
    shortcutBrightnessStep: 5,
    contrastStep: 1,
    largeContrastStep: 10,
    ports: DEFAULT_PORTS,
    shortcuts: DEFAULT_SHORTCUTS,
    audioDevices: Object.freeze([])
  });
}

// What differs between platforms: the defaults, and the values some settings may take.
function settingsTables(platform) {
  const profile = layoutFixProfile(platform);
  return Object.freeze({
    profile,
    DEFAULTS: buildDefaults(profile),
    // Settings that hold one of a fixed list of values.
    CHOICES: Object.freeze({
      theme: THEMES,
      defaultMainTab: MAIN_TABS,
      winKeyLockKeys: WIN_KEY_LOCK_KEYS,
      winKeyLockWhen: WIN_KEY_LOCK_WHEN,
      layoutFixHotkey: profile.hotkeys
    }),
    // Settings that hold a list of names. Names that differ only in case count as the same.
    LISTS: Object.freeze({
      layoutFixExcludedLanguages: { pattern: /^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i, maxLength: 50, problem: 'is not a language' },
      layoutFixPausedApps: { ...profile.appName, maxLength: 100 }
    })
  });
}

const isValidName = (tables, key, name) => typeof name === 'string' && tables.LISTS[key].pattern.test(name);

// Whether `names` is exactly the list this platform's defaults replace, in any order and case.
function isReplacedList(replaced, names) {
  if (!replaced || !Array.isArray(names) || names.length !== replaced.length) return false;
  const wanted = new Set(replaced.map(name => name.toLowerCase()));
  return names.every(name => typeof name === 'string' && wanted.delete(name.toLowerCase()));
}

function cleanList(tables, key, source) {
  if (!Array.isArray(source)) return [...tables.DEFAULTS[key]];
  if (key === 'layoutFixPausedApps' && isReplacedList(tables.profile.replacesPausedApps, source)) return [...tables.DEFAULTS[key]];
  const names = new Map();
  for (const name of source) {
    if (names.size >= tables.LISTS[key].maxLength) break;
    if (isValidName(tables, key, name) && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}

function validateList(tables, key, value) {
  const { maxLength, problem } = tables.LISTS[key];
  if (!Array.isArray(value)) throw new TypeError(`Invalid value for ${key}`);
  if (value.length > maxLength) throw new TypeError(`The list is full (${maxLength} at most).`);
  const invalid = value.find(name => !isValidName(tables, key, name));
  if (invalid !== undefined) throw new TypeError(`"${invalid}" ${problem}.`);
  const repeated = findRepeated(value);
  if (repeated !== undefined) throw new TypeError(`${repeated} is already in the list.`);
  return [...value];
}

// Keep only known keys with valid values; anything else falls back to the default.
function normalize(tables, raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const result = {
    ...tables.DEFAULTS,
    ports: clonePorts(source.ports),
    shortcuts: cloneShortcuts(source.shortcuts),
    audioDevices: cleanDevices(source.audioDevices)
  };
  for (const [key, allowed] of Object.entries(tables.CHOICES)) {
    if (allowed.includes(source[key])) result[key] = source[key];
  }
  for (const key of BOOLEAN_KEYS) {
    if (typeof source[key] === 'boolean') result[key] = source[key];
  }
  for (const key of STEP_KEYS) {
    if (isValidStep(source[key])) result[key] = source[key];
  }
  for (const key of Object.keys(tables.LISTS)) result[key] = cleanList(tables, key, source[key]);
  return result;
}

// Validate a partial update. Unknown keys or invalid values throw so the UI can't silently persist garbage.
function validatePatch(tables, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Invalid settings update');
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (Object.hasOwn(tables.CHOICES, key)) {
      if (!tables.CHOICES[key].includes(value)) throw new TypeError(`Invalid ${key}: ${value}`);
      clean[key] = value;
    } else if (BOOLEAN_KEYS.includes(key)) {
      if (typeof value !== 'boolean') throw new TypeError(`Invalid value for ${key}`);
      clean[key] = value;
    } else if (STEP_KEYS.includes(key)) {
      if (!isValidStep(value)) throw new TypeError(`Invalid value for ${key}: use a whole percentage from ${MIN_STEP} to ${MAX_STEP}`);
      clean[key] = value;
    } else if (Object.hasOwn(tables.LISTS, key)) {
      clean[key] = validateList(tables, key, value);
    } else if (key === 'ports') {
      clean.ports = validatePorts(value);
    } else if (key === 'shortcuts') {
      clean.shortcuts = validateShortcuts(value);
    } else if (key === 'audioDevices') {
      clean.audioDevices = validateDevices(value);
    } else {
      throw new TypeError(`Unknown setting: ${key}`);
    }
  }
  return clean;
}

function createSettingsStore(tables, { file, fsImpl = fs } = {}) {
  if (!file) throw new Error('Settings file path is required');
  let current = normalize(tables);

  function load() {
    try {
      current = normalize(tables, JSON.parse(fsImpl.readFileSync(file, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read settings, using defaults:', error.message);
      current = normalize(tables);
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
      ...Object.fromEntries(Object.keys(tables.LISTS).map(key => [key, [...current[key]]])),
      ports: clonePorts(current.ports),
      shortcuts: cloneShortcuts(current.shortcuts),
      audioDevices: current.audioDevices.map(cloneDevice)
    };
  }

  function update(patch) {
    const validated = validatePatch(tables, patch);
    current = mergeSettings(current, validated);
    save();
    return get();
  }

  return { load, get, update };
}

/**
 * Defaults, validation and storage of the settings on one platform. The module exports the one for this computer;
 * tests ask for others.
 */
function createSettingsModel(platform = process.platform) {
  const tables = settingsTables(platform);
  return {
    DEFAULTS: tables.DEFAULTS,
    LAYOUT_FIX_HOTKEYS: tables.profile.hotkeys,
    normalize: raw => normalize(tables, raw),
    validatePatch: patch => validatePatch(tables, patch),
    createSettingsStore: options => createSettingsStore(tables, options)
  };
}

module.exports = {
  ...createSettingsModel(),
  createSettingsModel,
  DEFAULT_PORTS,
  DEFAULT_SHORTCUTS,
  MAX_DEVICE_LABEL,
  THEMES,
  MAIN_TABS,
  WIN_KEY_LOCK_KEYS,
  WIN_KEY_LOCK_WHEN,
  migrateLegacySettings
};
