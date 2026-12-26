const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createShortcuts } = require('../src/shortcuts');
const { acceleratorId, expandBindings, formatAccelerator, describeBindings } = require('../src/shortcut-bindings');
const { DEFAULT_SHORTCUTS } = require('../src/settings');

// A fake globalShortcut. Keys in `taken` belong to another app; "bogus" cannot be parsed.
function setup({ taken = [] } = {}) {
  const keys = new Map();
  const presses = [];
  const registrar = {
    register(accelerator, callback) {
      if (accelerator.includes('bogus')) throw new TypeError('conversion failure');
      const id = acceleratorId(accelerator, false);
      if (keys.has(id) || taken.some(key => acceleratorId(key, false) === id)) return false;
      keys.set(id, callback);
      return true;
    },
    unregister: accelerator => keys.delete(acceleratorId(accelerator, false))
  };
  const shortcuts = createShortcuts({ registrar, isMac: false, onPress: press => presses.push(press) });
  return { shortcuts, keys, presses, taken, has: accelerator => keys.has(acceleratorId(accelerator, false)) };
}

const withKeys = changes => ({ ...DEFAULT_SHORTCUTS, ...changes });

test('registers every shortcut with its fine-step version, and releases them', () => {
  const s = setup();
  s.shortcuts.enable(DEFAULT_SHORTCUTS);
  assert.equal(s.keys.size, 8);
  s.keys.get(acceleratorId('Ctrl+Alt+Up', false))();
  s.keys.get(acceleratorId('Ctrl+Alt+Shift+Left', false))();
  assert.deepEqual(s.presses, [{ feature: 'volume', direction: 1, fine: false }, { feature: 'brightness', direction: -1, fine: true }]);
  assert.equal(s.shortcuts.notice(), null);
  s.shortcuts.disable();
  assert.equal(s.keys.size, 0);
});

for (const enabled of [true, false]) {
  const state = enabled ? 'on' : 'off';
  test(`refuses invalid and duplicate shortcuts while shortcuts are ${state}`, () => {
    const s = setup();
    if (enabled) s.shortcuts.enable(DEFAULT_SHORTCUTS);
    const before = [...s.keys.keys()];
    assert.match(s.shortcuts.replace(DEFAULT_SHORTCUTS, withKeys({ volumeUp: 'bogus+key' })), /Volume up: "bogus\+key" is not a valid/);
    assert.equal(s.shortcuts.replace(DEFAULT_SHORTCUTS, withKeys({ volumeUp: 'alt+ctrl+down' })), 'Volume up: Alt+Ctrl+↓ is already used for volume down.');
    assert.equal(s.shortcuts.replace(DEFAULT_SHORTCUTS, withKeys({ volumeUp: 'Alt+PageUp' })), null);
    if (!enabled) assert.deepEqual([...s.keys.keys()], before);
    else assert.ok(s.has('Alt+PageUp'));
  });
}

test('refuses a new shortcut another app uses and restores the previous ones', () => {
  const s = setup({ taken: ['Alt+PageUp'] });
  s.shortcuts.enable(DEFAULT_SHORTCUTS);
  assert.match(s.shortcuts.replace(DEFAULT_SHORTCUTS, withKeys({ volumeUp: 'Alt+PageUp' })), /Volume up: Alt\+PageUp is in use by another app/);
  assert.equal(s.keys.size, 8);
  assert.equal(s.shortcuts.notice(), null);
});

test('a taken key is named while the others work, and is retried on the next change', () => {
  const s = setup({ taken: ['Ctrl+Alt+Up'] });
  s.shortcuts.enable(DEFAULT_SHORTCUTS);
  assert.equal(s.keys.size, 7);
  assert.match(s.shortcuts.notice(), /Ctrl\+Alt\+↑ \(volume up\)/);
  // An unrelated change is still accepted.
  const next = withKeys({ brightnessUp: 'Alt+PageUp' });
  assert.equal(s.shortcuts.replace(DEFAULT_SHORTCUTS, next), null);
  assert.ok(s.has('Alt+PageUp'));
  s.taken.length = 0;
  s.shortcuts.enable(next);
  assert.equal(s.shortcuts.notice(), null);
});

test('a saved duplicate keeps the first action and names the second', () => {
  const s = setup();
  s.shortcuts.enable(withKeys({ volumeDown: 'Control+Alt+Up' }));
  assert.match(s.shortcuts.notice(), /\(volume down\)/);
  s.keys.get(acceleratorId('Ctrl+Alt+Up', false))();
  assert.equal(s.presses[0].direction, 1);
});

test('a chosen shortcut wins over an automatic Shift version', () => {
  const s = setup();
  const next = withKeys({ volumeUp: 'Alt+Up', brightnessUp: 'Alt+Shift+Up' });
  s.shortcuts.enable(DEFAULT_SHORTCUTS);
  assert.equal(s.shortcuts.replace(DEFAULT_SHORTCUTS, next), null);
  s.keys.get(acceleratorId('Alt+Shift+Up', false))();
  assert.deepEqual(s.presses, [{ feature: 'brightness', direction: 1, fine: false }]);
  const fine = expandBindings(next, false).filter(binding => binding.fine).map(binding => binding.action);
  assert.deepEqual(fine, ['volumeDown', 'brightnessDown']);
});

test('accelerators are formatted for each system', () => {
  assert.equal(formatAccelerator('CommandOrControl+Alt+Up', false), 'Ctrl+Alt+↑');
  assert.equal(formatAccelerator('CommandOrControl+Alt+Up', true), '⌘+⌥+↑');
  assert.notEqual(acceleratorId('CmdOrCtrl+B', true), acceleratorId('Ctrl+B', true));
});

test('default bindings are described as one combo per feature', () => {
  assert.deepEqual(describeBindings(DEFAULT_SHORTCUTS, false), [
    { feature: 'volume', combos: [{ modifiers: ['Ctrl', 'Alt'], keys: ['↑', '↓'] }], hasFineStep: true },
    { feature: 'brightness', combos: [{ modifiers: ['Ctrl', 'Alt'], keys: ['←', '→'] }], hasFineStep: true }
  ]);
});

test('a malformed saved shortcut named like a built-in property can still be shown', () => {
  for (const accelerator of ['Alt+constructor', 'toString+Up', '__proto__+Up']) {
    const bindings = withKeys({ volumeUp: accelerator });
    assert.doesNotThrow(() => describeBindings(bindings, false));
    assert.equal(typeof formatAccelerator(accelerator, false), 'string');
  }
  assert.equal(formatAccelerator('Alt+constructor', false), 'Alt+Constructor');
});
