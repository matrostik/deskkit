'use strict';
const { isDeepStrictEqual } = require('node:util');
const { SHORTCUT_ACTIONS, acceleratorId, expandBindings, formatAccelerator } = require('./shortcut-bindings');

// The other action already using the same keys, or undefined.
function findDuplicate(action, bindings, isMac) {
  const id = acceleratorId(bindings[action], isMac);
  return Object.keys(SHORTCUT_ACTIONS).find(other => other !== action && acceleratorId(bindings[other], isMac) === id);
}

// Names the shortcuts that are switched on but not working, or null.
function formatUnavailable(unavailable, isMac) {
  if (!unavailable.length) return null;
  const names = unavailable.map(({ action, accelerator, fine, outcome }) => {
    const keys = outcome === 'invalid' ? accelerator : formatAccelerator(accelerator, isMac);
    return `${keys} (${SHORTCUT_ACTIONS[action].label.toLowerCase()}${fine ? ', fine step' : ''})`;
  });
  return `Not working because the shortcut is invalid or in use elsewhere: ${names.join(', ')}.`;
}

/**
 * The global shortcuts that are active right now.
 *
 * `registrar` is Electron's globalShortcut: register() returns false for a key that is taken and throws
 * for one it cannot parse. `onPress({ feature, direction, fine })` runs for every press.
 */
function createShortcuts({ registrar, isMac = process.platform === 'darwin', onPress }) {
  let enabled = false;
  let registered = [];
  let unavailable = [];
  let active = null; // The bindings in use while enabled.
  let reserved = []; // Accelerators of audio devices.

  const show = accelerator => formatAccelerator(accelerator, isMac);
  const idOf = accelerator => acceleratorId(accelerator, isMac);

  function release() {
    for (const accelerator of registered) registrar.unregister(accelerator);
    registered = [];
    unavailable = [];
  }

  function tryRegister(accelerator, callback) {
    try {
      return registrar.register(accelerator, callback) ? 'registered' : 'taken';
    } catch {
      return 'invalid';
    }
  }

  function isValid(accelerator) {
    if (registered.some(own => idOf(own) === idOf(accelerator))) return true;
    const outcome = tryRegister(accelerator, () => {});
    if (outcome === 'registered') registrar.unregister(accelerator);
    return outcome !== 'invalid';
  }

  // Register every shortcut that is available; the others are listed in notice().
  function enable(bindings) {
    release();
    enabled = true;
    active = bindings;
    const used = new Set();
    for (const { action, feature, direction, accelerator, fine } of expandBindings(bindings, isMac, reserved)) {
      const id = idOf(accelerator);
      const outcome = used.has(id) ? 'duplicate' : tryRegister(accelerator, () => onPress({ feature, direction, fine }));
      used.add(id);
      if (outcome === 'registered') registered.push(accelerator);
      else unavailable.push({ action, accelerator, fine, outcome });
    }
  }

  function disable() {
    release();
    enabled = false;
  }

  // Keep these accelerators free for audio devices, also from the automatic fine-step versions.
  function setReserved(accelerators) {
    if (isDeepStrictEqual(accelerators, reserved)) return;
    reserved = [...accelerators];
    if (enabled) enable(active);
  }

  function findProblem(action, bindings) {
    const accelerator = bindings[action];
    const { label } = SHORTCUT_ACTIONS[action];
    if (!isValid(accelerator)) return `${label}: "${accelerator}" is not a valid shortcut.`;
    const other = findDuplicate(action, bindings, isMac);
    if (reserved.some(taken => idOf(taken) === idOf(accelerator))) return `${label}: ${show(accelerator)} is already used for an audio device.`;
    return other ? `${label}: ${show(accelerator)} is already used for ${SHORTCUT_ACTIONS[other].label.toLowerCase()}.` : null;
  }

  // Switch from `current` to `next`. Returns why a changed shortcut was refused, leaving `current` in place, or null.
  function replace(current, next) {
    const changed = Object.keys(SHORTCUT_ACTIONS).filter(action => current[action] !== next[action]);
    for (const action of changed) {
      const problem = findProblem(action, next);
      if (problem) return problem;
    }
    if (!enabled || !changed.length) return null;
    enable(next);
    const refused = unavailable.find(({ action, fine }) => !fine && changed.includes(action));
    if (!refused) return null;
    enable(current);
    return `${SHORTCUT_ACTIONS[refused.action].label}: ${show(refused.accelerator)} is in use by another app or the system.`;
  }

  return { enable, disable, setReserved, replace, notice: () => formatUnavailable(unavailable, isMac) };
}

module.exports = { createShortcuts };
