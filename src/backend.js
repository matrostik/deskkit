'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const { createWindowsBackend } = require('./windows');
const { createMacBackend } = require('./macos');
const { powershellPath } = require('./powershell');
const { sanitizeErrorMessage } = require('./errors');
const { LEVEL_FEATURES } = require('./operations');

const COMMAND_TIMEOUT_MS = 8000;
const M1DDC_PATH = path.join(__dirname, '..', 'vendor', 'm1ddc', 'm1ddc');

// Per platform: the helper program, what its adapter supports, and the adapter itself (request => reading).
const PLATFORMS = Object.freeze({
  win32: {
    name: 'Windows DDC/CI (dxva2)',
    systemName: 'Windows',
    capabilities: { mute: true, power: true },
    helper: powershellPath(),
    create: createWindowsBackend
  },
  darwin: {
    name: 'macOS Apple Silicon (m1ddc)',
    systemName: 'macOS',
    capabilities: { mute: true, power: false },
    helper: M1DDC_PATH,
    missingHelper: 'Build the macOS helper with npm run build:mac',
    create: createMacBackend
  }
});

const UNSUPPORTED = Object.freeze({
  name: 'Unsupported',
  capabilities: { mute: false, power: false },
  create: () => async () => { throw new Error('Unsupported operating system.'); }
});

// Run a helper program and resolve to its output, or reject with whatever it said went wrong.
function createHelperRunner({ helper, missingHelper }, runFile) {
  return args => new Promise((resolve, reject) => {
    runFile(helper, args, { timeout: COMMAND_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 'ENOENT' && missingHelper) return reject(new Error(missingHelper));
      const output = stderr.trim() || stdout.trim();
      if (!output && error.killed) return reject(new Error('Monitor did not respond in time.'));
      // Node's own message holds the full command line, so keep it for the log only.
      reject(output ? new Error(output) : new Error('The monitor helper failed without an explanation.', { cause: error }));
    });
  });
}

function requireSupport({ feature, operation }, { capabilities, systemName }) {
  const isMute = operation === 'mute' || operation === 'unmute';
  if (isMute && !capabilities.mute) throw new Error(`Mute is not available on ${systemName}.`);
  if (feature === 'power' && !capabilities.power) throw new Error(`Power control is not available on ${systemName}.`);
}

// A level must be 0-100. Other features may be null after a change, when the monitor stopped answering.
function isValidReading(reading, { feature, operation }) {
  const current = reading?.current;
  if (LEVEL_FEATURES.includes(feature)) return Number.isInteger(current) && current >= 0 && current <= 100;
  return Number.isInteger(current) || (current === null && operation === 'set');
}

/**
 * The monitor as seen from this computer, with the same behaviour on every platform.
 *
 * `execute(request)` takes a parsed request and resolves to { current, maximum, requested, muted, confirmed }:
 * - current is null when the monitor stopped answering after an input or power change
 * - muted is null when unknown
 * - confirmed is false when the monitor did not report the requested value
 * It rejects with an Error whose message is safe to show.
 */
function createMonitorBackend({ platform = process.platform, exec = execFile, logError = console.error } = {}) {
  const definition = PLATFORMS[platform] || UNSUPPORTED;
  const adapter = definition.create(createHelperRunner(definition, exec), { logError });

  async function execute(request) {
    try {
      if (definition !== UNSUPPORTED) requireSupport(request, definition);
      const reading = await adapter(request);
      if (!isValidReading(reading, request)) throw new Error('Invalid monitor response');
      const { current, maximum, muted } = reading;
      const requested = request.operation === 'set' ? request.value : null;
      return {
        current,
        maximum,
        requested,
        muted: typeof muted === 'boolean' ? muted : null,
        confirmed: requested === null || current === requested
      };
    } catch (error) {
      logError(`Monitor ${request.feature} ${request.operation} failed:`, error.cause?.message ?? error.message);
      throw new Error(sanitizeErrorMessage(error));
    }
  }

  return { name: definition.name, capabilities: { ...definition.capabilities }, execute };
}

module.exports = { createMonitorBackend };
