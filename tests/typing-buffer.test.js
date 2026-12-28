const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runLayoutHarness, harnessSkipReason } = require('./helpers/layout-harness');

// See RunBuffer in layout-decider-harness.cs for the notation.
const CASES = [
  ['words are kept in order', 'ab_cd', '>ab_cd'],
  ['Backspace in an empty box does not spoil the next word', '<<<ab', '>ab'],
  ['clearing a word and more, then retyping', 'ab<<<<<cd', '>cd'],
  ['clearing several words, then retyping', 'ab_cd<<<<<<<<ef', '>ef'],
  ['selecting all and erasing, then retyping', 'ab_!<cd', '>cd'],
  ['erasing inside a word', 'abx<c', '>abc'],
  ['erasing back into the word before', 'ab_c<<d', '>abd'],
  ['an unknown character spoils its word', 'a?b', '>ab?'],
  ['a partly erased unknown word stays unknown', 'a?b<', '>ab?'],
  ['a fully erased unknown word is forgotten', 'a?b<<<cd', '>cd'],
  ['words after an unknown one are known again', 'a?_cd', 'cd'],
  ['nothing before a second space is kept', 'ab__cd', 'cd'],
  ['only three finished words are kept', 'a_b_c_d_e', 'b_c_d_e'],
  ['a word too long to keep is unknown until erased', `${'a'.repeat(65)}${'<'.repeat(65)}b`, '>b']
];

test('typing buffer', { skip: harnessSkipReason() }, async t => {
  const results = runLayoutHarness(CASES.map(([, actions]) => ({ actions })));
  assert.equal(results.length, CASES.length);
  for (const [index, [name, , expected]] of CASES.entries()) {
    await t.test(name, () => assert.equal(results[index], expected));
  }
});

// Keys held back during a fix: Windows does not know their state yet, so the helper follows it.
// Windows only: on macOS each event carries its own modifier flags.
const SHIFT = 0xA0;
const MODIFIER_CASES = [
  ['Shift pressed meanwhile', [], ['+a0'], 'shift'],
  ['Shift released meanwhile', [SHIFT], ['-a0'], ''],
  ['one of two Ctrl keys released', [], ['+a2', '+a3', '-a2'], 'ctrl'],
  ['AltGr, Win and an ordinary key', [], ['+a2', '+a5', '+5b', '+41'], 'ctrl alt win'],
  ['Caps Lock switches once per press, not per repeat', [], ['+14', '+14', '-14'], 'caps'],
  ['Caps Lock pressed twice', [], ['+14', '-14', '+14', '-14'], '']
];

test('modifiers of held keys', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, async t => {
  const results = runLayoutHarness(MODIFIER_CASES.map(([, keysDown, events]) => ({ keysDown, events })));
  for (const [index, [name, , , expected]] of MODIFIER_CASES.entries()) {
    await t.test(name, () => assert.equal(results[index], expected));
  }
});
