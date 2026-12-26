'use strict';
const { parseRequest } = require('./operations');

// m1ddc names for each feature (VCP 0x62 volume, 0x10 luminance, 0x12 contrast, 0x60 input).
const M1DDC_FEATURE = Object.freeze({ volume: 'volume', brightness: 'luminance', contrast: 'contrast', input: 'input' });
const EXPECTED_MAXIMUM = 100;
const READ_ATTEMPTS = 4;
const READ_DELAY_MS = 60;
// The monitor occasionally drops a write outright, so a write that never reads back is re-sent once.
const WRITE_ATTEMPTS = 2;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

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

async function setLevel(access, { feature, current, target, maximum }) {
  let level = current;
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

function createMacBackend(run, { delay = pause } = {}) {
  return async raw => {
    const { feature, operation, value: target } = parseRequest(raw);
    const name = M1DDC_FEATURE[feature];
    if (!name || !['read', 'set'].includes(operation)) throw new Error(`${feature} ${operation} is not supported on macOS.`);

    const access = createFeatureAccess(run, { id: await findDisplayId(run), name, delay });
    const isLevel = feature !== 'input';
    const maximum = await access.readUntil('max', value => isLevel ? value === EXPECTED_MAXIMUM : value > 0);
    let current = await access.readUntil('get', value => value <= maximum);
    if ((isLevel && maximum !== EXPECTED_MAXIMUM) || current > maximum) {
      throw new Error(`Unsupported or unverified ${feature} range`);
    }
    if (operation === 'read') return { current, maximum, requested: null };

    current = isLevel
      ? await setLevel(access, { feature, current, target, maximum })
      : await switchInput(access, { current, target });
    return { current, maximum, requested: target };
  };
}

module.exports = { createMacBackend };
