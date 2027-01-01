const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DEFAULTS } = require('../src/settings');

// Stands in for the settings store. After failSave(), saving throws as it would on a full disk.
function createFakeStore(initial) {
  let settings = initial;
  let failing = false;
  const saved = [];
  return {
    saved,
    failSave: () => { failing = true; },
    get: () => settings,
    // Change settings without going through the app.
    preset: patch => { settings = { ...settings, ...patch }; },
    update(patch) {
      if (failing) throw new Error('Disk full');
      saved.push({ ...patch });
      settings = { ...settings, ...patch, shortcuts: { ...settings.shortcuts, ...patch.shortcuts } };
      return settings;
    }
  };
}

function loadShortcuts({ platform = 'win32', winKeyLockSupported = true, layoutFixSupported = true, devices = [], switchDevice = async () => {} } = {}) {
  const callbacks = new Map();
  const writes = [];
  const features = [];
  const errors = [];
  const lockConfigs = [];
  const layoutConfigs = [];
  const sentMessages = [];
  const balloons = [];
  const audioStatus = { state: 'ready', error: null, devices };
  let shownCount = 0;
  const store = createFakeStore({ ...DEFAULTS, shortcutVolumeStep: 7, volumeStep: 3, shortcutBrightnessStep: 10, brightnessStep: 4 });
  let failRead = false;
  let trayMenu;
  const electron = {
    app: { setAppUserModelId() {}, requestSingleInstanceLock: () => true,
      on() {}, whenReady: () => ({ then() {} }) },
    globalShortcut: { unregister: key => callbacks.delete(key),
      register: (key, callback) => {
        if (key.includes('bogus')) throw new TypeError('conversion failure');
        if (callbacks.has(key)) return false;
        callbacks.set(key, callback);
        return true;
      } },
    Menu: { buildFromTemplate: template => template },
    nativeImage: { createFromPath: file => ({ resize: size => ({ file, size }) }) },
    nativeTheme: { themeSource: 'system', shouldUseDarkColors: false },
    dialog: {
      showErrorBox: (_title, message) => errors.push(message),
      showMessageBox: async ({ detail }) => { errors.push(detail); return { response: 1 }; }
    }
  };
  const fakeWindow = {
    isDestroyed: () => false,
    show: () => { shownCount += 1; },
    focus() {},
    setBackgroundColor() {},
    webContents: { send: (channel, payload) => sentMessages.push([channel, payload]) }
  };
  const backend = async ({ feature, operation, value }) => {
    if (failRead) throw new Error('Monitor unavailable');
    features.push(feature);
    if (operation === 'set') writes.push(value);
    return { current: operation === 'set' ? value : 50 };
  };
  const context = vm.createContext({
    require: name => name === 'electron' ? electron : name === './backend' ? { createMonitorBackend: () => ({ capabilities: {}, execute: backend }) }
      : name === './win-key-lock' ? { createWinKeyLock: () => ({ supported: winKeyLockSupported, apply: config => lockConfigs.push(config) }) }
      : name === './layout-fix' ? { createLayoutFix: () => ({ supported: layoutFixSupported, apply: config => layoutConfigs.push(config) }) }
      : name === './audio-devices' ? { ...require('../src/audio-devices'),
        createAudioDevices: () => ({ supported: platform === 'win32', status: () => audioStatus, switchTo: switchDevice }) }
      : name.startsWith('.') ? require(path.join('../src', name)) : require(name),
    process: { platform, argv: [] }, __dirname: path.resolve('src'), console,
    store, fakeWindow
  });
  vm.runInContext(fs.readFileSync(require.resolve('../src/main'), 'utf8'), context);
  vm.runInContext('settingsStore = store; window = fakeWindow; shortcuts.enable(store.get().shortcuts);', context);
  function getTrayMenu() {
    context.fakeTray = {
      setContextMenu: menu => { trayMenu = menu; },
      removeBalloon() {},
      displayBalloon: ({ title, content, iconType }) => balloons.push([title, content, iconType])
    };
    vm.runInContext('tray = fakeTray; buildTrayMenu();', context);
    return trayMenu;
  }
  return {
    balloons, audioStatus,
    customize: change => {
      context.change = change;
      return vm.runInContext('customizeAudioDevice(change)', context);
    },
    record: isRecording => vm.runInContext(`setShortcutRecording(${isRecording})`, context),
    callbacks, writes, features, errors, lockConfigs, layoutConfigs, sentMessages,
    shownCount: () => shownCount,
    saved: store.saved, failSave: store.failSave, update: store.preset,
    register: () => vm.runInContext('shortcuts.enable(settingsStore.get().shortcuts);', context),
    settings: store.get,
    getTrayMenu,
    trayIcon: () => vm.runInContext('trayIcon()', context),
    // Click a tray menu item the way Electron does, with the checkbox already toggled.
    clickTray(label) {
      const menu = getTrayMenu();
      const item = menu.find(entry => entry.label === label);
      item.click({ checked: !item.checked });
      return trayMenu.find(entry => entry.label === label).checked;
    },
    clickTraySubmenu(label, optionLabel) {
      const menu = getTrayMenu();
      const option = menu.find(entry => entry.label === label).submenu.find(entry => entry.label === optionLabel);
      option.click();
      return trayMenu.find(entry => entry.label === label).submenu.find(entry => entry.label === optionLabel).checked;
    },
    updateSettings: patch => {
      context.patch = patch;
      return vm.runInContext('updateSettings(patch)', context);
    },
    fail: () => { failRead = true; }
  };
}

test('global shortcuts read configured steps live, including Shift and boundary clamping', async () => {
  const ui = loadShortcuts();
  await ui.callbacks.get('CommandOrControl+Alt+Up')();
  await ui.callbacks.get('CommandOrControl+Alt+Down')();
  await ui.callbacks.get('CommandOrControl+Alt+Shift+Up')();
  await ui.callbacks.get('CommandOrControl+Alt+Shift+Down')();
  assert.deepEqual(ui.writes, [57, 43, 53, 47]);
  ui.update({ shortcutVolumeStep: 100, volumeStep: 8 });
  await ui.callbacks.get('CommandOrControl+Alt+Up')();
  await ui.callbacks.get('CommandOrControl+Alt+Down')();
  await ui.callbacks.get('CommandOrControl+Alt+Shift+Up')();
  assert.deepEqual(ui.writes.slice(-3), [100, 0, 58]);
});

test('global shortcut reports backend failure without sending a volume write', async () => {
  const ui = loadShortcuts();
  ui.fail();
  await ui.callbacks.get('CommandOrControl+Alt+Up')();
  assert.deepEqual(ui.writes, []);
  assert.deepEqual(ui.errors, ['Monitor unavailable']);
});

test('brightness shortcuts step the brightness feature with their own steps', async () => {
  const ui = loadShortcuts();
  await ui.callbacks.get('CommandOrControl+Alt+Right')();
  await ui.callbacks.get('CommandOrControl+Alt+Left')();
  await ui.callbacks.get('CommandOrControl+Alt+Shift+Right')();
  await ui.callbacks.get('CommandOrControl+Alt+Shift+Left')();
  assert.deepEqual(ui.writes, [60, 40, 54, 46]);
  assert.ok(ui.features.every(feature => feature === 'brightness'));
});

test('volume shortcuts target the volume feature', async () => {
  const ui = loadShortcuts();
  await ui.callbacks.get('CommandOrControl+Alt+Up')();
  assert.deepEqual(ui.features, ['volume', 'volume']);
});

test('custom shortcuts are registered and dispatched correctly', async () => {
  const ui = loadShortcuts();
  ui.update({
    shortcuts: {
      ...DEFAULTS.shortcuts,
      volumeUp: 'Alt+PageUp',
      volumeDown: 'Alt+PageDown'
    }
  });
  ui.register();
  assert.ok(ui.callbacks.has('Alt+PageUp'));
  assert.ok(ui.callbacks.has('Alt+PageDown'));
  assert.ok(ui.callbacks.has('Alt+Shift+PageUp'));
  assert.ok(!ui.callbacks.has('CommandOrControl+Alt+Up'));
  await ui.callbacks.get('Alt+PageUp')();
  assert.deepEqual(ui.writes, [57]);
});

test('a refused shortcut is never saved and the previous one keeps working', async () => {
  const ui = loadShortcuts();
  ui.update({ shortcutsEnabled: true });
  const outcome = ui.updateSettings({ shortcuts: { volumeUp: 'bogus+key' } });
  assert.match(outcome.error, /Volume up: "bogus\+key" is not a valid shortcut/);
  assert.deepEqual(ui.saved, []);
  await ui.callbacks.get(DEFAULTS.shortcuts.volumeUp)();
  assert.deepEqual(ui.writes, [57]);
});

test('if saving fails, the previous shortcuts are restored', async () => {
  const ui = loadShortcuts();
  ui.update({ shortcutsEnabled: true });
  ui.failSave();
  assert.throws(() => ui.updateSettings({ shortcuts: { volumeUp: 'Alt+PageUp' } }), /Disk full/);
  assert.ok(ui.callbacks.has(DEFAULTS.shortcuts.volumeUp));
  assert.ok(!ui.callbacks.has('Alt+PageUp'));
});

test('enabling shortcuts keeps the setting on and names a saved shortcut that cannot work', () => {
  const ui = loadShortcuts();
  ui.update({ shortcutsEnabled: false, shortcuts: { ...DEFAULTS.shortcuts, volumeUp: 'bogus+key' } });
  const outcome = ui.updateSettings({ shortcutsEnabled: true });
  assert.equal(outcome.settings.shortcutsEnabled, true);
  assert.match(outcome.shortcutNotice, /bogus\+key \(volume up\)/);
  assert.ok(ui.callbacks.has(DEFAULTS.shortcuts.volumeDown));
});

test('a failed burst of shortcut presses shows one error', async () => {
  const ui = loadShortcuts();
  ui.fail();
  const press = ui.callbacks.get('CommandOrControl+Alt+Up');
  await Promise.all([press(), press(), press()]);
  assert.deepEqual(ui.errors, ['Monitor unavailable']);
});

test('a tray change that cannot be saved shows an error and puts the checkbox back', () => {
  const ui = loadShortcuts();
  ui.failSave();
  assert.equal(ui.clickTray('Global shortcuts'), false);
  assert.deepEqual(ui.errors, ['Could not save the setting.']);
});

test('a tray change is saved', () => {
  const ui = loadShortcuts();
  assert.equal(ui.clickTray('Global shortcuts'), true);
  assert.deepEqual(ui.saved, [{ shortcutsEnabled: true }]);
  assert.deepEqual(ui.errors, []);
});

test('the tray turns the Windows key lock on, and unrelated settings leave it alone', () => {
  const ui = loadShortcuts();
  assert.equal(ui.clickTray('Windows key lock'), true);
  assert.deepEqual(ui.saved, [{ winKeyLockEnabled: true }]);
  ui.updateSettings({ volumeStep: 4 });
  ui.updateSettings({ winKeyLockKeys: 'both' });
  assert.deepEqual(ui.lockConfigs.map(config => ({ ...config })), [
    { enabled: true, keys: 'left', when: 'fullscreen' },
    { enabled: true, keys: 'both', when: 'fullscreen' }
  ]);
});

test('the tray turns layout fix on, and unrelated settings leave it alone', () => {
  const ui = loadShortcuts();
  assert.equal(ui.clickTray('Fix wrong keyboard layout'), true);
  ui.updateSettings({ volumeStep: 4, layoutFixPausedApps: [...DEFAULTS.layoutFixPausedApps] });
  ui.updateSettings({ layoutFixPausedApps: ['A.exe'] });
  const expected = { enabled: true, automatic: true, pauseFullscreen: true, hotkey: DEFAULTS.layoutFixHotkey, excludedLanguages: [] };
  assert.deepEqual(ui.layoutConfigs.map(config => ({ ...config })), [
    { ...expected, pausedApps: DEFAULTS.layoutFixPausedApps },
    { ...expected, pausedApps: ['A.exe'] }
  ]);
  ui.clickTray('Open Keyboard');
  assert.deepEqual(ui.sentMessages.at(-1), ['open-settings', 'keyboard']);
});

test('tray menu groups Monitor, Sound, Gaming, Keyboard and Settings and omits unsupported ones', () => {
  const win = loadShortcuts({ winKeyLockSupported: true });
  const winLabels = Array.from(win.getTrayMenu(), item => item.label).filter(Boolean);
  assert.deepEqual(winLabels, [
    'Show DeskKit',
    'Monitor',
    'Global shortcuts',
    'Sync with system volume',
    'Monitor settings…',
    'Sound',
    'Output',
    'Microphone',
    'Open Sound',
    'Gaming',
    'Windows key lock',
    'Keys to block',
    'When to block',
    'Open Gaming',
    'Keyboard',
    'Fix wrong keyboard layout',
    'Open Keyboard',
    'Appearance',
    'Settings…',
    'Quit'
  ]);

  const mac = loadShortcuts({ platform: 'darwin', winKeyLockSupported: false, layoutFixSupported: false });
  const macLabels = Array.from(mac.getTrayMenu(), item => item.label).filter(Boolean);
  assert.deepEqual(macLabels, [
    'Show DeskKit',
    'Monitor',
    'Global shortcuts',
    'Sync with system volume',
    'Monitor settings…',
    'Appearance',
    'Settings…',
    'Quit'
  ]);
});

test('tray Gaming submenus and section shortcuts save settings and open the matching view', () => {
  const ui = loadShortcuts();
  assert.equal(ui.clickTraySubmenu('Keys to block', 'Both'), true);
  assert.equal(ui.clickTraySubmenu('When to block', 'Always'), true);
  assert.equal(ui.clickTraySubmenu('Appearance', 'Dark'), true);
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(ui.saved, [
    { winKeyLockKeys: 'both' },
    { winKeyLockWhen: 'always' },
    { theme: 'dark' }
  ]);

  ui.clickTray('Monitor settings…');
  ui.clickTray('Open Gaming');
  ui.clickTray('Settings…');
  assert.equal(ui.shownCount(), 3);
  assert.deepEqual(ui.sentMessages.filter(([channel]) => channel === 'open-settings'), [
    ['open-settings', 'monitorSettings'],
    ['open-settings', 'gaming'],
    ['open-settings', 'settings']
  ]);
});

test('tray icon uses icon.ico on Windows and tray-icon.png on other platforms', () => {
  const win = loadShortcuts({ platform: 'win32' });
  assert.equal(win.trayIcon(), path.resolve('src', 'icon.ico'));

  const mac = loadShortcuts({ platform: 'darwin' });
  const macIcon = mac.trayIcon();
  assert.equal(macIcon.file, path.resolve('src', 'tray-icon.png'));
  assert.equal(macIcon.size.width, 16);
  assert.equal(macIcon.size.height, 16);
});

const DEVICES = [
  { id: 'lg', kind: 'output', name: 'LG ULTRAWIDE', adapter: 'NVIDIA', isDefault: true },
  { id: 'hx', kind: 'output', name: 'Speakers', adapter: '2- HyperX', isDefault: false },
  { id: 'mic', kind: 'microphone', name: 'Microphone', adapter: 'R&D', isDefault: true }
];
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('a device shortcut switches every connected device that has it and says what happened', async () => {
  const switched = [];
  const ui = loadShortcuts({ devices: [...DEVICES], switchDevice: async id => { switched.push(id); } });
  ui.getTrayMenu();
  ui.customize({ id: 'hx', shortcut: 'Alt+1' });
  ui.customize({ id: 'mic', shortcut: 'Alt+1' });
  ui.callbacks.get('Alt+1')();
  await nextTurn();
  assert.deepEqual(switched, ['hx', 'mic']);
  assert.deepEqual(ui.balloons, [['Output: Speakers (HyperX)', 'Microphone: Microphone (R&D)', 'info']]);

  // Plugged in again with a new id, while the microphone is gone.
  ui.audioStatus.devices = [{ ...DEVICES[1], id: 'hx2', adapter: '3- HyperX' }];
  ui.callbacks.get('Alt+1')();
  await nextTurn();
  assert.deepEqual(switched.slice(2), ['hx2']);
  assert.deepEqual(ui.balloons[1], ['Output: Speakers (HyperX)', 'Microphone (R&D) is not connected', 'warning']);

  Object.assign(ui.audioStatus, { state: 'starting', devices: [] });
  ui.callbacks.get('Alt+1')();
  await nextTurn();
  assert.match(ui.balloons[2][0], /still loading/);
});

test('a refused device shortcut is not saved, and a failed save restores the earlier one', () => {
  const ui = loadShortcuts({ devices: [...DEVICES] });
  assert.equal(ui.customize({ id: 'hx', shortcut: 'Alt+1' }).error, null);
  assert.match(ui.customize({ id: 'lg', shortcut: 'Alt+1' }).error, /another output/);
  assert.match(ui.customize({ id: 'lg', shortcut: 'Control+Alt+Space' }).error, /layout fix/);
  assert.deepEqual(Array.from(ui.settings().audioDevices, ({ id }) => id), ['hx']);
  ui.failSave();
  assert.throws(() => ui.customize({ id: 'hx', shortcut: 'Alt+2' }), /Disk full/);
  assert.ok(ui.callbacks.has('Alt+1'));
  assert.ok(!ui.callbacks.has('Alt+2'));
});

test('the layout fix cannot take the keys of a device', () => {
  const ui = loadShortcuts({ devices: [...DEVICES] });
  ui.updateSettings({ layoutFixHotkey: 'pause' });
  ui.customize({ id: 'hx', shortcut: 'Control+Alt+Space' });
  assert.match(ui.updateSettings({ layoutFixHotkey: 'ctrl-alt-space' }).error, /audio device/);
  assert.equal(ui.settings().layoutFixHotkey, 'pause');
});

test('recording a shortcut turns all of them off and back on', () => {
  const ui = loadShortcuts({ devices: [...DEVICES] });
  ui.update({ shortcutsEnabled: true });
  ui.customize({ id: 'hx', shortcut: 'Alt+1' });
  const before = [...ui.callbacks.keys()].sort();
  ui.record(true);
  assert.equal(ui.callbacks.size, 0);
  ui.record(false);
  assert.deepEqual([...ui.callbacks.keys()].sort(), before);
});

test('the tray lists connected devices, switches to one and reports a failure', async () => {
  const ui = loadShortcuts({ devices: [...DEVICES], switchDevice: async () => { throw new Error('Windows could not switch to this device.'); } });
  const submenu = label => Array.from(ui.getTrayMenu().find(item => item.label === label).submenu);
  assert.deepEqual(submenu('Output').map(({ label, checked }) => [label, checked]), [['LG ULTRAWIDE (NVIDIA)', true], ['Speakers (HyperX)', false]]);
  assert.equal(submenu('Microphone')[0].label, 'Microphone (R&&D)');
  submenu('Output')[1].click();
  await nextTurn();
  assert.deepEqual(ui.errors, ['Speakers (HyperX): Windows could not switch to this device.']);
  ui.audioStatus.devices = [];
  assert.deepEqual(submenu('Output').map(({ label, enabled }) => [label, enabled]), [['None connected', false]]);
});
