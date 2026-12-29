'use strict';
const { parseRequest } = require('./operations');

// m1ddc names for each feature (VCP 0x62 volume, 0x10 luminance, 0x12 contrast, 0x60 input).
const M1DDC_FEATURE = Object.freeze({ volume: 'volume', brightness: 'luminance', contrast: 'contrast', input: 'input' });
const EXPECTED_MAXIMUM = 100;
const MUTE_ON = 1;
const MUTE_OFF = 2;
const READ_ATTEMPTS = 4;
const READ_DELAY_MS = 60;
// The monitor occasionally drops a write outright, so a write that never reads back is re-sent once.
const WRITE_ATTEMPTS = 2;
const DISPLAY_CACHE_TTL_MS = 10000;
const MUTE_CACHE_TTL_MS = 5000;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const isMuteValue = value => value === MUTE_ON || value === MUTE_OFF;

async function findDisplayId(run) {
  const list = await run(['display', 'list', 'detailed']);
  const entries = list.split(/(?=^\[\d+\] )/m).filter(Boolean);
  const matches = entries.filter(e => /\b(?:LG\s+ULTRAWIDE|49WQ95C)\b/i.test(e) && /Vendor:\s*\d+\s*\(0x1e6d\)/i.test(e));
  if (matches.length !== 1) throw new Error('Expected exactly one LG ULTRAWIDE display; check the connection.');
  const id = matches[0].match(/^\[\d+\].*\(([0-9a-f-]{36})\)/im)?.[1];
  if (!id) throw new Error('Could not identify the LG display.');
  return id;
}

// Read and write one feature of one display.
function createFeatureAccess(run, { id, name, delay }) {
  async function getNumber(command) {
    const output = (await run(['display', id, command, name])).trim();
    if (!/^\d+$/.test(output)) throw new Error('Invalid monitor response');
    return Number(output);
  }

  return {
    // DDC replies are sometimes garbage (e.g. 28270, or 0 for the maximum), so retry until one looks valid.
    async readUntil(command, accept) {
      let value = null;
      for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
        if (attempt > 0) await delay(READ_DELAY_MS);
        value = await getNumber(command);
        if (accept(value)) return value;
      }
      return value;
    },
    write: value => run(['display', id, 'set', name, String(value)])
  };
}

async function setLevel(access, { feature, target, maximum }) {
  let level = null;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS && level !== target; attempt++) {
    await access.write(target);
    level = await access.readUntil('get', value => value === target);
  }
  if (level > maximum) throw new Error(`${feature[0].toUpperCase()}${feature.slice(1)} was sent but readback is invalid`);
  return level;
}

// Send an input switch once: the monitor may stop answering this computer, and a retry could undo a newer switch.
// Returns null if it no longer answers.
async function switchInput(access, { current, target }) {
  if (current === target) return current;
  await access.write(target);
  try {
    return await access.readUntil('get', value => value === target);
  } catch {
    return null;
  }
}

async function readMute(muteAccess) {
  try {
    const value = await muteAccess.readUntil('get', isMuteValue);
    return { value: isMuteValue(value) ? value : null, error: null };
  } catch (error) {
    return { value: null, error };
  }
}

async function setMute(muteAccess, { currentMute, targetMute }) {
  let value = currentMute;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS && value !== targetMute; attempt++) {
    await muteAccess.write(targetMute);
    value = await muteAccess.readUntil('get', reply => reply === targetMute);
  }
  if (value !== targetMute) throw new Error('Mute was sent but could not be confirmed');
  return value;
}

function createDisplayCache({ run, now }) {
  let displayId = null;
  let displayCheckedAt = -Infinity;
  const maximums = new Map();
  let muted = null;
  let mutedAt = -Infinity;

  function reset() {
    displayId = null;
    displayCheckedAt = -Infinity;
    maximums.clear();
    muted = null;
    mutedAt = -Infinity;
  }

  return {
    reset,
    async resolveDisplayId() {
      const currentTime = now();
      if (!displayId || currentTime - displayCheckedAt >= DISPLAY_CACHE_TTL_MS) {
        const nextId = await findDisplayId(run);
        if (nextId !== displayId) reset();
        displayId = nextId;
        displayCheckedAt = currentTime;
      }
      return displayId;
    },
    async resolveMaximum(access, feature, isLevel) {
      if (maximums.has(feature)) return maximums.get(feature);
      const maximum = await access.readUntil('max', value => isLevel ? value === EXPECTED_MAXIMUM : value > 0);
      if ((isLevel && maximum !== EXPECTED_MAXIMUM) || maximum <= 0) {
        throw new Error(`Unsupported or unverified ${feature} range`);
      }
      maximums.set(feature, maximum);
      return maximum;
    },
    getFreshMuted() {
      return now() - mutedAt < MUTE_CACHE_TTL_MS ? { hit: true, value: muted } : { hit: false, value: null };
    },
    setMuted(value) {
      muted = value;
      mutedAt = now();
    }
  };
}

async function resolveVolumeMute({ cache, muteAccess, operation, isMute, logError }) {
  const cached = cache.getFreshMuted();
  if (operation === 'set' && cached.hit && cached.value !== true) return cached.value;
  const { value: readValue, error } = await readMute(muteAccess);
  let muteValue = readValue;
  if (isMute) {
    if (muteValue === null) throw new Error('Monitor mute is unavailable', error ? { cause: error } : undefined);
    const targetMute = operation === 'mute' ? MUTE_ON : MUTE_OFF;
    muteValue = await setMute(muteAccess, { currentMute: muteValue, targetMute });
  } else if (error) {
    logError('Monitor mute read failed:', error.message);
  }
  const nextMuted = muteValue === null ? null : muteValue === MUTE_ON;
  cache.setMuted(nextMuted);
  return nextMuted;
}

function createMacBackend(run, { delay = pause, now = Date.now, logError = console.error } = {}) {
  const cache = createDisplayCache({ run, now });

  return async raw => {
    const { feature, operation, value: target } = parseRequest(raw);
    const name = M1DDC_FEATURE[feature];
    const isMute = operation === 'mute' || operation === 'unmute';
    if (!name || (!['read', 'set'].includes(operation) && !(feature === 'volume' && isMute))) {
      throw new Error(`${feature} ${operation} is not supported on macOS.`);
    }

    try {
      const id = await cache.resolveDisplayId();
      const access = createFeatureAccess(run, { id, name, delay });
      const isLevel = feature !== 'input';
      const maximum = await cache.resolveMaximum(access, feature, isLevel);

      let current;
      if (operation === 'set' && isLevel) {
        current = await setLevel(access, { feature, target, maximum });
      } else {
        current = await access.readUntil('get', value => value <= maximum);
        if (current > maximum) throw new Error(`Unsupported or unverified ${feature} range`);
        if (operation === 'set') {
          current = await switchInput(access, { current, target });
          cache.reset();
        }
      }

      const requested = operation === 'set' ? target : null;
      if (feature !== 'volume') return { current, maximum, requested };

      const muteAccess = createFeatureAccess(run, { id, name: 'mute', delay });
      const muted = await resolveVolumeMute({ cache, muteAccess, operation, isMute, logError });
      return { current, maximum, requested, muted };
    } catch (error) {
      cache.reset();
      throw error;
    }
  };
}

module.exports = { createMacBackend };
