const { test } = require('node:test');
const assert = require('node:assert/strict');
const { powershellPath } = require('../src/powershell');

test('PowerShell is started from the Windows system folder', () => {
  const expected = 'System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.equal(powershellPath({ SystemRoot: 'D:\\Win' }), `D:\\Win\\${expected}`);
  assert.equal(powershellPath({}), `C:\\Windows\\${expected}`);
});
