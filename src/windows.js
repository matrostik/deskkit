'use strict';
const path = require('node:path');

const SCRIPT_PATH = path.join(__dirname, '..', 'scripts', 'windows-volume.ps1');

// Runs one parsed request through the PowerShell DDC/CI helper. `run(args)` resolves to its output.
function createWindowsBackend(run) {
  return async ({ feature, operation, value }) => {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT_PATH, '-Operation', operation, '-Feature', feature];
    if (operation === 'set') args.push('-Percent', String(value));
    const output = await run(args);
    try {
      return JSON.parse(output.trim());
    } catch {
      throw new Error('Invalid monitor response');
    }
  };
}

module.exports = { createWindowsBackend };
