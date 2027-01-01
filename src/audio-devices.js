'use strict';
const { createWindowsHelper } = require('./windows-helper');

const KIND_LABELS = Object.freeze({ output: 'Output', microphone: 'Microphone' });
const SWITCH_TIMEOUT_MS = 5000;

// Windows numbers a device it has seen on another port, such as "2- HyperX QuadCast S".
const withoutNumber = adapter => (adapter || '').replace(/^\d+- /, '');

function windowsName({ name, adapter }) {
  const device = withoutNumber(adapter);
  if (!name) return device || 'Unknown device';
  return device && device !== name ? `${name} (${device})` : name;
}

// Saved devices have '' for a name the system did not give. Two devices without any name are not known to be the same.
function sameDevice(a, b) {
  const [name, adapter] = [a.name || '', withoutNumber(a.adapter)];
  return Boolean(name || adapter) && a.kind === b.kind && name === (b.name || '') && adapter === withoutNumber(b.adapter);
}

/**
 * Finds each saved device among the connected ones. Returns a Map from the saved device to the connected one.
 *
 * Windows may give a device a new id when it is plugged in again, so a saved device that is missing by id is
 * matched by its name, but only if no other device could be meant.
 */
function matchSavedDevices(saved, connected) {
  const matches = new Map();
  for (const entry of saved) {
    const device = connected.find(({ id }) => id === entry.id);
    if (device) matches.set(entry, device);
  }
  const claimed = new Set(matches.values());
  const missing = saved.filter(entry => !matches.has(entry));
  for (const entry of missing) {
    const candidates = connected.filter(device => !claimed.has(device) && sameDevice(device, entry));
    const isOnlyOne = candidates.length === 1 && missing.filter(other => sameDevice(other, entry)).length === 1;
    if (isOnlyOne) matches.set(entry, candidates[0]);
  }
  return matches;
}

/**
 * The devices to show: the connected ones, then the disconnected ones that have a shortcut.
 * Each is { id, savedId, kind, name, windowsName, shortcut, connected, isDefault }, where `name` is what people see
 * and `savedId` is the id in the settings, or null. Windows may have given the device a new one since.
 */
function listDevices(saved, connected) {
  const matches = matchSavedDevices(saved, connected);
  const savedFor = new Map([...matches].map(([entry, device]) => [device, entry]));
  const describe = (device, entry, isConnected) => ({
    id: device.id,
    savedId: entry?.id ?? null,
    kind: device.kind,
    name: entry?.label || windowsName(device),
    windowsName: windowsName(device),
    shortcut: entry?.shortcut || '',
    connected: isConnected,
    isDefault: isConnected && device.isDefault === true
  });
  return [
    ...connected.map(device => describe(device, savedFor.get(device), true)),
    ...saved.filter(entry => entry.shortcut && !matches.has(entry)).map(entry => describe(entry, entry, false))
  ];
}

// The saved devices after changing the label or shortcut of one. A device with neither is not worth saving.
function customizeDevice(saved, connected, id, change) {
  const matches = matchSavedDevices(saved, connected);
  const device = connected.find(other => other.id === id);
  const entry = saved.find(other => (device ? matches.get(other) === device : other.id === id));
  const source = device || entry;
  if (!source) throw new Error('That device is no longer available.');
  const { kind, name, adapter } = source;
  const updated = { label: entry?.label || '', shortcut: entry?.shortcut || '', ...change, id, kind, name: name || '', adapter: adapter || '' };
  const others = saved.filter(other => other !== entry);
  return updated.label || updated.shortcut ? [...others, updated] : others;
}

function readDetails({ devices }) {
  const isDevice = device => typeof device?.id === 'string' && Object.hasOwn(KIND_LABELS, device.kind);
  return { devices: Array.isArray(devices) ? devices.filter(isDevice) : [] };
}

// Requests waiting for an answer. Each ends with its answer, a timeout, or failAll().
function createRequests({ setTimer, clearTimer }) {
  const pending = new Map();
  let last = 0;

  function settle(request, error = null) {
    const waiting = pending.get(request);
    if (!waiting) return;
    pending.delete(request);
    clearTimer(waiting.timer);
    if (error) waiting.reject(error);
    else waiting.resolve();
  }

  return {
    settle,
    failAll(message) {
      for (const request of [...pending.keys()]) settle(request, new Error(message));
    },
    // Calls `send(request)` with a new request number.
    start: send => new Promise((resolve, reject) => {
      const request = ++last;
      const timer = setTimer(() => settle(request, new Error('Windows did not answer in time.')), SWITCH_TIMEOUT_MS);
      pending.set(request, { resolve, reject, timer });
      send(request);
    })
  };
}

/**
 * Lists the computer's connected audio devices and switches between them, through a helper process.
 *
 * `status()` is { state, error, devices }, where state is off, starting, ready or error, and error is safe to show.
 * Each device is { id, kind: 'output'|'microphone', name, adapter, isDefault }.
 * `switchTo(id)` resolves once Windows uses the device, and rejects with an error that is safe to show.
 *
 * `options` are the platform, process and timer options of createWindowsHelper.
 */
function createAudioDevices({ onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, ...options } = {}) {
  const requests = createRequests({ setTimer, clearTimer });
  const interrupt = () => requests.failAll('Switching was interrupted. Try again.');

  const helper = createWindowsHelper({
    ...options,
    setTimer,
    clearTimer,
    name: 'Audio devices',
    script: 'windows-audio-devices.ps1',
    states: ['ready'],
    retryHint: 'Restart DeskKit to try again.',
    readDetails,
    onMessage: ({ type, request, ok }) => {
      if (type === 'switched') requests.settle(request, ok === true ? null : new Error('Windows could not switch to this device.'));
    },
    onChange: () => {
      if (helper.status().state !== 'ready') interrupt();
      onChange(status());
    }
  });

  const status = () => ({ devices: [], ...helper.status() });

  function switchTo(id) {
    const { state, error, devices } = status();
    if (state !== 'ready') return Promise.reject(new Error(error || 'Audio devices are still loading. Try again in a moment.'));
    if (!devices.some(device => device.id === id)) return Promise.reject(new Error('This device is not connected.'));
    return requests.start(request => helper.send(`SWITCH ${request} ${id}`));
  }

  return {
    supported: helper.supported,
    start: () => helper.apply(true, 'LIST'),
    stop() {
      helper.stop();
      interrupt();
    },
    status,
    switchTo
  };
}

module.exports = { KIND_LABELS, createAudioDevices, listDevices, customizeDevice, windowsName };
