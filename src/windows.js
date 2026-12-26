'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const { sanitizeErrorMessage } = require('./errors');

const SCRIPT_PATH = path.join(__dirname, '..', 'scripts', 'windows-volume.ps1');
const COMMAND_TIMEOUT_MS = 8000;

// Runs one parsed command through the PowerShell DDC/CI helper.
function createWindowsBackend({ run = execFile } = {}) {
  return ({ feature, operation, value }) => new Promise((resolve, reject) => {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT_PATH, '-Operation', operation, '-Feature', feature];
    if (operation === 'set') args.push('-Percent', String(value));
    run('powershell.exe', args, { timeout: COMMAND_TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const rawMessage = stderr.trim() || err.message;
        console.error(`Windows DDC/CI ${feature} ${operation} failed:`, rawMessage);
        const message = !stderr.trim() && err.killed
          ? 'Monitor did not respond in time.'
          : sanitizeErrorMessage(rawMessage);
        return reject(new Error(message));
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        reject(new Error('Invalid monitor response'));
      }
    });
  });
}

module.exports = { createWindowsBackend };
