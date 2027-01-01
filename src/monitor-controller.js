'use strict';
const { parseRequest, LEVEL_FEATURES } = require('./operations');
const { stepVolume, acceptMediaKey } = require('./volume');

const OS_DEBOUNCE_MS = 120;
const MEDIA_KEY_QUIET_MS = 120;

const createLanes = () => Object.fromEntries(
  LEVEL_FEATURES.map(feature => [feature, { feature, pending: null, running: null, dropped: false }])
);

function discardedError() {
  const error = new Error('Cancelled because the display or sound output changed.');
  error.discarded = true;
  return error;
}

/**
 * Owns every command sent to the monitor and the last state it confirmed.
 *
 * Rules callers can rely on:
 * - Commands run one at a time. Per feature, the newest change wins and steps add up.
 * - Callers whose changes were merged share one promise, so a failure is one error object.
 * - Changes dropped by an input or power switch, or by a new OS output device, reject with `error.discarded === true`.
 *
 * `backend(request)` resolves to { current, maximum, requested, muted? }; a missing `muted` means unknown.
 * `onChange(feature, result)` fires for confirmed changes the window did not ask for itself.
 */
function createMonitorController({ backend, onChange = () => {}, logError = console.error, now = Date.now }) {
  let queue = Promise.resolve();
  let epoch = 0; // Bumped by an input or power switch: older changes and readings no longer apply.
  let known = { volume: null, muted: null };
  let mediaKeyState = { at: Number.NEGATIVE_INFINITY, direction: 0 };

  let osAudio = null;
  let osState = { volume: null, muted: null };
  let osAligned = false;
  let alignment = null; // Identifies the alignment under way. A newer one replaces it.
  let muteChoices = 0; // Counts mutes chosen in the window, which win over older system mute changes.
  let osPending = null;
  let osTimer = null;

  // One lane per level feature. pending: { target: number|null, steps: number[], source: 'window'|'step'|'os' }
  let lanes = createLanes();

  function forget() {
    known = { volume: null, muted: null };
  }

  // Run one backend command after all earlier ones. `droppable` commands are skipped if a switch overtook them.
  function send(command, { droppable = false } = {}) {
    const startedIn = epoch;
    const run = async () => {
      if (droppable && startedIn !== epoch) throw discardedError();
      try {
        const result = await backend(command);
        if (command.feature === 'volume' && startedIn === epoch) {
          known = { volume: result.current, muted: typeof result.muted === 'boolean' ? result.muted : null };
        }
        return result;
      } catch (error) {
        if (command.feature === 'volume') forget();
        throw error;
      }
    };
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next;
  }

  // -------------------------------------------------------------------------
  // Level changes
  // -------------------------------------------------------------------------

  function change(feature, { target = null, step = null, source }) {
    if (feature === 'volume' && source !== 'os') flushOsChange();
    const lane = lanes[feature];
    if (target !== null) lane.pending = { target, steps: [], source };
    else {
      lane.pending ??= { target: null, steps: [] };
      lane.pending.steps.push(step);
      lane.pending.source = source;
    }
    lane.running ??= drain(lane);
    return lane.running;
  }

  // `lane.running` is cleared in the same tick the loop ends, so a new change is never left waiting.
  async function drain(lane) {
    const { feature } = lane;
    let level = null;
    let result = null;
    let source;
    try {
      while (lane.pending) {
        if (level === null && lane.pending.target === null) {
          level = (await send({ feature, operation: 'read' }, { droppable: true })).current;
          if (!lane.pending) break;
        }
        const { target, steps } = lane.pending;
        source = lane.pending.source;
        lane.pending = null;
        const value = steps.reduce(stepVolume, target ?? level);
        result = await send({ feature, operation: 'set', value }, { droppable: true });
        level = result.current;
        if (source !== 'window') onChange(feature, result);
      }
      if (lane.dropped || !result) throw discardedError(); // No result: dropped before anything was sent.
    } catch (error) {
      lane.pending = null;
      throw error;
    } finally {
      lane.running = null;
    }
    const overtakenBySwitch = lanes[feature] !== lane;
    if (feature === 'volume' && source !== 'os' && !overtakenBySwitch) echoVolume(result.current);
    return result;
  }

  async function setMuted(muted, source) {
    if (source !== 'os') {
      flushOsChange();
      muteChoices += 1;
    }
    const result = await send({ feature: 'volume', operation: muted ? 'mute' : 'unmute' }, { droppable: true });
    if (source !== 'os' && typeof result.muted === 'boolean') echoMuted(result.muted);
    if (source !== 'window') onChange('volume', result);
    return result;
  }

  // Input and power switches may hand the monitor to another computer, so nothing older may be written after them.
  async function switchDisplay(command) {
    epoch += 1;
    clearOsChange();
    for (const lane of Object.values(lanes)) {
      if (lane.pending) lane.dropped = true;
      lane.pending = null;
    }
    // Changes made from now on are newer than the switch, so they must not join an old burst.
    lanes = createLanes();
    forget();
    return send(command);
  }

  // -------------------------------------------------------------------------
  // OS audio sync
  // -------------------------------------------------------------------------

  function echoVolume(volume) {
    if (!osAudio) return;
    osState.volume = volume;
    osAudio.setOsVolume(volume);
  }

  function echoMuted(muted) {
    if (!osAudio) return;
    osState.muted = muted;
    osAudio.setOsMute(muted);
  }

  function clearOsChange() {
    clearTimeout(osTimer);
    osPending = null;
  }

  function flushOsChange() {
    if (!osPending) return;
    const pending = osPending;
    clearOsChange();
    followOs(pending).catch(error => reportSyncError(error));
  }

  function reportSyncError(error) {
    if (!error.discarded) logError('OS volume sync failed:', error.message);
  }

  async function followOs({ volume, muted }) {
    const choices = muteChoices;
    if (known.volume !== volume || lanes.volume.running) await change('volume', { target: volume, source: 'os' });
    else if (known.muted === null) await send({ feature: 'volume', operation: 'read' });
    // Not aligned: a new output device connected meanwhile, and its alignment decides about mute.
    const superseded = !osAligned || osState.muted !== muted || choices !== muteChoices;
    if (!superseded && known.muted !== null && known.muted !== muted) await setMuted(muted, 'os');
  }

  function requireAlignment() {
    clearOsChange();
    // Also a change from the old device that waits behind a running command.
    if (lanes.volume.pending?.source === 'os') lanes.volume.pending = null;
    osState = { volume: null, muted: null };
    osAligned = false;
    alignment = null;
  }

  // Changes that arrive during an alignment only update osState, which it reads when the monitor answers.
  function startAlignment() {
    if (alignment) return;
    const started = {};
    alignment = started;
    alignWithOs(() => alignment === started).catch(reportSyncError).finally(() => {
      if (alignment === started) alignment = null;
    });
  }

  // Starting sync must never make anything louder: the lower volume wins, and both mute if either is muted.
  async function alignWithOs(isCurrent) {
    const startedIn = epoch;
    const choices = muteChoices;
    const reading = await send({ feature: 'volume', operation: 'read' });
    if (!isCurrent() || startedIn !== epoch) return;
    osAligned = true;
    const { volume, muted } = osState;
    // A change already under way will set the OS volume itself when it finishes.
    if (!lanes.volume.running) {
      const target = Math.min(volume, reading.current);
      if (reading.current !== target) await change('volume', { target, source: 'os' });
      if (!isCurrent()) return;
      if (volume !== target && osState.volume === volume) echoVolume(target);
    }
    const superseded = osState.muted !== muted || choices !== muteChoices;
    if (superseded || typeof reading.muted !== 'boolean' || reading.muted === muted) return;
    if (reading.muted) echoMuted(true);
    else await setMuted(true, 'os');
  }

  // `isInitial` means the OS just connected to an output device, at the start or after a wake-up or device
  // switch. Its volume is not a choice the user made now, so align with it instead of following it.
  function osVolumeChanged(volume, muted, isInitial = false) {
    if (!osAudio) return;
    if (isInitial) requireAlignment();
    // Our own echo coming back, or a repeated reading.
    if (osState.volume === volume && osState.muted === muted) return;
    osState = { volume, muted };
    clearTimeout(osTimer);
    if (!osAligned) {
      startAlignment();
      return;
    }
    osPending = { volume, muted };
    osTimer = setTimeout(flushOsChange, OS_DEBOUNCE_MS);
  }

  // -------------------------------------------------------------------------
  // Interface
  // -------------------------------------------------------------------------

  return {
    // Handle a { feature, operation, value } request from the window. Throws on invalid requests.
    async request(raw) {
      const command = parseRequest(raw);
      const { feature, operation, value } = command;
      if (operation === 'read') return send(command);
      if (operation === 'mute' || operation === 'unmute') return setMuted(operation === 'mute', 'window');
      if (lanes[feature]) return change(feature, { target: value, source: 'window' });
      return switchDisplay(command);
    },

    // Change a level relative to what the monitor reports.
    step: (feature, delta) => change(feature, { step: delta, source: 'step' }),

    // Step the volume from a keyboard volume key. One physical press can arrive as several events.
    async mediaKey(direction, size) {
      const decision = acceptMediaKey(mediaKeyState, direction, now(), MEDIA_KEY_QUIET_MS);
      mediaKeyState = { at: decision.at, direction: decision.direction };
      return decision.accept ? change('volume', { step: direction * size, source: 'step' }) : null;
    },

    // Keep `audio` ({ setOsVolume, setOsMute }) and the monitor aligned; report OS changes to osVolumeChanged.
    attachOsAudio(audio) {
      osAudio = audio;
      requireAlignment();
    },
    osVolumeChanged,
    detachOsAudio() {
      clearOsChange();
      alignment = null;
      osAudio = null;
    }
  };
}

module.exports = { createMonitorController };
