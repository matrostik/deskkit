const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DEFAULTS } = require('../src/settings');

function loadShortcuts() {
  const callbacks = new Map();
  const writes = [];
  const features = [];
  const errors = [];
  let settings = { ...DEFAULTS, shortcutVolumeStep: 7, volumeStep: 3, shortcutBrightnessStep: 10, brightnessStep: 4 };
  let failRead = false;
  let failSave = false;
  const saved = [];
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
    dialog: { showErrorBox: (_title, message) => errors.push(message) }
  };
  const backend = async ({ feature, operation, value }) => {
    if (failRead) throw new Error('Monitor unavailable');
    features.push(feature);
    if (operation === 'set') writes.push(value);
    return { current: operation === 'set' ? value : 50 };
  };
  const context = vm.createContext({
    require: name => name === 'electron' ? electron : name === './backend' ? { createMonitorBackend: () => ({ capabilities: {}, execute: backend }) }
      : name.startsWith('.') ? require(path.join('../src', name)) : require(name),
    process: { platform: 'win32', argv: [] }, __dirname: path.resolve('src'), console,
    store: {
      get: () => settings,
      update: patch => {
        if (failSave) throw new Error('Disk full');
        saved.push({ ...patch });
        settings = { ...settings, ...patch, shortcuts: { ...settings.shortcuts, ...patch.shortcuts } };
        return settings;
      }
    }
  });
  vm.runInContext(fs.readFileSync(require.resolve('../src/main'), 'utf8'), context);
  vm.runInContext('settingsStore = store; shortcuts.enable(store.get().shortcuts);', context);
  return {
    callbacks, writes, features, errors, saved,
    failSave: () => { failSave = true; },
    update: patch => { settings = { ...settings, ...patch }; },
    register: () => vm.runInContext('shortcuts.enable(settingsStore.get().shortcuts);', context),
    settings: () => settings,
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
  assert.deepEqual(ui.saved, [{}]);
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
