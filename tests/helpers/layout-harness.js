const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { powershellPath } = require('../../src/powershell');

const SCRIPT = path.join(__dirname, 'layout-decider-harness.ps1');

// Runs the helper's C# logic. PowerShell takes most of the time to start, so pass every case in one call.
function runLayoutHarness(cases) {
  const input = JSON.stringify(cases).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const result = spawnSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { input, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

module.exports = { runLayoutHarness };
