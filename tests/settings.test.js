const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULT_PORTS, DEFAULT_SHORTCUTS, MAIN_TABS, migrateLegacySettings, createSettingsModel } = require('../src/settings');

// Most cases are the same on every platform; they use the Windows model. The macOS cases are at the end.
const { DEFAULTS, normalize, validatePatch, createSettingsStore } = createSettingsModel('win32');

test('normalize falls back to defaults for missing or invalid values', () => {
  assert.deepEqual(normalize(null), DEFAULTS);
  assert.deepEqual(normalize({ theme: 'neon', startHidden: 'yes', extra: 1 }), DEFAULTS);
  assert.deepEqual(normalize({ theme: 'light', startHidden: true }), { ...DEFAULTS, theme: 'light', startHidden: true });
});

test('validatePatch rejects unknown keys and wrong types', () => {
  assert.deepEqual(validatePatch({ theme: 'dark' }), { theme: 'dark' });
  assert.throws(() => validatePatch({ theme: 'blue' }));
  assert.throws(() => validatePatch({ launchAtLogin: 1 }));
  assert.throws(() => validatePatch({ nope: true }));
  assert.throws(() => validatePatch(null));
});

test('defaultMainTab validation and normalization', () => {
  assert.equal(normalize({}).defaultMainTab, 'all');
  for (const tab of MAIN_TABS) {
    assert.equal(normalize({ defaultMainTab: tab }).defaultMainTab, tab);
    assert.deepEqual(validatePatch({ defaultMainTab: tab }), { defaultMainTab: tab });
  }
  assert.equal(normalize({ defaultMainTab: 'other' }).defaultMainTab, 'all');
  assert.throws(() => validatePatch({ defaultMainTab: 'other' }), /Invalid defaultMainTab/);
});

test('Windows key lock is off by default and accepts only known choices', () => {
  const { winKeyLockEnabled, winKeyLockKeys, winKeyLockWhen } = normalize({ winKeyLockKeys: 'middle', winKeyLockWhen: 1 });
  assert.deepEqual({ winKeyLockEnabled, winKeyLockKeys, winKeyLockWhen }, { winKeyLockEnabled: false, winKeyLockKeys: 'left', winKeyLockWhen: 'fullscreen' });
  const patch = { winKeyLockEnabled: true, winKeyLockKeys: 'both', winKeyLockWhen: 'always' };
  assert.deepEqual(validatePatch(patch), patch);
  assert.throws(() => validatePatch({ winKeyLockKeys: 'middle' }), /Invalid winKeyLockKeys/);
  assert.throws(() => validatePatch({ winKeyLockWhen: 'never' }), /Invalid winKeyLockWhen/);
});

test('layout fix is off by default and accepts only known choices', () => {
  const { layoutFixEnabled, layoutFixAutomatic, layoutFixHotkey } = normalize({ layoutFixHotkey: 'f1', layoutFixAutomatic: 'no' });
  assert.deepEqual({ layoutFixEnabled, layoutFixAutomatic, layoutFixHotkey }, { layoutFixEnabled: false, layoutFixAutomatic: true, layoutFixHotkey: 'ctrl-alt-space' });
  assert.throws(() => validatePatch({ layoutFixHotkey: 'f1' }), /Invalid layoutFixHotkey/);
});

test('stored paused apps are cleaned up, and an emptied list stays empty', () => {
  assert.deepEqual(normalize({ layoutFixPausedApps: ['A.exe', 'a.EXE', 'no', 5, null, 'C:\\x.exe', 'Ж.exe'] }).layoutFixPausedApps, ['A.exe', 'Ж.exe']);
  assert.deepEqual(normalize({ layoutFixPausedApps: [] }).layoutFixPausedApps, []);
  assert.deepEqual(normalize({ layoutFixPausedApps: 'A.exe' }).layoutFixPausedApps, normalize().layoutFixPausedApps);
  assert.equal(normalize({ layoutFixPausedApps: Array.from({ length: 500 }, (_, i) => `${i}.exe`) }).layoutFixPausedApps.length, 100);
});

test('a paused app or language that cannot be right is refused with a reason', () => {
  const patch = { layoutFixPausedApps: ['A.exe'], layoutFixExcludedLanguages: ['he', 'sr-Latn'] };
  assert.deepEqual(validatePatch(patch), patch);
  assert.throws(() => validatePatch({ layoutFixPausedApps: ['A'] }), /"A" is not an app name/);
  assert.throws(() => validatePatch({ layoutFixPausedApps: ['..\\A.exe'] }), /is not an app name/);
  assert.throws(() => validatePatch({ layoutFixPausedApps: ['A.exe', 'a.exe'] }), /a\.exe is already in the list/);
  assert.throws(() => validatePatch({ layoutFixPausedApps: 'A.exe' }), /Invalid value/);
  assert.throws(() => validatePatch({ layoutFixPausedApps: Array.from({ length: 101 }, (_, i) => `${i}.exe`) }), /list is full/);
  // The length comes first, so a huge list is refused without looking at each name.
  assert.throws(() => validatePatch({ layoutFixPausedApps: new Array(1e6).fill(5) }), /list is full/);
  assert.throws(() => validatePatch({ layoutFixExcludedLanguages: ['he brew'] }), /is not a language/);
});

test('macOS: the layout fix has its own hotkeys and names apps as Finder does', () => {
  const mac = createSettingsModel('darwin');
  assert.equal(mac.DEFAULTS.layoutFixHotkey, 'ctrl-shift-space');
  assert.deepEqual([...mac.LAYOUT_FIX_HOTKEYS], ['ctrl-shift-space', 'option-shift-space']);
  assert.ok(mac.DEFAULTS.layoutFixPausedApps.includes('Terminal'));
  assert.ok(mac.DEFAULTS.layoutFixPausedApps.every(app => !app.endsWith('.exe')));
  // Ctrl+Option+Space switches input sources on macOS, and Macs have no Pause key.
  assert.throws(() => mac.validatePatch({ layoutFixHotkey: 'ctrl-alt-space' }), /Invalid layoutFixHotkey/);
  assert.throws(() => mac.validatePatch({ layoutFixHotkey: 'pause' }), /Invalid layoutFixHotkey/);
  assert.equal(mac.normalize({ layoutFixHotkey: 'pause' }).layoutFixHotkey, 'ctrl-shift-space');

  assert.deepEqual(mac.validatePatch({ layoutFixPausedApps: ['Visual Studio Code', 'Slack'] }), { layoutFixPausedApps: ['Visual Studio Code', 'Slack'] });
  assert.throws(() => mac.validatePatch({ layoutFixPausedApps: ['/Applications/Slack.app'] }), /is not an app name such as Terminal/);
  assert.throws(() => mac.validatePatch({ layoutFixPausedApps: ['Slack', 'slack'] }), /slack is already in the list/);
  assert.deepEqual(mac.normalize({ layoutFixPausedApps: ['Slack', 'a/b', '', 'Код'] }).layoutFixPausedApps, ['Slack', 'Код']);
});

test('macOS: settings saved with the Windows paused apps get the macOS ones', () => {
  const mac = createSettingsModel('darwin');
  const windowsDefaults = [...createSettingsModel('win32').DEFAULTS.layoutFixPausedApps];
  const macDefaults = [...mac.DEFAULTS.layoutFixPausedApps];

  assert.deepEqual(mac.normalize({ layoutFixPausedApps: windowsDefaults }).layoutFixPausedApps, macDefaults);
  assert.deepEqual(mac.normalize({ layoutFixPausedApps: windowsDefaults.reverse().map(app => app.toLowerCase()) }).layoutFixPausedApps, macDefaults);
  // A list the user changed, or emptied, stays theirs.
  assert.deepEqual(mac.normalize({ layoutFixPausedApps: [...windowsDefaults, 'Slack'] }).layoutFixPausedApps.at(-1), 'Slack');
  assert.deepEqual(mac.normalize({ layoutFixPausedApps: windowsDefaults.slice(1) }).layoutFixPausedApps.length, windowsDefaults.length - 1);
  assert.deepEqual(mac.normalize({ layoutFixPausedApps: [] }).layoutFixPausedApps, []);
  // Windows keeps its own defaults.
  const windows = createSettingsModel('win32');
  assert.deepEqual(windows.normalize({ layoutFixPausedApps: windowsDefaults }).layoutFixPausedApps, windowsDefaults);
});

test('the Windows model is used on platforms other than macOS', () => {
  assert.deepEqual(createSettingsModel('linux').DEFAULTS, createSettingsModel('win32').DEFAULTS);
});

test('ports and shortcuts validation and normalization', () => {
  assert.deepEqual(normalize({}).ports, DEFAULT_PORTS);
  assert.deepEqual(normalize({}).shortcuts, DEFAULT_SHORTCUTS);

  // Partial port update
  const validPortPatch = { ports: { 15: { enabled: false, label: 'MacBook' } } };
  assert.deepEqual(validatePatch(validPortPatch), validPortPatch);
  assert.throws(() => validatePatch({ ports: { 99: { enabled: true } } }));
  assert.throws(() => validatePatch({ ports: { 15: { enabled: 'yes' } } }));
  assert.throws(() => validatePatch({ ports: { 15: { label: '' } } }));

  // Partial shortcut update
  const validShortcutPatch = { shortcuts: { volumeUp: 'Alt+PageUp' } };
  assert.deepEqual(validatePatch(validShortcutPatch), validShortcutPatch);
  assert.throws(() => validatePatch({ shortcuts: { unknownAction: 'Alt+A' } }));
  assert.throws(() => validatePatch({ shortcuts: { volumeUp: '' } }));
});

test('volume, brightness, and contrast steps retain defaults and accept whole percentages from 1 to 100', () => {
  const defaults = {
    volumeStep: 1,
    largeVolumeStep: 5,
    shortcutVolumeStep: 2,
    brightnessStep: 1,
    largeBrightnessStep: 10,
    shortcutBrightnessStep: 5,
    contrastStep: 1,
    largeContrastStep: 10
  };
  for (const [key, defaultValue] of Object.entries(defaults)) {
    assert.equal(normalize({})[key], defaultValue);
    for (const value of [1, 7, 100]) {
      assert.equal(normalize({ [key]: value })[key], value);
      assert.deepEqual(validatePatch({ [key]: value }), { [key]: value });
    }
    for (const value of [null, undefined, 0, -1, 101, 1.5, '5', NaN, Infinity]) {
      assert.equal(normalize({ [key]: value })[key], defaultValue);
      assert.throws(() => validatePatch({ [key]: value }), /Invalid value/);
    }
  }
});

test('store persists updates and reloads them at startup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-settings-'));
  const file = path.join(dir, 'nested', 'settings.json');
  try {
    const store = createSettingsStore({ file });
    assert.deepEqual(store.load(), DEFAULTS);
    store.update({
      theme: 'light',
      defaultMainTab: 'picture',
      shortcutsEnabled: true,
      volumeStep: 3,
      largeVolumeStep: 10,
      shortcutVolumeStep: 4,
      shortcutBrightnessStep: 15,
      contrastStep: 2,
      largeContrastStep: 8,
      ports: { 15: { enabled: false, label: 'Work PC' } },
      shortcuts: { volumeUp: 'Alt+F12' }
    });

    const reloaded = createSettingsStore({ file }).load();
    assert.equal(reloaded.theme, 'light');
    assert.equal(reloaded.defaultMainTab, 'picture');
    assert.equal(reloaded.shortcutsEnabled, true);
    assert.equal(reloaded.syncOsVolume, true);
    assert.equal(reloaded.volumeStep, 3);
    assert.equal(reloaded.largeVolumeStep, 10);
    assert.equal(reloaded.shortcutVolumeStep, 4);
    assert.equal(reloaded.shortcutBrightnessStep, 15);
    assert.equal(reloaded.contrastStep, 2);
    assert.equal(reloaded.largeContrastStep, 8);
    assert.equal(reloaded.ports[15].enabled, false);
    assert.equal(reloaded.ports[15].label, 'Work PC');
    assert.equal(reloaded.ports[16].enabled, true); // retains other defaults
    assert.equal(reloaded.shortcuts.volumeUp, 'Alt+F12');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store recovers from a corrupt settings file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-settings-'));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{not json');
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(createSettingsStore({ file }).load(), DEFAULTS);
  } finally {
    console.error = originalError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrateLegacySettings copies the first existing legacy file without removing it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-migrate-'));
  const legacyFile = path.join(dir, 'Monitron', 'settings.json');
  const targetFile = path.join(dir, 'DeskKit', 'settings.json');
  try {
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, '{"theme":"dark"}\n', 'utf8');

    assert.equal(migrateLegacySettings({ targetFile, legacyFiles: [null, targetFile, legacyFile] }), true);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"theme":"dark"}\n');
    assert.equal(fs.existsSync(legacyFile), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrateLegacySettings does not overwrite an existing target file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-migrate-'));
  const legacyFile = path.join(dir, 'Monitron', 'settings.json');
  const targetFile = path.join(dir, 'DeskKit', 'settings.json');
  try {
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(legacyFile, '{"theme":"dark"}\n', 'utf8');
    fs.writeFileSync(targetFile, '{"theme":"light"}\n', 'utf8');

    assert.equal(migrateLegacySettings({ targetFile, legacyFiles: [legacyFile] }), false);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"theme":"light"}\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrateLegacySettings returns false when missing or falls back on copy failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-migrate-'));
  const targetFile = path.join(dir, 'DeskKit', 'settings.json');
  const missingFile = path.join(dir, 'missing', 'settings.json');
  const badFile = path.join(dir, 'bad', 'settings.json');
  const goodFile = path.join(dir, 'good', 'settings.json');
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(migrateLegacySettings({ targetFile, legacyFiles: [missingFile] }), false);
    assert.equal(migrateLegacySettings({ targetFile: '', legacyFiles: [goodFile] }), false);

    fs.mkdirSync(path.dirname(goodFile), { recursive: true });
    fs.writeFileSync(goodFile, '{"theme":"dark"}\n', 'utf8');
    const fsImpl = {
      existsSync: file => file === badFile || file === goodFile,
      mkdirSync: (p, opts) => fs.mkdirSync(p, opts),
      copyFileSync: (from, to) => {
        if (from === badFile) throw new Error('permission denied');
        fs.copyFileSync(from, to);
      }
    };

    assert.equal(migrateLegacySettings({ targetFile, legacyFiles: [badFile, goodFile], fsImpl }), true);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"theme":"dark"}\n');
  } finally {
    console.error = originalError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const AUDIO_DEVICE = Object.freeze({ id: 'a', kind: 'output', name: 'Speakers', adapter: 'HyperX', label: 'Headset', shortcut: 'Alt+1' });

test('audio devices: a settings file keeps the valid ones and drops the rest', () => {
  const { normalize } = require('../src/settings');
  assert.deepEqual(normalize({}).audioDevices, []);
  assert.deepEqual(normalize({ audioDevices: 'x' }).audioDevices, []);
  const broken = [null, { ...AUDIO_DEVICE, id: '' }, { ...AUDIO_DEVICE, kind: 'camera' }, { ...AUDIO_DEVICE, label: 'x'.repeat(25) }, { ...AUDIO_DEVICE, name: 'a\nb' }];
  assert.deepEqual(normalize({ audioDevices: [...broken, { ...AUDIO_DEVICE, extra: 1 }, AUDIO_DEVICE] }).audioDevices, [AUDIO_DEVICE]);
  assert.equal(normalize({ audioDevices: Array.from({ length: 60 }, (_, i) => ({ ...AUDIO_DEVICE, id: String(i) })) }).audioDevices.length, 50);
});

test('audio devices: an update must be valid as a whole', () => {
  const { validatePatch } = require('../src/settings');
  assert.deepEqual(validatePatch({ audioDevices: [{ ...AUDIO_DEVICE, label: ' Headset ' }] }).audioDevices, [AUDIO_DEVICE]);
  for (const audioDevices of [null, [null], [AUDIO_DEVICE, AUDIO_DEVICE], [{ ...AUDIO_DEVICE, shortcut: 5 }]]) {
    assert.throws(() => validatePatch({ audioDevices }), /Invalid audio device/);
  }
});
