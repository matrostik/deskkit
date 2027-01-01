const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createShortcuts } = require('../src/shortcuts');
const { createDeviceShortcuts } = require('../src/device-shortcuts');
const { acceleratorId, acceleratorFromKeyPress, isDeviceAccelerator, formatAccelerator } = require('../src/shortcut-bindings');
const { DEFAULT_SHORTCUTS } = require('../src/settings');

const idOf = accelerator => acceleratorId(accelerator, false);
const device = (id, shortcut, kind = 'output') => ({ id, kind, shortcut });

function setup({ taken = [] } = {}) {
  const keys = new Map();
  const presses = [];
  const registrar = {
    register(accelerator, callback) {
      const id = idOf(accelerator);
      if (keys.has(id) || taken.map(idOf).includes(id)) return false;
      keys.set(id, callback);
      return true;
    },
    unregister: accelerator => keys.delete(idOf(accelerator))
  };
  const levels = createShortcuts({ registrar, isMac: false, onPress: press => presses.push(press) });
  const devices = createDeviceShortcuts({ registrar, levelShortcuts: levels, isMac: false, onPress: ids => presses.push(ids) });
  const replace = (current, next, otherKeys) => devices.replace(current, next, DEFAULT_SHORTCUTS, otherKeys);
  return { keys, presses, levels, devices, replace, press: accelerator => keys.get(idOf(accelerator))() };
}

test('one press switches an output and a microphone that share keys', () => {
  const s = setup();
  s.devices.enable([device('out', 'Ctrl+Alt+1'), device('mic', 'Alt+Control+1', 'microphone'), device('none', '')]);
  s.press('Ctrl+Alt+1');
  assert.deepEqual(s.presses, [['out', 'mic']]);
  s.devices.release();
  assert.equal(s.keys.size, 0);
});

test('refuses keys that DeskKit already uses, even while volume shortcuts are off', () => {
  const s = setup();
  const current = [device('a', 'Ctrl+Alt+1')];
  s.devices.enable(current);
  const refusal = (shortcut, kind) => s.replace(current, [...current, device('b', shortcut, kind)], [{ accelerator: 'ctrl+alt+space', label: 'the layout fix' }]);
  assert.match(refusal('Ctrl+Alt+1'), /already used for another output/);
  assert.match(refusal('Ctrl+Alt+Up'), /already used for volume up/);
  assert.match(refusal('Ctrl+Alt+Space'), /already used for the layout fix/);
  assert.match(refusal('Shift+A'), /not a valid shortcut/);
  assert.equal(refusal('Ctrl+Alt+1', 'microphone'), null);
});

test('keys of another app are refused and the earlier shortcuts stay', () => {
  const s = setup({ taken: ['Ctrl+Alt+2'] });
  const current = [device('a', 'Ctrl+Alt+1')];
  s.devices.enable(current);
  assert.match(s.replace(current, [device('a', 'Ctrl+Alt+2')]), /in use by another app/);
  assert.deepEqual([...s.keys.keys()], [idOf('Ctrl+Alt+1')]);
  // Saved earlier, and taken by another app since.
  s.devices.enable([device('a', 'Ctrl+Alt+2'), device('b', 'Ctrl+Alt+3')]);
  assert.deepEqual([s.devices.isUnavailable('a'), s.devices.isUnavailable('b')], [true, false]);
});

test('an automatic fine-step shortcut gives way to a device and comes back after it', () => {
  const s = setup();
  s.levels.enable(DEFAULT_SHORTCUTS);
  const current = [device('a', 'Ctrl+Alt+Shift+Up')];
  assert.equal(s.replace([], current), null);
  s.press('Ctrl+Alt+Shift+Up');
  assert.deepEqual(s.presses.at(-1), ['a']);
  assert.equal(s.levels.notice(), null);
  assert.equal(s.replace(current, []), null);
  s.press('Ctrl+Alt+Shift+Up');
  assert.deepEqual(s.presses.at(-1), { feature: 'volume', direction: 1, fine: true });
});

test('a volume shortcut cannot take the keys of a device', () => {
  const s = setup();
  s.devices.enable([device('a', 'Ctrl+Alt+1')]);
  assert.match(s.levels.replace(DEFAULT_SHORTCUTS, { ...DEFAULT_SHORTCUTS, volumeUp: 'Ctrl+Alt+1' }), /already used for an audio device/);
});

test('key presses become accelerators by position, whatever the keyboard layout', () => {
  const press = (code, modifiers = {}) => acceleratorFromKeyPress({ code, key: 'ф', ...modifiers }, false);
  assert.equal(press('KeyA', { ctrlKey: true, altKey: true }), 'Control+Alt+A');
  assert.equal(press('Digit1', { metaKey: true }), 'Super+1');
  assert.equal(press('Numpad5', { altKey: true, shiftKey: true }), 'Alt+Shift+num5');
  assert.equal(press('ArrowUp', { ctrlKey: true }), 'Control+Up');
  assert.equal(press('F13'), 'F13');
  assert.equal(press('ControlLeft', { ctrlKey: true }), null);
  assert.equal(press('constructor'), null);
  assert.equal(acceleratorFromKeyPress({ code: 'KeyA', metaKey: true }, true), 'Command+A');
  assert.equal(formatAccelerator('Super+1', false), 'Win+1');
});

test('a device shortcut needs Ctrl, Alt or Win unless it is a function key', () => {
  for (const valid of ['F1', 'F24', 'Shift+F5', 'Control+A', 'Super+1', 'CommandOrControl+Alt+Up']) assert.equal(isDeviceAccelerator(valid, false), true, valid);
  for (const invalid of ['A', 'Shift+A', 'F25', 'Control', 'Control+', '', 'Bogus+A']) assert.equal(isDeviceAccelerator(invalid, false), false, invalid);
});
