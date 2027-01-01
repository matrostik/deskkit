'use strict';
// What the configured shortcuts mean. Used by the main process and, as a plain script, by the window.

const SHORTCUT_ACTIONS = Object.freeze({
  volumeUp: Object.freeze({ feature: 'volume', direction: 1, label: 'Volume up' }),
  volumeDown: Object.freeze({ feature: 'volume', direction: -1, label: 'Volume down' }),
  brightnessUp: Object.freeze({ feature: 'brightness', direction: 1, label: 'Brightness up' }),
  brightnessDown: Object.freeze({ feature: 'brightness', direction: -1, label: 'Brightness down' })
});

const KEY_ALIASES = Object.freeze({ ctrl: 'control', cmd: 'command', option: 'alt', cmdorctrl: 'commandorcontrol', return: 'enter', esc: 'escape', meta: 'super' });
const KEY_LABELS = Object.freeze({ up: '↑', down: '↓', left: '←', right: '→', pageup: 'PageUp', pagedown: 'PageDown' });
const MODIFIER_LABELS = Object.freeze({
  mac: Object.freeze({ command: '⌘', control: '⌃', alt: '⌥', shift: '⇧', super: '⌘' }),
  other: Object.freeze({ command: 'Cmd', control: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Win' })
});

// Own entries only: a mistyped key such as "constructor" must not find an inherited property.
const lookUp = (table, key, fallback) => (Object.hasOwn(table, key) ? table[key] : fallback);

function parseAccelerator(accelerator, isMac) {
  const parts = accelerator.split('+').map(part => {
    const name = part.trim().toLowerCase();
    const known = lookUp(KEY_ALIASES, name, name);
    return known === 'commandorcontrol' ? (isMac ? 'command' : 'control') : known;
  });
  return { modifiers: parts.slice(0, -1), key: parts.at(-1) };
}

// Two spellings of the same keys, such as "Ctrl+Alt+Up" and "alt+control+up", have the same id.
function acceleratorId(accelerator, isMac) {
  const { modifiers, key } = parseAccelerator(accelerator, isMac);
  return [...new Set(modifiers)].sort().concat(key).join('+');
}

// Every accelerator to register: the chosen ones, then a Shift version of each for fine steps.
// A chosen shortcut, or a `reserved` accelerator used elsewhere in DeskKit, wins over an automatic Shift version.
function expandBindings(bindings, isMac, reserved = []) {
  const chosen = Object.entries(SHORTCUT_ACTIONS).map(([action, { feature, direction }]) => (
    { action, feature, direction, accelerator: bindings[action], fine: false }
  ));
  const taken = new Set([...chosen.map(({ accelerator }) => accelerator), ...reserved].map(accelerator => acceleratorId(accelerator, isMac)));
  const automatic = [];
  for (const binding of chosen) {
    const { modifiers } = parseAccelerator(binding.accelerator, isMac);
    if (!modifiers.length || modifiers.includes('shift')) continue;
    const parts = binding.accelerator.split('+');
    const accelerator = [...parts.slice(0, -1), 'Shift', parts.at(-1)].join('+');
    const id = acceleratorId(accelerator, isMac);
    if (taken.has(id)) continue;
    taken.add(id);
    automatic.push({ ...binding, accelerator, fine: true });
  }
  return [...chosen, ...automatic];
}

function modifierLabels(modifiers, isMac) {
  const labels = isMac ? MODIFIER_LABELS.mac : MODIFIER_LABELS.other;
  return modifiers.map(modifier => lookUp(labels, modifier, modifier));
}

function keyLabel(key) {
  return lookUp(KEY_LABELS, key, key.charAt(0).toUpperCase() + key.slice(1));
}

// "Ctrl+Alt+↑" for notices and hints.
function formatAccelerator(accelerator, isMac) {
  const { modifiers, key } = parseAccelerator(accelerator, isMac);
  return [...modifierLabels(modifiers, isMac), keyLabel(key)].join('+');
}

// How to show each feature's pair of keys. Keys that share modifiers form one combo: { modifiers, keys }.
function describeBindings(bindings, isMac, reserved = []) {
  const fineActions = new Set(expandBindings(bindings, isMac, reserved).filter(({ fine }) => fine).map(({ action }) => action));
  return ['volume', 'brightness'].map(feature => {
    const actions = Object.keys(SHORTCUT_ACTIONS).filter(action => SHORTCUT_ACTIONS[action].feature === feature);
    const combos = actions.map(action => {
      const { modifiers, key } = parseAccelerator(bindings[action], isMac);
      return { modifiers: modifierLabels(modifiers, isMac), keys: [keyLabel(key)] };
    });
    const [up, down] = combos;
    const shared = up.modifiers.join() === down.modifiers.join();
    // Left always reads before right, whichever raises the level.
    const keys = up.keys[0] === '→' && down.keys[0] === '←' ? ['←', '→'] : [...up.keys, ...down.keys];
    return {
      feature,
      combos: shared ? [{ modifiers: up.modifiers, keys }] : combos,
      hasFineStep: actions.every(action => fineActions.has(action))
    };
  });
}

// Electron's names for keys, by the position a key press reports. Positions, not letters: Ctrl+A must be the same
// shortcut when it is recorded while typing Ukrainian.
const KEY_CODES = Object.freeze({
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Space: 'Space', Tab: 'Tab', Enter: 'Return', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec'
});
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/i;
const MODIFIER_NAMES = Object.freeze(['command', 'control', 'alt', 'shift', 'super']);

function keyFromCode(code) {
  const character = /^(?:Key([A-Z])|Digit(\d))$/.exec(code);
  if (character) return character[1] || character[2];
  const numpad = /^Numpad(\d)$/.exec(code);
  if (numpad) return `num${numpad[1]}`;
  return FUNCTION_KEY.test(code) ? code : lookUp(KEY_CODES, code, null);
}

// Whether an audio device may use this shortcut. Without Ctrl, Alt or Win, a key would stop working for typing.
function isDeviceAccelerator(accelerator, isMac) {
  const { modifiers, key } = parseAccelerator(accelerator, isMac);
  if (!key || MODIFIER_NAMES.includes(key) || !modifiers.every(modifier => MODIFIER_NAMES.includes(modifier))) return false;
  return FUNCTION_KEY.test(key) || modifiers.some(modifier => modifier !== 'shift');
}

// The accelerator for a key press, or null while only modifiers are down or the key cannot be used.
function acceleratorFromKeyPress({ code, ctrlKey, altKey, shiftKey, metaKey }, isMac) {
  const key = keyFromCode(code);
  if (!key) return null;
  const modifiers = [[ctrlKey, 'Control'], [altKey, 'Alt'], [shiftKey, 'Shift'], [metaKey, isMac ? 'Command' : 'Super']];
  return [...modifiers.filter(([isDown]) => isDown).map(([, name]) => name), key].join('+');
}

if (typeof module !== 'undefined') {
  module.exports = {
    SHORTCUT_ACTIONS, acceleratorId, expandBindings, formatAccelerator, describeBindings, isDeviceAccelerator, acceleratorFromKeyPress
  };
}
