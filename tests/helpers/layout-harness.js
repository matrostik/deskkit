const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { powershellPath } = require('../../src/powershell');

const SCRIPT = path.join(__dirname, 'layout-decider-harness.ps1');
const ROOT = path.join(__dirname, '..', '..');
const SWIFT_SOURCES = [
  path.join(ROOT, 'scripts', 'mac-layout-decider.swift'),
  path.join(ROOT, 'scripts', 'mac-typing-buffer.swift'),
  path.join(__dirname, 'layout-decider-harness.swift')
];

// Where the layout logic can be tested: the C# twin needs Windows PowerShell, the Swift twin needs swiftc.
function harnessSkipReason() {
  if (process.platform === 'win32') return false;
  if (process.platform === 'darwin') return spawnSync('swiftc', ['--version']).status === 0 ? false : 'needs swiftc';
  return 'needs Windows PowerShell or macOS';
}

// Compiling takes several seconds, so reuse the build until a source changes.
// Test files run in parallel processes, so each builds to its own file and only a finished build takes the shared name.
function swiftHarness() {
  const hash = crypto.createHash('sha256');
  for (const file of SWIFT_SOURCES) hash.update(fs.readFileSync(file));
  const binary = path.join(os.tmpdir(), `deskkit-layout-harness-${hash.digest('hex').slice(0, 16)}`);
  if (fs.existsSync(binary)) return binary;
  const building = `${binary}.${process.pid}.tmp`;
  try {
    const build = spawnSync('swiftc', ['-parse-as-library', '-o', building, ...SWIFT_SOURCES], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    fs.renameSync(building, binary);
  } finally {
    fs.rmSync(building, { force: true });
  }
  return binary;
}

// Runs the helper's layout logic. Starting it takes most of the time, so pass every case in one call.
function runLayoutHarness(cases) {
  const input = JSON.stringify(cases).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const result = process.platform === 'darwin'
    ? spawnSync(swiftHarness(), [], { input, encoding: 'utf8' })
    : spawnSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { input, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

module.exports = { runLayoutHarness, harnessSkipReason };
