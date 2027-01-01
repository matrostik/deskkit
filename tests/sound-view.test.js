const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { element } = require('./helpers/element');

const speakers = { id: 'a', kind: 'output', name: 'Speakers', windowsName: 'Speakers', shortcut: '', connected: true, isDefault: true, shortcutFailed: false };
const headset = { ...speakers, id: 'b', name: 'Headset', windowsName: 'Speakers (HyperX)', shortcut: 'Control+Alt+1', isDefault: false };
const ready = (...devices) => ({ state: 'ready', error: null, maxNameLength: 24, devices });

function setup({ switchError = null } = {}) {
  const nodes = new Map();
  const calls = [];
  const errors = [];
  const get = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  };
  const documentListeners = {};
  const timers = [];
  const context = vm.createContext({
    setTimeout: callback => timers.push(callback),
    document: {
      querySelector: get,
      createElement: () => element(),
      addEventListener: (name, callback) => { documentListeners[name] = callback; }
    },
    errors,
    bridge: {
      switchTo: async id => { calls.push(['switch', id]); if (switchError) throw new Error(switchError); },
      customize: async change => { calls.push(['customize', { ...change }]); return { error: null }; },
      setRecording: async isOn => { calls.push(['recording', isOn]); },
      openSystemSettings: async () => { calls.push(['system']); }
    }
  });
  for (const script of ['shortcut-bindings', 'sound-view']) vm.runInContext(fs.readFileSync(require.resolve(`../src/${script}`), 'utf8'), context);
  const view = vm.runInContext('createSoundView({ document, bridge, isMac: false, showError: m => errors.push(m), formatError: e => e.message })', context);
  const row = (index, list = '#sound-outputs') => get(list).children[index];
  const actions = index => row(index).children[1].children;
  const action = (index, text) => actions(index).find(node => node.textContent === text);
  const notes = index => row(index).children[0].children[1].children.map(node => node.textContent);
  const key = (node, event) => node.listeners.keydown({ preventDefault() {}, stopPropagation() {}, ...event });
  // As the browser does it: pressing moves the focus, and the click follows the release if the button is still there.
  const clickWhileEditing = async (field, target, list = '#sound-outputs') => {
    get(list).listeners.pointerdown();
    field.listeners.blur();
    await new Promise(resolve => setImmediate(resolve));
    const isShown = get(list).children.some(({ children: [select, buttons] }) => select === target || buttons.children.includes(target));
    documentListeners.pointerup();
    if (isShown) target.click();
    timers.splice(0).forEach(callback => callback());
  };
  return { view, get, calls, errors, row, actions, action, notes, key, clickWhileEditing };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

test('lists outputs and microphones with their state', () => {
  const s = setup();
  s.view.render(ready(speakers, headset, { ...headset, id: 'c', connected: false, shortcutFailed: true }));
  assert.deepEqual(s.notes(0), ['Speakers', 'In use']);
  assert.deepEqual(s.notes(1), ['Headset', 'Speakers (HyperX)']);
  assert.deepEqual(s.notes(2), ['Headset', 'Not connected', 'Shortcut is in use by another app or the system']);
  assert.equal(s.row(2).children[0].disabled, true);
  assert.ok(s.action(1, 'Ctrl+Alt+1'));
  assert.equal(s.row(0, '#sound-microphones').textContent, 'None connected');
  s.view.render({ state: 'error', error: 'Stopped.', devices: [] });
  assert.equal(s.get('#sound-status').textContent, 'Stopped.');
});

test('clicking a device switches to it and shows a failure', async () => {
  const s = setup({ switchError: 'Windows could not switch to this device.' });
  s.view.render(ready(speakers, headset));
  await s.row(1).children[0].click();
  assert.deepEqual(s.calls, [['switch', 'b']]);
  assert.equal(s.errors.at(-1), 'Windows could not switch to this device.');
  assert.equal(s.row(1).children[0].disabled, false);
});

test('recording takes the first usable keys, with DeskKit shortcuts off meanwhile', async () => {
  const s = setup();
  s.view.render(ready(speakers));
  s.action(0, 'Set shortcut').click();
  const recorder = s.actions(0)[0];
  s.key(recorder, { code: 'ControlLeft', ctrlKey: true });
  s.key(recorder, { code: 'KeyA' });
  assert.equal(recorder.textContent, 'Add Ctrl, Alt or Win');
  s.key(recorder, { code: 'Digit2', ctrlKey: true, altKey: true });
  recorder.listeners.blur(); // The browser sends this when the field is removed.
  await settled();
  assert.deepEqual(s.calls, [['recording', true], ['recording', false], ['customize', { id: 'a', shortcut: 'Control+Alt+2' }]]);
});

test('Escape or leaving the field cancels recording', async () => {
  for (const cancel of [(s, node) => s.key(node, { key: 'Escape', code: 'Escape' }), (s, node) => node.listeners.blur()]) {
    const s = setup();
    s.view.render(ready(speakers));
    s.action(0, 'Set shortcut').click();
    cancel(s, s.actions(0)[0]);
    await settled();
    assert.deepEqual(s.calls, [['recording', true], ['recording', false]]);
  }
});

test('a device list that arrives during an edit waits until it ends', async () => {
  const s = setup();
  s.view.render(ready(speakers));
  s.action(0, 'Rename').click();
  const input = s.actions(0)[0];
  s.view.render(ready(speakers, headset));
  assert.equal(s.actions(0)[0], input);
  input.value = ' Desk ';
  s.key(input, { key: 'Enter' });
  await settled();
  assert.deepEqual(s.calls, [['customize', { id: 'a', label: 'Desk' }]]);
  assert.equal(s.get('#sound-outputs').children.length, 2);
});

test('unplugging the device being edited turns the shortcuts back on', async () => {
  const s = setup();
  s.view.render(ready(speakers, headset));
  s.action(1, 'Ctrl+Alt+1').click();
  const field = s.actions(1)[0];
  s.view.render(ready(speakers));
  field.listeners.blur(); // The browser sends this when the field is removed.
  await settled();
  assert.deepEqual(s.calls, [['recording', true], ['recording', false]]);
  assert.equal(s.get('#sound-outputs').children.length, 1);
});

test('a shortcut can be removed, and the system settings opened', async () => {
  const s = setup();
  s.view.render(ready(headset));
  await s.action(0, '×').click();
  await s.get('#sound-system-settings').click();
  assert.deepEqual(s.calls, [['customize', { id: 'b', shortcut: '' }], ['system']]);
});

test('unplugging the device being renamed does not save the name', async () => {
  const s = setup();
  s.view.render(ready(speakers, headset));
  s.action(1, 'Rename').click();
  const field = s.actions(1)[0];
  field.value = 'Half a na';
  s.view.render(ready(speakers));
  field.listeners.blur();
  await settled();
  assert.deepEqual(s.calls, []);
});

test('a click on another device while renaming saves the name and still counts', async () => {
  const s = setup();
  s.view.render(ready(speakers, headset));
  s.action(0, 'Rename').click();
  const field = s.actions(0)[0];
  field.value = 'Desk';
  await s.clickWhileEditing(field, s.row(1).children[0]);
  await settled();
  assert.deepEqual(s.calls, [['customize', { id: 'a', label: 'Desk' }], ['switch', 'b']]);
  assert.ok(s.action(0, 'Rename')); // The field is gone.
});

test('a click on another shortcut button while recording starts recording there', async () => {
  const s = setup();
  s.view.render(ready(speakers, headset));
  s.action(0, 'Set shortcut').click();
  await s.clickWhileEditing(s.actions(0)[0], s.action(1, 'Ctrl+Alt+1'));
  await settled();
  assert.deepEqual(s.calls, [['recording', true], ['recording', false], ['recording', true]]);
  assert.equal(s.actions(1)[0].textContent, 'Press keys…');
});
