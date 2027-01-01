'use strict';
// The Sound section: the computer's audio devices, their names and their shortcuts. A plain script for the window.

const EDIT_NAME = 'name';
const EDIT_SHORTCUT = 'shortcut';

// Creates the elements of the Sound section.
function createSoundElements(document) {
  function create(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, label, onClick) {
    const node = create('button', className, text);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  return { create, button };
}

// Calls `finish` once: with the field's text, or with null when cancelled. `isLeaving` means the focus went elsewhere.
function createNameField({ create }, device, maxLength, finish) {
  const input = create('input', 'app-name-input');
  input.type = 'text';
  input.maxLength = maxLength;
  input.value = device.name === device.windowsName ? '' : device.name;
  input.placeholder = device.windowsName;
  input.setAttribute('aria-label', `Name for ${device.windowsName}`);
  input.addEventListener('blur', () => finish(input.value.trim(), { isLeaving: true }));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') return finish(input.value.trim());
    if (event.key !== 'Escape') return undefined;
    event.stopPropagation();
    return finish(null);
  });
  return input;
}

// Takes the next usable key press and calls `finish` with its accelerator, or with null when cancelled.
function createShortcutField({ button }, device, isMac, finish) {
  const field = button('device-action recording', 'Press keys…', `Press the shortcut for ${device.name}, or Escape to cancel`);
  field.addEventListener('blur', () => finish(null, { isLeaving: true }));
  field.addEventListener('keydown', event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return finish(null);
    const accelerator = acceleratorFromKeyPress(event, isMac);
    if (!accelerator) return undefined;
    if (isDeviceAccelerator(accelerator, isMac)) return finish(accelerator);
    field.textContent = `Add ${isMac ? '⌃, ⌥ or ⌘' : 'Ctrl, Alt or Win'}`;
    return undefined;
  });
  return field;
}

function describeDevice(device) {
  if (!device.connected) return 'Not connected';
  const original = device.name === device.windowsName ? '' : device.windowsName;
  return [device.isDefault ? 'In use' : '', original].filter(Boolean).join(' · ');
}

// The button that switches to a device, with its name and state.
function createDeviceButton({ create, button }, device, onSwitch) {
  const select = button('device-select', undefined, device.isDefault ? `${device.name}, in use` : `Switch to ${device.name}`, async () => {
    select.disabled = true;
    await onSwitch();
    select.disabled = false;
  });
  select.disabled = !device.connected;
  select.setAttribute('aria-pressed', String(device.isDefault));
  const text = create('span', 'toggle-text');
  text.append(create('span', 'toggle-title', device.name));
  const note = describeDevice(device);
  if (note) text.append(create('span', 'toggle-desc', note));
  if (device.shortcutFailed) text.append(create('span', 'toggle-desc device-problem', 'Shortcut is in use by another app or the system'));
  select.append(create('span', 'device-dot'), text);
  return select;
}

// The buttons below a device. Returns them by what they do; `remove` only exists when there is a shortcut.
function createDeviceActions({ button }, device, isMac, { onShortcut, onRemove, onRename }) {
  const keys = device.shortcut ? formatAccelerator(device.shortcut, isMac) : '';
  const label = keys ? `Change the shortcut for ${device.name}, now ${keys}` : `Set a shortcut for ${device.name}`;
  return {
    shortcut: button('device-action', keys || 'Set shortcut', label, onShortcut),
    ...(keys && { remove: button('device-action', '×', `Remove the shortcut for ${device.name}`, onRemove) }),
    rename: button('device-action', 'Rename', `Rename ${device.name}`, onRename)
  };
}

/**
 * Runs `rebuild` at once, or after the click under way: replacing a pressed button would lose its click. Pressing a
 * button also takes the focus from a field, which is what ends an edit.
 */
function createRebuildQueue({ document, containers, rebuild }) {
  let isPressed = false;
  let isWaiting = false;
  const release = () => {
    if (!isPressed) return;
    isPressed = false;
    // The click comes right after the release.
    setTimeout(() => {
      if (isWaiting && !isPressed) run();
    }, 0);
  };
  function run() {
    isWaiting = isPressed;
    if (!isPressed) rebuild();
  }
  containers.forEach(container => container.addEventListener('pointerdown', () => { isPressed = true; }));
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  return run;
}

/**
 * `bridge` is window.monitor.audioDevices. `showError(message)` shows a problem, or clears it when empty.
 * `render({ state, error, devices, maxNameLength })` shows the devices, each as listDevices() in src/audio-devices.js
 * describes them, plus `shortcutFailed` when another app has its shortcut.
 */
function createSoundView({ document, bridge, isMac, showError, formatError }) {
  const elements = createSoundElements(document);
  const lists = { output: document.querySelector('#sound-outputs'), microphone: document.querySelector('#sound-microphones') };
  const status = document.querySelector('#sound-status');
  const requestRebuild = createRebuildQueue({ document, containers: Object.values(lists), rebuild });
  let sound = { state: 'off', error: null, devices: [] };
  let edit = null; // { id, mode } while a name or shortcut is being changed
  let shown = null; // What the lists show, to leave them and the focus alone when nothing changed.
  let focusTarget = null; // { id, control } to focus after the next rebuild

  async function run(action, fallback) {
    showError('');
    try {
      const result = await action();
      if (result?.error) showError(result.error);
    } catch (error) {
      showError(formatError(error, fallback));
    }
  }

  const customize = (device, change) => run(() => bridge.customize({ id: device.id, ...change }), 'Could not save the change.');
  const setRecording = isRecording => run(() => bridge.setRecording(isRecording), 'Could not turn the shortcuts off or on.');

  function startEdit(device, mode) {
    edit = { id: device.id, mode };
    focusTarget = { id: device.id, control: 'field' };
    requestRebuild();
  }

  // Ends `ended`, if it is still the current edit. Removing a field takes its focus away, which must not end it twice.
  function endEdit(ended, control, isLeaving) {
    if (edit !== ended) return false;
    edit = null;
    if (!isLeaving) focusTarget = { id: ended.id, control };
    requestRebuild();
    return true;
  }

  function createField(device) {
    const current = edit;
    if (current.mode === EDIT_NAME) {
      return createNameField(elements, device, sound.maxNameLength, async (label, { isLeaving = false } = {}) => {
        if (endEdit(current, 'rename', isLeaving) && label !== null) await customize(device, { label });
      });
    }
    // DeskKit's own shortcuts are off meanwhile, so that they can be pressed here.
    setRecording(true);
    return createShortcutField(elements, device, isMac, async (shortcut, { isLeaving = false } = {}) => {
      if (!endEdit(current, 'shortcut', isLeaving)) return;
      await setRecording(false);
      if (shortcut) await customize(device, { shortcut });
    });
  }

  function createControls(device) {
    if (edit?.id === device.id) return { field: createField(device) };
    return createDeviceActions(elements, device, isMac, {
      onShortcut: () => startEdit(device, EDIT_SHORTCUT),
      onRename: () => startEdit(device, EDIT_NAME),
      onRemove() {
        focusTarget = { id: device.id, control: 'shortcut' };
        return customize(device, { shortcut: '' });
      }
    });
  }

  function createRow(device) {
    const select = createDeviceButton(elements, device, () => {
      focusTarget = { id: device.id, control: 'select' };
      return run(() => bridge.switchTo(device.id), 'Could not switch to this device.');
    });
    const controls = createControls(device);
    const actions = elements.create('div', 'device-actions');
    actions.append(...Object.values(controls));
    const row = elements.create('li', 'device-row');
    row.append(select, actions);
    const target = focusTarget?.id === device.id ? { select, ...controls }[focusTarget.control] : null;
    return { row, target };
  }

  function rebuild() {
    shown = JSON.stringify(sound.devices);
    const targets = [];
    for (const [kind, list] of Object.entries(lists)) {
      const rows = sound.devices.filter(device => device.kind === kind).map(createRow);
      targets.push(...rows.map(({ target }) => target).filter(Boolean));
      list.replaceChildren(...(rows.length ? rows.map(({ row }) => row) : [elements.create('li', 'toggle-desc', 'None connected')]));
    }
    focusTarget = null;
    targets[0]?.focus({ preventScroll: true });
  }

  function statusText() {
    if (sound.state === 'error') return sound.error;
    return sound.state === 'ready' ? '' : 'Looking for audio devices…';
  }

  function render(next) {
    sound = next;
    status.textContent = statusText();
    status.hidden = !status.textContent;
    if (edit && sound.devices.some(({ id }) => id === edit.id)) return; // Shown when the edit ends.
    if (edit) { // The device is gone, and with it the field.
      const { mode } = edit;
      edit = null;
      if (mode === EDIT_SHORTCUT) setRecording(false);
    }
    if (shown !== JSON.stringify(sound.devices)) requestRebuild();
  }

  document.querySelector('#sound-system-settings').addEventListener('click', () => (
    run(() => bridge.openSystemSettings(), 'Could not open the sound settings.')
  ));

  return { render };
}
