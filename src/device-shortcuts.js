'use strict';
const { SHORTCUT_ACTIONS, acceleratorId, formatAccelerator, isDeviceAccelerator } = require('./shortcut-bindings');

const MAX_PER_KIND = 1; // One output and one microphone may share keys, such as those of a headset.

// Why `device` cannot have its shortcut, or null. `devices` are all devices, including it. `levelBindings` and
// `otherKeys` are what else DeskKit uses: the volume and brightness shortcuts, and { accelerator, label } for the rest.
function findConflict(device, { devices, levelBindings, otherKeys, isMac }) {
  const { kind, shortcut } = device;
  if (!isDeviceAccelerator(shortcut, isMac)) return `"${shortcut}" is not a valid shortcut.`;
  const id = acceleratorId(shortcut, isMac);
  const isSame = accelerator => Boolean(accelerator) && acceleratorId(accelerator, isMac) === id;
  const usedFor = label => `${formatAccelerator(shortcut, isMac)} is already used for ${label}.`;

  const action = Object.keys(SHORTCUT_ACTIONS).find(name => isSame(levelBindings[name]));
  if (action) return usedFor(SHORTCUT_ACTIONS[action].label.toLowerCase());
  const other = otherKeys.find(({ accelerator }) => isSame(accelerator));
  if (other) return usedFor(other.label);
  const sameKind = devices.filter(candidate => candidate.kind === kind && isSame(candidate.shortcut));
  return sameKind.length > MAX_PER_KIND ? usedFor(`another ${kind}`) : null;
}

/**
 * The global shortcuts that switch audio devices. They work whether or not the volume and brightness ones are on.
 *
 * `registrar` is Electron's globalShortcut. `levelShortcuts` are the volume and brightness shortcuts, whose automatic
 * fine-step versions give way to these. `onPress(ids)` gets the saved ids of the devices that share the pressed keys.
 * Each device is { id, kind, shortcut }; an empty shortcut means none.
 */
function createDeviceShortcuts({ registrar, levelShortcuts, isMac = process.platform === 'darwin', onPress }) {
  let registered = [];
  let unavailable = new Set(); // Ids of devices whose shortcut another app or the system uses.

  const idOf = accelerator => acceleratorId(accelerator, isMac);

  function release() {
    for (const accelerator of registered) registrar.unregister(accelerator);
    registered = [];
    unavailable = new Set();
  }

  function tryRegister(accelerator, callback) {
    try {
      return registrar.register(accelerator, callback);
    } catch {
      return false; // Electron cannot parse it.
    }
  }

  function groupByKeys(devices) {
    const groups = new Map();
    for (const device of devices.filter(({ shortcut }) => shortcut)) {
      const id = idOf(device.shortcut);
      groups.set(id, [...(groups.get(id) || []), device]);
    }
    return [...groups.values()];
  }

  // Register every shortcut that is available; isUnavailable() tells which are not.
  function enable(devices) {
    release();
    levelShortcuts.setReserved(devices.map(({ shortcut }) => shortcut).filter(Boolean));
    for (const group of groupByKeys(devices)) {
      const ids = group.map(({ id }) => id);
      const { shortcut } = group[0];
      if (tryRegister(shortcut, () => onPress(ids))) registered.push(shortcut);
      else ids.forEach(id => unavailable.add(id));
    }
  }

  // Switch from `current` to `next`. Returns why a changed shortcut was refused, leaving `current` in place, or null.
  function replace(current, next, levelBindings, otherKeys = []) {
    const before = new Map(current.map(({ id, shortcut }) => [id, shortcut]));
    const changed = next.filter(({ id, shortcut }) => shortcut && shortcut !== before.get(id));
    for (const device of changed) {
      const conflict = findConflict(device, { devices: next, levelBindings, otherKeys, isMac });
      if (conflict) return conflict;
    }
    enable(next);
    const refused = changed.find(({ id }) => unavailable.has(id));
    if (!refused) return null;
    enable(current);
    return `${formatAccelerator(refused.shortcut, isMac)} is in use by another app or the system.`;
  }

  return { enable, release, replace, isUnavailable: id => unavailable.has(id) };
}

module.exports = { createDeviceShortcuts };
