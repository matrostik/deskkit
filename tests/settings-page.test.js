const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DEFAULTS, THEMES, MAIN_TABS, WIN_KEY_LOCK_KEYS, WIN_KEY_LOCK_WHEN, createSettingsModel } = require('../src/settings');

// index.html shows defaults before settings load. These checks stop it drifting from src/settings.js.
const page = fs.readFileSync(require.resolve('../src/index.html'), 'utf8');
const tags = [...page.matchAll(/<(?:input|button)\b[^>]*>/g)].map(([tag]) => (
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]))
));
const withAttribute = name => tags.filter(tag => name in tag);
const valuesOf = name => tags.filter(tag => tag.name === name).map(tag => tag.value);

test('every simple setting has exactly one control of the right kind', () => {
  const simple = Object.entries(DEFAULTS).filter(([, value]) => ['boolean', 'number'].includes(typeof value));
  const controls = withAttribute('data-setting');
  assert.deepEqual(controls.map(tag => tag['data-setting']).sort(), simple.map(([key]) => key).sort());
  for (const tag of controls) {
    const value = DEFAULTS[tag['data-setting']];
    assert.equal(tag.type, typeof value === 'boolean' ? 'checkbox' : 'number');
    if (typeof value === 'number') assert.equal(Number(tag.value), value, tag['data-setting']);
  }
});

test('theme and startup view choices match the allowed values', () => {
  assert.deepEqual(valuesOf('theme'), [...THEMES]);
  assert.deepEqual(valuesOf('defaultMainTab'), [...MAIN_TABS]);
  assert.deepEqual(withAttribute('data-main-tab').map(tag => tag['data-main-tab']), [...MAIN_TABS]);
});

test('Windows key lock choices match the allowed values', () => {
  assert.deepEqual(valuesOf('winKeyLockKeys'), [...WIN_KEY_LOCK_KEYS]);
  assert.deepEqual(valuesOf('winKeyLockWhen'), [...WIN_KEY_LOCK_WHEN]);
});

// The page lists the Windows hotkeys; on macOS src/renderer.js swaps in the macOS ones (see renderer.test.js).
test('layout fix hotkey choices match the allowed values', () => {
  assert.deepEqual(valuesOf('layoutFixHotkey'), [...createSettingsModel('win32').LAYOUT_FIX_HOTKEYS]);
});

test('port controls match the default ports and names', () => {
  const ports = Object.keys(DEFAULTS.ports);
  assert.deepEqual(withAttribute('data-port').map(tag => tag['data-port']), ports);
  assert.deepEqual(tags.filter(tag => tag.class === 'port-enable-cb').map(tag => tag['data-port-id']), ports);
  assert.deepEqual(tags.filter(tag => tag.class === 'port-name-input').map(tag => tag.value), ports.map(id => DEFAULTS.ports[id].label));
  for (const chip of withAttribute('data-port')) {
    assert.equal(chip.title, `Switch to ${DEFAULTS.ports[chip['data-port']].label}`);
  }
});

test('shortcut controls match the default shortcuts', () => {
  const shown = Object.fromEntries(withAttribute('data-shortcut-key').map(tag => [tag['data-shortcut-key'], tag.value]));
  assert.deepEqual(shown, { ...DEFAULTS.shortcuts });
});

test('every settings tab has a pane, and every section has a rail button', () => {
  const panes = [...page.matchAll(/class="settings-pane[^"]*" id="pane-([\w-]+)"/g)].map(([, name]) => name);
  assert.deepEqual(withAttribute('data-tab').map(tag => tag['data-tab']), panes);
  for (const tag of withAttribute('data-tab')) assert.equal(tag['aria-controls'], `pane-${tag['data-tab']}`);
  assert.deepEqual(withAttribute('data-section').map(tag => tag['data-section']), ['monitor', 'sound', 'gaming', 'keyboard', 'settings']);
});
