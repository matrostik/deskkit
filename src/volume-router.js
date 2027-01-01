'use strict';
const { parseRequest } = require('./operations');
const { stepVolume } = require('./volume');

// The volume and mute of the output in use, as last reported by or sent to the system.
function createOutputVolume() {
  let state = null; // { volume, muted }; null while the volume belongs to the monitor.

  // Keeps showing the old value if the change could not be sent, for example while the listener restarts.
  function change(isSent, next) {
    if (!isSent) throw new Error('The sound output is not ready. Try again in a moment.');
    state = { ...state, ...next };
  }
  const describe = (requested = null) => ({ current: state.volume, requested, muted: state.muted, source: 'output' });

  return {
    isInUse: () => state !== null,
    volume: () => state.volume,
    update(volume, muted) { state = { volume, muted }; },
    clear() { state = null; },
    describe,
    setVolume(audio, volume) {
      change(audio.setOutputVolume(volume), { volume });
      return describe(volume);
    },
    setMuted(audio, muted) {
      change(audio.setOutputMute(muted), { muted });
      return describe();
    }
  };
}

/**
 * Sends volume changes to what people hear: the monitor while it is the sound output, otherwise the output in use,
 * such as a headset. Every other feature always goes to the monitor.
 *
 * `monitor` is the monitor controller, which also keeps the monitor and its own system volume equal.
 * `onChange(feature, result)` fires for changes made outside the window to what it shows.
 * `onTargetChange()` fires when the volume now belongs to something else, so what was shown must be read again.
 *
 * Results for another output look like those of the monitor, plus `source: 'output'`.
 */
function createVolumeRouter({ monitor, onChange = () => {}, onTargetChange = () => {} }) {
  let audio = null; // The system volume listener, while sync is on.
  const output = createOutputVolume();

  function useMonitor() {
    if (!output.isInUse()) return;
    output.clear();
    onTargetChange();
  }

  return {
    // Handle a { feature, operation, value } request from the window. Rejects invalid requests.
    async request(raw) {
      const { feature, operation, value } = parseRequest(raw);
      if (feature !== 'volume' || !output.isInUse()) return monitor.request(raw);
      if (operation === 'read') return output.describe();
      return operation === 'set' ? output.setVolume(audio, value) : output.setMuted(audio, operation === 'mute');
    },

    async step(feature, delta) {
      if (feature !== 'volume' || !output.isInUse()) return monitor.step(feature, delta);
      const result = output.setVolume(audio, stepVolume(output.volume(), delta));
      onChange('volume', result);
      return result;
    },

    attach(nextAudio) {
      audio = nextAudio;
      monitor.attachOsAudio(audio);
    },

    detach() {
      monitor.detachOsAudio();
      audio = null;
      useMonitor();
    },

    // Changes the monitor reports. One that ends after the output changed, such as the last step of a sync, must not
    // replace the volume shown for the new output. It is read again when the monitor is back in use.
    monitorChanged(feature, result) {
      if (feature !== 'volume' || !output.isInUse()) onChange(feature, result);
    },

    // The system volume of the monitor's own output.
    monitorVolumeChanged(volume, muted, isInitial) {
      monitor.osVolumeChanged(volume, muted, isInitial);
      useMonitor();
    },

    // The system volume of any other output.
    outputVolumeChanged(volume, muted) {
      if (!audio) return;
      const isNewTarget = !output.isInUse();
      output.update(volume, muted);
      if (isNewTarget) onTargetChange();
      else onChange('volume', output.describe());
    },

    useMonitor
  };
}

module.exports = { createVolumeRouter };
