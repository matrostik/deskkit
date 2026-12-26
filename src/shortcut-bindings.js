'use strict';
// What the configured shortcuts mean. Used by the main process and, as a plain script, by the window.

const SHORTCUT_ACTIONS = Object.freeze({
  volumeUp: Object.freeze({ feature: 'volume', direction: 1, label: 'Volume up' }),
  volumeDown: Object.freeze({ feature: 'volume', direction: -1, label: 'Volume down' }),
  brightnessUp: Object.freeze({ feature: 'brightness', direction: 1, label: 'Brightness up' }),
  brightnessDown: Object.freeze({ feature: 'brightness', direction: -1, label: 'Brightness down' })
});

const KEY_ALIASES = Object.freeze({ ctrl: 'control', cmd: 'command', option: 'alt', cmdorctrl: 'commandorcontrol', return: 'enter', esc: 'escape' });
const KEY_LABELS = Object.freeze({ up: '↑', down: '↓', left: '←', right: '→', pageup: 'PageUp', pagedown: 'PageDown' });
const MODIFIER_LABELS = Object.freeze({
  mac: Object.freeze({ command: '⌘', control: '⌃', alt: '⌥', shift: '⇧' }),
  other: Object.freeze({ command: 'Cmd', control: 'Ctrl', alt: 'Alt', shift: 'Shift' })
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
// A chosen shortcut wins over an automatic Shift version of another one.
function expandBindings(bindings, isMac) {
  const chosen = Object.entries(SHORTCUT_ACTIONS).map(([action, { feature, direction }]) => (
    { action, feature, direction, accelerator: bindings[action], fine: false }
  ));
  const taken = new Set(chosen.map(({ accelerator }) => acceleratorId(accelerator, isMac)));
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
function describeBindings(bindings, isMac) {
  const fineActions = new Set(expandBindings(bindings, isMac).filter(({ fine }) => fine).map(({ action }) => action));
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

if (typeof module !== 'undefined') {
  module.exports = { SHORTCUT_ACTIONS, acceleratorId, expandBindings, formatAccelerator, describeBindings };
}
